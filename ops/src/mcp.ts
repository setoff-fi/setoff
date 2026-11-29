// Setoff MCP server (stdio): every read-only QoreChain tool from @qorechain/mcp, plus Setoff's own tools, so an AI
// agent or a developer tool can follow the clearing house without any key.
//
//   npx tsx src/mcp.ts                  (or `npm run mcp`)
//   claude mcp add setoff -- npx tsx /path/to/setoff/ops/src/mcp.ts
import { readFileSync } from "node:fs";
import { z } from "zod";
import { createServer } from "@qorechain/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { sealKeysFromSeed } from "@qorechain/qoreseal";
import { buildSettlementReceipt, verifySettlementReceipt } from "@qorechain/rdk";
import { bytesToHex, hexToBytes, nettingSavings, replay, type EpochView } from "@setoff/core";
import { CHAIN_ID, rdk } from "./chain.ts";
import { pqcKey, readInbox } from "./inbox.ts";

const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const ROLLUP_ID: string = dep.rollupId;
const label = new Map<string, string>([
  [dep.operator, "operator"], [dep.watchtower, "watchtower"], [dep.observer, "observer"],
  ...Object.entries(dep.members as Record<string, string>).map(([k, v]) => [v, k] as [string, string]),
  ...((dep.watchtowers ?? []) as string[]).map((w, i) => [w, i ? `watchtower-${i + 1}` : "watchtower"] as [string, string]),
]);
const who = (a: string) => label.get(a) ?? a;
const qor = (u: bigint) => Number(u) / 1e6;

async function replayFor(reader?: "observer") {
  const base = { chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator: dep.operator, watchtower: dep.watchtower, watchtowers: [...(dep.watchtowers ?? []), ...(dep.watchtower3 ? [dep.watchtower3.address] : []), ...(dep.watchtower4 ? [dep.watchtower4.address] : [])], court: dep.clearingCourt, courts: Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k)).map((k) => dep[k]?.address).filter((a) => a && a.toLowerCase() !== dep.clearingCourt.toLowerCase()), pqcKey };
  const r = reader ? { address: dep.observer as string, keys: sealKeysFromSeed(hexToBytes(dep.observerSealSeedHex)) } : undefined;
  return replay({ ...base, reader: r }, await readInbox(ROLLUP_ID));
}

function epochSummary(v: EpochView) {
  const st = v.agreed ?? v.statements[0];
  const valid = v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation);
  return {
    epoch: Number(v.epoch),
    members: v.members.map(who),
    settleBy: v.opening ? new Date(Number(v.opening.settleBy) * 1000).toISOString() : null,
    sealedPosts: v.sealedPosts.length + v.unreadableSealed.length,
    statements: v.statements.length,
    equivocation: !!v.equivocation,
    firstStatementMatchesObligations: v.matches ?? null,
    payments: st?.statement.payments.map((p) => ({ from: who(p.debtor), to: who(p.creditor), qor: qor(p.amount) })) ?? [],
    cosignedBy: [...v.cosigns].filter(([, c]) => c.valid && (!st || c.statementHash === bytesToHex(st.hash))).map(([m]) => who(m)),
    paymentAttestations: v.paid.filter((p) => p.valid).map((p) => ({ payment: p.paid.index, batch: Number(p.paid.batchIndex), by: who(p.by) })),
    alerts: v.alerts.filter((a) => a.valid).map((a) => ({ code: a.alert.code, by: who(a.by) })),
    ...(v.readable ? {
      obligations: v.obligations.map((o) => ({ inbox: Number(o.seq), status: o.status, from: who(o.obligation.debtor), to: who(o.obligation.creditor), qor: qor(o.obligation.amount), memo: o.obligation.memo })),
      netting: (() => {
        const s = nettingSavings(valid, st?.statement.payments ?? []);
        return { obligations: s.transfersBefore, grossQor: qor(s.gross), payments: s.transfersAfter, settledQor: qor(s.settled) };
      })(),
    } : {}),
  };
}

const json = (x: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(x, null, 2) }] });
const server = createServer({ defaultNetwork: "testnet" });

server.registerTool("setoff_overview", {
  title: "Setoff: rollup overview",
  description: "The setoff-1 rollup on qorechain-diana: status, inbox, latest batch, and every epoch as the public sees it (sealed posts, statements, co-signatures, attestations, alerts).",
  inputSchema: {},
  annotations: { readOnlyHint: true, openWorldHint: true },
}, async () => {
  const [rollup, inbox, latest, r] = await Promise.all([rdk.rest.getRollup(ROLLUP_ID), rdk.rest.getInbox(ROLLUP_ID), rdk.rest.getLatestBatch(ROLLUP_ID), replayFor()]);
  return json({
    rollup: { id: ROLLUP_ID, status: rollup.status, executionVm: "qledger-v1", sequencing: "based" },
    inbox: { head: inbox.headSequence, consumed: inbox.consumedSequence },
    latestBatch: { index: latest.batchIndex, status: latest.status },
    clearingCourt: dep.clearingCourt,
    epochs: [...r.epochs.values()].map(epochSummary),
  });
});

server.registerTool("setoff_epoch", {
  title: "Setoff: one epoch",
  description: "One clearing epoch. as='public' shows what anyone sees; as='observer' opens the sealed obligations with the observer's published QoreSeal key (non-trading member of every epoch from epoch 2) and recomputes the statement.",
  inputSchema: { epoch: z.number().int().positive(), as: z.enum(["public", "observer"]).default("public") },
  annotations: { readOnlyHint: true, openWorldHint: true },
}, async ({ epoch, as }) => {
  const r = await replayFor(as === "observer" ? "observer" : undefined);
  const v = r.epochs.get(BigInt(epoch));
  if (!v) return json({ error: `no epoch ${epoch}` });
  return json(epochSummary(v));
});

server.registerTool("setoff_verify_receipt", {
  title: "Setoff: verify a settlement receipt",
  description: "Build the ML-DSA-87 settlement receipt of a setoff-1 batch and verify it against live chain state (rollup/layer binding, state root, anchor on chain, creator authority, PQC signature, chain binding).",
  inputSchema: { batch: z.number().int().nonnegative() },
  annotations: { readOnlyHint: true, openWorldHint: true },
}, async ({ batch }) => {
  const receipt = await buildSettlementReceipt(rdk, ROLLUP_ID, batch);
  const res = await verifySettlementReceipt(receipt, { client: rdk });
  return json({ batch, valid: res.valid, mode: res.mode, checks: res.checks, stateRoot: receipt.stateRoot, creator: receipt.creator });
});

server.registerTool("setoff_deployment", {
  title: "Setoff: addresses",
  description: "Every Setoff address on qorechain-diana: rollup, ClearingCourt, operator, watchtowers, members, observer, relayer.",
  inputSchema: {},
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async () => json(dep));

await server.connect(new StdioServerTransport());

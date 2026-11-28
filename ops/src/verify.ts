// Verify Setoff on qorechain-diana with no private key: `npm run verify` in ops/.
//
// 1. Replays the public inbox of setoff-1 as an outsider: sizes and counts only.
// 2. Replays it as the observer, a non-trading member whose QoreSeal seed is published on purpose
//    (deployments/qorechain-diana.json): opens every epoch the observer belongs to, checks each obligation's ML-DSA-87
//    signature, recomputes each statement, checks co-signatures and the watchtower's attestations.
// 3. Re-executes every batch from the inbox and compares the published roots.
// 4. Builds and verifies the ML-DSA-87 settlement receipt of every finalized batch against live chain state.
// 5. Reads the ClearingCourt.
import { readFileSync, readdirSync } from "node:fs";
import { TOOLS, toolContext } from "@qorechain/mcp";
import { sealKeysFromSeed } from "@qorechain/qoreseal";
import { EMPTY_INBOX_ACC, QledgerLedger, buildSettlementReceipt, executeQledger, fetchQledgerEntries, verifySettlementReceipt } from "@qorechain/rdk";
import { evmAddress, bytesToHex, equalBytes, hexToBytes, nettingSavings, replay } from "@setoff/core";
import { CHAIN_ID, getJson, rdk } from "./chain.ts";
import { createPublicClient, http, formatEther } from "viem";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";

const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const ROLLUP_ID: string = dep.rollupId;
let failures = 0;
const ok = (cond: boolean, what: string) => {
  console.log(`${cond ? "  ✓" : "  ✗"} ${what}`);
  if (!cond) failures++;
};

const { entries, source } = await readInboxOrArchive(ROLLUP_ID);
console.log(`setoff-1: ${entries.length} inbox entries, source: ${source}\n`);

const base = { chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator: dep.operator, watchtower: dep.watchtower, watchtowers: [...(dep.watchtowers ?? []), ...(dep.watchtower3 ? [dep.watchtower3.address] : [])], court: dep.clearingCourt, pqcKey };
console.log("1. As an outsider (no key)");
const outside = await replay(base, entries);
for (const v of outside.epochs.values()) {
  console.log(`  epoch ${v.epoch}: ${v.unreadableSealed.length} sealed posts, ${v.statements.length} statement(s), payments ${v.statements[0]?.statement.payments.length ?? 0}`);
  ok(v.obligations.length === 0, `epoch ${v.epoch}: no obligation readable without a key`);
}

console.log("\n2. As the observer (published key)");
const observer = { address: dep.observer as string, keys: sealKeysFromSeed(hexToBytes(dep.observerSealSeedHex)) };
const inside = await replay({ ...base, reader: observer }, entries);
for (const v of inside.epochs.values()) {
  if (!v.members.includes(observer.address)) {
    console.log(`  epoch ${v.epoch}: the observer was not a member (opened before it joined)`);
    continue;
  }
  const valid = v.obligations.filter((o) => o.status === "valid");
  ok(v.readable, `epoch ${v.epoch}: readable, ${valid.length} valid obligations (each signed ML-DSA-87 by its debtor)`);
  const agreed = v.statements.find((s) => v.expected && equalBytes(s.hash, v.expected.hash));
  ok(!!agreed, `epoch ${v.epoch}: a statement equal to the one recomputed from the sealed obligations`);
  if (v.matches === false) console.log(`    (the first statement did not match: the watchtower posted ${v.alerts.filter((a) => a.valid).length} signed alert(s))`);
  if (v.equivocation) console.log(`    (two different statements: equivocation, slashable in the ClearingCourt)`);
  if (agreed) {
    const s = nettingSavings(valid.map((o) => o.obligation), agreed.statement.payments);
    console.log(`    ${s.transfersBefore} obligations, ${Number(s.gross) / 1e6} QOR gross → ${s.transfersAfter} payments, ${Number(s.settled) / 1e6} QOR`);
    for (const [m, c] of v.cosigns) if (c.statementHash === bytesToHex(agreed.hash)) ok(c.valid, `epoch ${v.epoch}: co-signature of ${m.slice(0, 14)}… verifies`);
    for (const p of v.paid) ok(p.valid, `epoch ${v.epoch}: watchtower attestation for payment #${p.paid.index} (batch ${p.paid.batchIndex}) verifies`);
  }
}

console.log("\n3. Batches re-executed from the inbox");
const env = { chainId: CHAIN_ID, rollupId: ROLLUP_ID };
const page = await getJson<{ batches: { batch_index: string; status: string; inbox_start: string; inbox_end: string; state_root: string }[] }>(`/qorechain/rdk/v1/batches/${ROLLUP_ID}`);
const batches = page?.batches ?? [];
const qe = await fetchQledgerEntries(rdk.rest, { ...env, from: 0, to: Math.max(0, ...batches.map((b) => Number(b.inbox_end))), accFrom: EMPTY_INBOX_ACC });
for (const b of batches) {
  const l = new QledgerLedger();
  executeQledger(env, l, qe.slice(0, Number(b.inbox_start)));
  const r = executeQledger(env, l, qe.slice(Number(b.inbox_start), Number(b.inbox_end)));
  ok(bytesToHex(r.stateRoot) === b.state_root, `batch ${b.batch_index} (${b.status}): state root ${b.state_root.slice(0, 12)}… reproduced`);
}

console.log("\n4. Settlement receipts (ML-DSA-87 anchors, checked against chain state)");
for (const b of batches.filter((x) => x.status === "finalized")) {
  const rc = await buildSettlementReceipt(rdk, ROLLUP_ID, Number(b.batch_index));
  const res = await verifySettlementReceipt(rc, { client: rdk });
  ok(res.valid, `batch ${b.batch_index}: receipt valid (${Object.entries(res.checks).filter(([, v]) => v).length}/${Object.keys(res.checks).length} checks)`);
}

console.log("\n5. ClearingCourt (EVM, read only)");
const evm = createPublicClient({ transport: http("https://evm-testnet.qore.host") });
const court = dep.clearingCourt as `0x${string}`;
const read = (functionName: string, args: readonly unknown[] = []) => evm.readContract({ address: court, abi: clearingCourtAbi, functionName: functionName as never, args: args as never });
const rid = String(await read("rollupId"));
ok((rid.startsWith("0x") ? Buffer.from(rid.slice(2), "hex").toString() : rid) === ROLLUP_ID, `court ${court} is bound to ${ROLLUP_ID}`);
ok(Number(await read("disputeWindow")) > 3600, `dispute window ${await read("disputeWindow")} s is longer than the 3,600 s challenge window`);
console.log(`  operator bond ${formatEther((await read("bond")) as bigint)} QOR, total margin ${formatEther((await read("totalMargin")) as bigint)} QOR`);
const slashes = await evm.getContractEvents({ address: (dep.clearingCourtV2?.address ?? court) as `0x${string}`, abi: clearingCourtAbi, eventName: "EquivocationSlashed" as never, fromBlock: 10916509n }).catch(() => []);
ok(slashes.length > 0, `${slashes.length} equivocation slash(es) recorded on chain (court v2)`);
for (const [name, a] of Object.entries(dep.members as Record<string, string>)) {
  const e = evmAddress(a);
  console.log(`  ${name}: margin ${formatEther((await read("marginOf", [e])) as bigint)} QOR, open claims ${await read("openClaimsOf", [e])}`);
}

console.log("\n5b. AnchorVerifier (Solidity check of the anchors' ML-DSA-87 signatures)");
if (dep.anchorVerifier) {
  const { anchorVerifierAbi } = await import("./abi/AnchorVerifier.ts");
  const n = (await evm.readContract({ address: dep.anchorVerifier.address, abi: anchorVerifierAbi, functionName: "recordedCount" })) as bigint;
  ok(n > 0n, `${n} setoff-1 anchors recorded by ${dep.anchorVerifier.address} after an on-chain pqcVerify`);
}

console.log("\n6. Every native transaction in evidence/ is hybrid-signed (QoreChain MCP get_pq_status)");
{
  const dir = new URL("../../evidence/", import.meta.url).pathname;
  const hashes = [...new Set(readdirSync(dir).filter((f) => f.endsWith(".md")).flatMap((f) => readFileSync(dir + f, "utf8").match(/\b[0-9A-F]{64}\b/g) ?? []))];
  const tool = TOOLS.find((x) => x.name === "get_pq_status")!;
  const mcp = toolContext();
  let hybrid = 0, enrollments = 0;
  const notHybrid: string[] = [];
  for (const h of hashes) {
    const r = (await tool.handler({ target: h, network: "testnet" } as never, mcp).catch(() => undefined)) as { transaction_status?: { tier?: string; verification?: { verified?: boolean } } } | undefined;
    if (r?.transaction_status?.tier === "pqc" && r.transaction_status.verification?.verified) hybrid++;
    else if (r?.transaction_status?.tier === "enrollment") enrollments++; // the PQC key registration itself
    else notHybrid.push(`${h.slice(0, 12)}… (${r?.transaction_status?.tier ?? "not found"})`);
  }
  ok(notHybrid.length === 0, `${hybrid}/${hashes.length} transactions carry a verified ML-DSA-87 signature; ${enrollments} is a PQC key enrollment (the one classical transaction the chain allows)`);
  for (const n of notHybrid) console.log(`    ${n}`);
}

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
process.exit(failures ? 1 : 0);

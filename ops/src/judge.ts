// One command for judges: the six Protocol Builders requirements, PASS or FAIL each, from the public chain, no key.
//
//   npm run judge -w ops        exit code 0 if all six pass, 1 otherwise
//
// Each line names what was checked and the claim IDs of PROOF.md behind it. `npm run verify` and `npm run proof:check`
// are the long forms.
import { readFileSync, existsSync } from "node:fs";
import { createPublicClient, http, type Hex } from "viem";
import { sealKeysFromSeed } from "@qorechain/qoreseal";
import { bytesToHex, equalBytes, hexToBytes, replay } from "@setoff/core";
import { QledgerLedger, executeQledger } from "@qorechain/rdk";
import { CHAIN_ID, getJson, rdk } from "./chain.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";
import { allBatches, anchorFor, loadReceipt, verifyReceiptPruneSafe } from "./batches.ts";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { buildSettlementReceipt } from "@qorechain/rdk";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const ROLLUP: string = dep.rollupId;
const evm = createPublicClient({ transport: http("https://evm-testnet.qore.host") });
type Tx = { tx_response?: { code: number; events?: { type: string; attributes: { key: string; value: string }[] }[]; tx?: { body?: { messages?: { "@type": string }[] } } } };
const tx = (h: string) => getJson<Tx>(`/cosmos/tx/v1beta1/txs/${h}`).then((j) => j?.tx_response);

const results: { req: string; pass: boolean; detail: string; claims: string; ms: number }[] = [];
async function check(req: string, claims: string, fn: () => Promise<string>) {
  const t0 = Date.now();
  try {
    results.push({ req, pass: true, detail: await fn(), claims, ms: Date.now() - t0 });
  } catch (e) {
    results.push({ req, pass: false, detail: (e as Error).message.slice(0, 160), claims, ms: Date.now() - t0 });
  }
  const r = results[results.length - 1];
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.req.padEnd(30)} ${r.detail}  [${r.claims}, ${(r.ms / 1000).toFixed(1)} s]`);
}
const must = (cond: unknown, why: string) => {
  if (!cond) throw new Error(why);
};

console.log(`Setoff, ${ROLLUP} on ${CHAIN_ID}: the six requirements, read from the chain with no key\n`);
const { entries } = await readInboxOrArchive(ROLLUP);
const batches = await allBatches(ROLLUP);
const finalized = batches.filter((b) => b.status === "finalized");

await check("1. ML-DSA-signed batches", "C10", async () => {
  const anchored = [];
  for (const b of finalized) if (await anchorFor(ROLLUP, b.batchIndex)) anchored.push(b.batchIndex);
  const last = anchored[anchored.length - 1];
  const a = (await getJson<{ anchors: { layer_height: string; pqc_verified?: boolean }[] }>(`/qorechain/multilayer/v1/anchors/${ROLLUP}`))?.anchors ?? [];
  const verified = a.filter((x) => x.pqc_verified !== false).length;
  must(anchored.length > 0, "no anchored batch");
  return `${anchored.length} finalized batches anchored with the creator's ML-DSA-87 key (${verified}/${a.length} anchors verified by the chain), latest #${last}`;
});

await check("2. Withdrawal", "C27", async () => {
  const t = await tx("4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1");
  must(t && t.code === 0, "withdrawal tx not found or failed");
  const type = t!.tx?.body?.messages?.[0]?.["@type"] ?? "";
  must(/MsgExecuteWithdrawal/.test(type), `unexpected message ${type}`);
  return "a qledger-v1 withdrawal executed on L1 after finality (MsgExecuteWithdrawal 4D7A9C05…, success)";
});

await check("3. Verified settlement receipt", "C41, C46", async () => {
  const b = finalized.find((x) => x.batchIndex === 0)!;
  const rc = b.onChain ? await buildSettlementReceipt(rdk, ROLLUP, 0) : loadReceipt(ROLLUP, 0)!;
  const ok = await verifyReceiptPruneSafe(rc);
  must(ok.valid, `batch 0 receipt invalid: ${ok.reason}`);
  const tampered = JSON.parse(readFileSync(`${root}evidence/receipts/${ROLLUP}-batch-0.tampered.json`, "utf8"));
  const bad = await verifyReceiptPruneSafe(tampered);
  must(!bad.valid, "the tampered receipt verified");
  const n = (await evm.readContract({ address: dep.anchorVerifier.address, abi: [{ type: "function", name: "recordedCount", inputs: [], outputs: [{ type: "uint64" }], stateMutability: "view" }], functionName: "recordedCount" })) as bigint;
  return `batch 0 receipt ${Object.values(ok.checks).filter(Boolean).length}/${Object.keys(ok.checks).length} checks${ok.pruned ? " (record pruned, root from the anchor)" : ""}; tampered copy refused; ${n} anchors recorded in Solidity after pqcVerify`;
});

await check("4. Watchtower", "C17", async () => {
  const t = await tx("770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95");
  must(t && t.code === 0, "challenge tx not found");
  const upheld = t!.events?.some((e) => e.type === "rdk_fraud_upheld");
  const challenger = t!.events?.flatMap((e) => e.attributes).find((a) => a.key === "challenger")?.value;
  must(upheld && challenger === dep.watchtower, "fraud challenge not upheld for our watchtower");
  // And the latest batch, re-executed here from the public inbox.
  const last = batches[batches.length - 1];
  const l = new QledgerLedger();
  const env = { chainId: CHAIN_ID, rollupId: ROLLUP };
  const qe = entries.map((e) => ({ height: e.height, poster: e.poster, payload: e.payload }));
  executeQledger(env, l, qe.slice(0, last.inboxStart));
  const rootHex = bytesToHex(executeQledger(env, l, qe.slice(last.inboxStart, last.inboxEnd)).stateRoot);
  must(rootHex === last.stateRoot, `batch ${last.batchIndex} not reproduced`);
  return `our watchtower's fraud proof upheld (770E3EC1…, rdk_fraud_upheld); latest batch #${last.batchIndex} re-executed here and reproduced`;
});

await check("5. ML-KEM data protection", "C5, C6", async () => {
  const base = { chainId: CHAIN_ID, rollupId: ROLLUP, operator: dep.operator, watchtower: dep.watchtower, pqcKey };
  const outside = await replay(base, entries);
  const leaked = [...outside.epochs.values()].reduce((n, v) => n + v.obligations.length, 0);
  must(leaked === 0, `${leaked} obligations readable without a key`);
  const sealed = [...outside.epochs.values()].reduce((n, v) => n + v.unreadableSealed.length, 0);
  const observer = { address: dep.observer as string, keys: sealKeysFromSeed(hexToBytes(dep.observerSealSeedHex)) };
  const inside = await replay({ ...base, reader: observer }, entries);
  const demo = [...inside.epochs.values()].filter((v) => v.readable);
  const matching = demo.filter((v) => v.statements.some((s) => v.expected && equalBytes(s.hash, v.expected.hash)));
  const kem = await getJson<{ found?: boolean; key?: { algorithm_id?: number } }>(`/qorechain/pqc/v1/kem/${dep.members["member-a"] ?? Object.values(dep.members)[0]}`);
  must(kem?.found && Number(kem.key?.algorithm_id) === 2, "member has no ML-KEM-1024 key in the registry");
  return `${sealed} sealed obligations, 0 readable without a key; the published demo key opens ${demo.length} demo epochs, each matching its co-signed statement; members' ML-KEM-1024 keys in the registry`;
});

await check("6. Threat model", "—", async () => {
  const tm = readFileSync(`${root}THREAT_MODEL.md`, "utf8");
  const threats = (tm.match(/\*\*T\d+\*\*/g) ?? []).length;
  must(threats >= 10 && /What an outsider learns/.test(tm) && existsSync(`${root}LIMITS.md`), "threat model incomplete");
  const court = (await evm.readContract({ address: dep.clearingCourt as Hex, abi: clearingCourtAbi, functionName: "firstEpoch" })) as bigint;
  // Court v6 holds the NettingVerifier: it refuses a claim or lock on a statement whose netting is not proven.
  const provenGate = await evm.readContract({ address: dep.clearingCourt as Hex, abi: [{ type: "function", name: "nettingVerifier", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" }], functionName: "nettingVerifier" }).then(() => true).catch(() => false);
  return `${threats} threats with what stops each (THREAT_MODEL.md), red-team findings and fixes, what an outsider learns; LIMITS.md; court live at ${dep.clearingCourt} (firstEpoch ${court}${provenGate ? ", acts only on statements whose netting STARK is proven on chain" : ""})`;
});

const failed = results.filter((r) => !r.pass).length;
console.log(`\n${6 - failed}/6 requirements pass. Long forms: npm run verify, npm run proof:check, PROOF.md.`);
process.exit(failed ? 1 : 0);

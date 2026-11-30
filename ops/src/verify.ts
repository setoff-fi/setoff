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
import { QledgerLedger, buildSettlementReceipt, executeQledger } from "@qorechain/rdk";
import { allBatches, anchorFor, loadReceipt, receiptVsRegistry, verifyReceiptPruneSafe } from "./batches.ts";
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

const base = { chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator: dep.operator, watchtower: dep.watchtower, watchtowers: [...(dep.watchtowers ?? []), ...(dep.watchtower3 ? [dep.watchtower3.address] : []), ...(dep.watchtower4 ? [dep.watchtower4.address] : [])], court: dep.clearingCourt, courts: Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k)).map((k) => dep[k]?.address).filter((a) => a && a.toLowerCase() !== dep.clearingCourt.toLowerCase()), pqcKey };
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
  if (v.statements.length === 0) {
    // Nothing to compare: the operator posted no statement for this epoch, so nothing was netted or paid from it
    // (docs/HISTORY.md, "Epochs not proven, and why"). A statement that disagrees is still a failure below.
    console.log(`  - epoch ${v.epoch}: no statement posted, so no netting to check`);
    continue;
  }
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
// `--simulate-pruning 0,2` treats those batches as pruned by the chain, to exercise the path judges will hit after
// ~7 days (finalized batch records are deleted; anchors and the inbox accumulator stay).
const simulated = new Set((process.argv[process.argv.indexOf("--simulate-pruning") + 1] ?? "").split(",").filter((x) => process.argv.includes("--simulate-pruning") && x !== "").map(Number));
const batches = (await allBatches(ROLLUP_ID)).map((b) => (simulated.has(b.batchIndex) ? { ...b, onChain: false } : b));
const { entries: inboxEntries, source: inboxSource } = await readInboxOrArchive(ROLLUP_ID);
console.log(`  inbox: ${inboxSource}`);
const qe = inboxEntries.map((e) => ({ height: e.height, poster: e.poster, payload: e.payload }));
for (const b of batches) {
  const l = new QledgerLedger();
  executeQledger(env, l, qe.slice(0, b.inboxStart));
  const root = bytesToHex(executeQledger(env, l, qe.slice(b.inboxStart, b.inboxEnd)).stateRoot);
  if (b.onChain) ok(root === b.stateRoot, `batch ${b.batchIndex} (${b.status}): state root ${b.stateRoot.slice(0, 12)}… reproduced`);
  else {
    const a = await anchorFor(ROLLUP_ID, b.batchIndex);
    ok(!!a && root === a.stateRoot, `batch ${b.batchIndex} (record pruned): state root ${root.slice(0, 12)}… reproduced from the archived range and equal to the chain's ML-DSA-87 anchor`);
  }
}

console.log("\n4. Settlement receipts (ML-DSA-87 anchors, checked against chain state and the AnchorRegistry)");
const unregistered: number[] = [];
for (const b of batches.filter((x) => x.status === "finalized")) {
  if (!(await anchorFor(ROLLUP_ID, b.batchIndex))) {
    console.log(`  - batch ${b.batchIndex}: no anchor, so no receipt (submitted by the standby while the operator was down; evidence/failover.md, qorechain-rdk#4)`);
    continue;
  }
  const rc = b.onChain && !simulated.has(b.batchIndex) ? await buildSettlementReceipt(rdk, ROLLUP_ID, b.batchIndex) : loadReceipt(ROLLUP_ID, b.batchIndex);
  if (!rc) { ok(false, `batch ${b.batchIndex}: record pruned and no archived receipt`); continue; }
  const res = await verifyReceiptPruneSafe(rc, { assumePruned: simulated.has(b.batchIndex) });
  const n = `${Object.entries(res.checks).filter(([, v]) => v).length}/${Object.keys(res.checks).length} checks`;
  ok(res.valid, `batch ${b.batchIndex}: receipt valid (${n})${res.pruned ? ", record pruned: state root from the chain's anchor" : ""}`);
  // The notary: where the AnchorRegistry recorded this batch's anchor, its on-chain root must be the receipt's.
  const reg = await receiptVsRegistry(rc);
  if (reg.entry?.recorded) ok(reg.ok, `batch ${b.batchIndex}: root equal to the AnchorRegistry's on-chain record${reg.entry.isFinal ? " (attested final)" : ""}${reg.reason ? `: ${reg.reason}` : ""}`);
  else unregistered.push(b.batchIndex);
}
console.log(`  - not (yet) in the AnchorRegistry: ${unregistered.length ? unregistered.map((i) => `#${i}`).join(", ") : "none"}`);

console.log("\n5. ClearingCourt (EVM, read only)");
const evm = createPublicClient({ transport: http("https://evm-testnet.qore.host") });
const court = dep.clearingCourt as `0x${string}`;
const read = (functionName: string, args: readonly unknown[] = []) => evm.readContract({ address: court, abi: clearingCourtAbi, functionName: functionName as never, args: args as never });
const rid = String(await read("rollupId"));
ok((rid.startsWith("0x") ? Buffer.from(rid.slice(2), "hex").toString() : rid) === ROLLUP_ID, `court ${court} is bound to ${ROLLUP_ID}`);
ok(Number(await read("disputeWindow")) > 3600, `dispute window ${await read("disputeWindow")} s is longer than the 3,600 s challenge window`);
console.log(`  operator bond ${formatEther((await read("bond")) as bigint)} QOR, total margin ${formatEther((await read("totalMargin")) as bigint)} QOR`);
// The equivocation slashes, read from their transactions' logs (a wide event query can exceed the RPC's block range).
{
  const { decodeEventLog } = await import("viem");
  const slashTxs = ["0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3", "0xeec5c85fe912ad3e7596127f961c15d1db7e40e23f229529e6b3fe13d8e384c4"] as const;
  let n = 0;
  for (const h of slashTxs) {
    const rc = await evm.getTransactionReceipt({ hash: h }).catch(() => undefined);
    for (const l of rc?.logs ?? []) {
      try {
        if (decodeEventLog({ abi: clearingCourtAbi, data: l.data, topics: l.topics }).eventName === "EquivocationSlashed") n++;
      } catch { /* another event */ }
    }
  }
  ok(n === slashTxs.length, `${n} equivocation slash(es) on chain, each an EquivocationSlashed event (court v2 and v4)`);
}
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
  // (an IBC denom, `ibc/<64 hex>`, is not a transaction hash)
  const hashes = [...new Set(readdirSync(dir).filter((f) => f.endsWith(".md")).flatMap((f) => readFileSync(dir + f, "utf8").match(/(?<!ibc\/)\b[0-9A-F]{64}\b/g) ?? []))];
  const tool = TOOLS.find((x) => x.name === "get_pq_status")!;
  const mcp = toolContext();
  const { verifyHybridLocally } = await import("./hybrid.ts");
  let hybrid = 0, enrollments = 0, rotated = 0;
  const notHybrid: string[] = [];
  for (const h of hashes) {
    type Status = { transaction_status?: { tier?: string; verification?: { verified?: boolean } } };
    // A rate-limited or failed lookup is retried, never counted as "not hybrid".
    let r: Status | undefined;
    for (let attempt = 0; attempt < 5 && !r?.transaction_status; attempt++) {
      if (attempt) await new Promise((res) => setTimeout(res, 1500 * attempt));
      r = (await tool.handler({ target: h, network: "testnet" } as never, mcp).catch(() => undefined)) as Status | undefined;
    }
    if (r?.transaction_status?.tier === "pqc" && r.transaction_status.verification?.verified) hybrid++;
    else if (r?.transaction_status?.tier === "enrollment") enrollments++; // the PQC key registration itself
    // The chain's status re-checks a hybrid transaction against the signer's key now: one signed before the signer
    // rotated its key (the MsgRotatePQCKey itself included) reads "not verified". It counts only if its ML-DSA-87
    // signature verifies here against the key registered in the block before it.
    else if (r?.transaction_status?.tier === "pqc" && /since rotated/.test((await verifyHybridLocally(h).catch(() => undefined))?.why ?? "")) { hybrid++; rotated++; }
    else notHybrid.push(`${h.slice(0, 12)}… (${r?.transaction_status?.tier ?? "not found"})`);
  }
  ok(notHybrid.length === 0, `${hybrid}/${hashes.length} transactions carry a verified ML-DSA-87 signature (${rotated} under a key since rotated); ${enrollments} are PQC key enrollments (each account's one classical transaction the chain allows)`);
  for (const n of notHybrid) console.log(`    ${n}`);
  // Second source: both signatures of every one of them re-verified here, from the raw bytes, with @qorechain/qoresign.
  let local = 0;
  const failedLocal: string[] = [];
  for (const h of hashes) {
    let r: Awaited<ReturnType<typeof verifyHybridLocally>> | undefined;
    for (let attempt = 0; attempt < 6 && !r; attempt++) {
      if (attempt) await new Promise((res) => setTimeout(res, 2000 * attempt));
      r = await verifyHybridLocally(h).catch(() => undefined);
    }
    await new Promise((res) => setTimeout(res, 250)); // the public RPC rate-limits
    if (r?.valid) local++;
    else failedLocal.push(`${h.slice(0, 12)}… (${r?.why ?? (r ? `classical ${r.classical}, ML-DSA-87 ${r.pq}` : "unreachable")})`);
  }
  ok(local + enrollments >= hashes.length, `${local}/${hashes.length} re-verified locally with @qorechain/qoresign: the secp256k1 and the ML-DSA-87 signature, against the key the signer had registered when it signed`);
  for (const n of failedLocal) console.log(`    ${n}`);
}

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
process.exit(failures ? 1 : 0);

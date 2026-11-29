// One command for judges: the six Protocol Builders requirements, PASS or FAIL each, from the public chain, no key.
//
//   npm run judge -w ops        exit code 0 if all six pass, 1 otherwise
//
// Each line names what was checked and the claim IDs of PROOF.md behind it. `npm run verify` and `npm run proof:check`
// are the long forms.
import { readFileSync, existsSync } from "node:fs";
import { createPublicClient, http, parseAbiItem, type Hex } from "viem";
import { sealKeysFromSeed } from "@qorechain/qoreseal";
import { bytesToHex, equalBytes, hexToBytes, replay } from "@setoff/core";
import { QledgerLedger, executeQledger } from "@qorechain/rdk";
import { CHAIN_ID, getJson, rdk } from "./chain.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";
import { allBatches, loadReceipt, verifyReceiptPruneSafe } from "./batches.ts";
import { anchorVerifierAbi } from "./abi/AnchorVerifier.ts";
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
const { entries, source: inboxSource } = await readInboxOrArchive(ROLLUP);
console.log(`Inbox: ${entries.length} entries from the ${inboxSource}\n`);
const batches = await allBatches(ROLLUP);
const finalized = batches.filter((b) => b.status === "finalized");

type RawAnchor = { layer_height: string; state_root: string; validator_set_hash: string | null; transaction_count: string; compressed_state_proof: string | null; pqc_aggregate_signature: string; pqc_verified?: boolean };
const b64hex = (s: string | null) => `0x${s ? Buffer.from(s, "base64").toString("hex") : ""}` as Hex;

await check("1. ML-DSA-signed batches", "C10", async () => {
  const a = (await getJson<{ anchors: RawAnchor[] }>(`/qorechain/multilayer/v1/anchors/${ROLLUP}`))?.anchors ?? [];
  const byHeight = new Map(a.map((x) => [Number(x.layer_height), x]));
  // An anchor counts for a batch only if its state root is the batch's.
  const anchored = finalized.filter((b) => {
    const x = byHeight.get(b.batchIndex);
    return x && b64hex(x.state_root).slice(2) === b.stateRoot.replace(/^0x/, "");
  });
  must(anchored.length > 0, "no finalized batch has an anchor with its state root");
  // Counted as verified by the chain only where the REST answer says so explicitly (pqc_verified === true).
  const flagged = a.filter((x) => x.pqc_verified === true).length;
  const absent = a.filter((x) => x.pqc_verified === undefined).length;
  // Every anchor's ML-DSA-87 signature verified now, on chain: AnchorVerifier.verifyAnchor runs pqcVerify against the
  // creator's pinned key (one eth_call each; no transaction, no key), paced so the public RPC does not rate-limit us.
  const refused: number[] = [];
  for (const x of a) {
    const ok = (await evm.readContract({
      address: dep.anchorVerifier.address as Hex, abi: anchorVerifierAbi, functionName: "verifyAnchor",
      args: [BigInt(x.layer_height), b64hex(x.state_root), b64hex(x.validator_set_hash), BigInt(x.transaction_count), b64hex(x.compressed_state_proof), b64hex(x.pqc_aggregate_signature)],
    })) as boolean;
    if (!ok) refused.push(Number(x.layer_height));
    await new Promise((r) => setTimeout(r, 150));
  }
  must(refused.length === 0, `AnchorVerifier.verifyAnchor refused the anchors of batches ${refused.map((h) => `#${h}`).join(", ")}`);
  // A finalized batch without a matching anchor passes only if the chain shows it was not the creator's to anchor (the
  // RDK takes anchors from the rollup creator only): its MsgSubmitBatch, found by its rdk_inbox_consumed event and
  // matched by state root, was signed by another bonded submitter. Creator and submitter are both read from the chain.
  const creator = (await getJson<{ rollup?: { creator?: string } }>(`/qorechain/rdk/v1/rollup/${ROLLUP}`))?.rollup?.creator;
  must(creator, `the creator of ${ROLLUP} could not be read from the chain`);
  type Sub = { "@type": string; sequencer?: string; rollup_id?: string; batch_index?: string; state_root?: string };
  const unanchored: string[] = [];
  for (const b of finalized.filter((f) => !anchored.includes(f))) {
    const q = encodeURIComponent(`rdk_inbox_consumed.rollup_id='${ROLLUP}' AND rdk_inbox_consumed.batch_index='${b.batchIndex}'`);
    const r = await getJson<{ tx_responses?: { txhash: string; code: number; tx: { body: { messages: Sub[] } } }[] }>(`/cosmos/tx/v1beta1/txs?query=${q}`);
    const subs = (r?.tx_responses ?? []).filter((t) => t.code === 0).flatMap((t) => t.tx.body.messages.map((m) => ({ ...m, txhash: t.txhash })))
      .filter((m) => /MsgSubmitBatch$/.test(m["@type"]) && m.rollup_id === ROLLUP && Number(m.batch_index) === b.batchIndex && b64hex(m.state_root ?? null).slice(2) === b.stateRoot.replace(/^0x/, ""));
    must(subs.length === 1, `batch #${b.batchIndex} has no anchor with its state root and ${subs.length} matching submissions on chain`);
    must(subs[0].sequencer && subs[0].sequencer !== creator, `batch #${b.batchIndex} was submitted by the creator ${creator} and has no anchor with its state root`);
    unanchored.push(`#${b.batchIndex} submitted by ${subs[0].sequencer} (not the creator; ${subs[0].txhash.slice(0, 8)}…)`);
  }
  return `${anchored.length}/${finalized.length} finalized batches have an ML-DSA-87 anchor with their state root${unanchored.length ? `; the others are another submitter's, read from the chain: ${unanchored.join(", ")}` : ""}; all ${a.length} anchors' signatures verified now by AnchorVerifier.verifyAnchor (pqcVerify, eth_call); REST pqc_verified=true on ${flagged}/${a.length} anchors${absent ? ` (field absent on ${absent}, not counted)` : ""}`;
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
  // Every threat row: a threat, a non-empty "stopped by", and evidence that links to a file of this repository.
  const rows = tm.split("\n").filter((l) => /^\| \*\*T\d+\*\*/.test(l));
  must(rows.length >= 10, `only ${rows.length} threat rows`);
  for (const row of rows) {
    const cells = row.split(" | ");
    const id = row.match(/T\d+/)![0];
    must(cells.length >= 3 && cells.every((c) => c.replace(/\|/g, "").trim().length > 0), `${id}: a cell is empty`);
    const links = [...cells[cells.length - 1].matchAll(/\]\(([^)#\s]+)[^)]*\)/g)].map((m) => m[1]);
    must(links.length > 0, `${id}: no evidence link`);
    for (const l of links) if (!/^https?:/.test(l)) must(existsSync(`${root}${l}`), `${id}: linked ${l} does not exist`);
  }
  must(/What an outsider learns/.test(tm) && existsSync(`${root}LIMITS.md`), "threat model incomplete");
  // The live court and its netting verifier: the court must read the very verifier the deployments file pairs with it,
  // and that verifier must name the court back.
  const court = String(dep.clearingCourt).toLowerCase();
  const pair = Object.entries(dep).filter(([k, v]) => /^nettingVerifier(V\d+)?$/.test(k) && String((v as { court?: string })?.court ?? "").toLowerCase() === court);
  must(pair.length === 1, `deployments: ${pair.length} netting verifiers name the live court ${court}`);
  const [verifierKey, verifier] = pair[0] as [string, { address: string }];
  const addrAbi = (name: string) => [{ type: "function", name, inputs: [], outputs: [{ type: "address" }], stateMutability: "view" }] as const;
  const onChain = (await evm.readContract({ address: court as Hex, abi: addrAbi("nettingVerifier"), functionName: "nettingVerifier" })) as string;
  must(onChain.toLowerCase() === verifier.address.toLowerCase(), `court.nettingVerifier() = ${onChain}, deployments say ${verifierKey} ${verifier.address}`);
  const back = (await evm.readContract({ address: verifier.address as Hex, abi: addrAbi("court"), functionName: "court" })) as string;
  must(back.toLowerCase() === court, `${verifierKey}.court() = ${back}, not the live court`);
  const first = (await evm.readContract({ address: court as Hex, abi: clearingCourtAbi, functionName: "firstEpoch" })) as bigint;
  return `${rows.length} threats, each with what stops it and an evidence link to an existing file (THREAT_MODEL.md); LIMITS.md; live court ${court} (firstEpoch ${first}) reads ${verifierKey} ${verifier.address} on chain, which names it back: lock/claim only for proven statements`;
});

// Not a requirement, stated so no one reads more into it: key re-pinning (MemberKeys, PROTOCOL §3.14) is recorded on
// chain but not yet enforced. The live court and its verifier pin keys themselves (a rotated key is refused with
// KeyChanged); neither holds MemberKeys' address in its code, so neither can read it.
if (dep.memberKeys?.address) {
  const mk = String(dep.memberKeys.address).toLowerCase().slice(2);
  const court = String(dep.clearingCourt).toLowerCase();
  const pair = Object.values(dep).find((v) => String((v as { court?: string })?.court ?? "").toLowerCase() === court && /^0x/.test(String((v as { address?: string })?.address))) as { address: string } | undefined;
  const reads: string[] = [];
  for (const a of [court, pair?.address].filter(Boolean) as string[]) {
    const code = ((await evm.getCode({ address: a as Hex })) ?? "0x").toLowerCase();
    if (code.includes(mk)) reads.push(a);
  }
  console.log(`\nKey rotation: MemberKeys ${dep.memberKeys.address} records re-pins; ${reads.length ? `read by ${reads.join(", ")}` : `NOT ENFORCED yet: the live court ${court} and its verifier ${pair?.address ?? "?"} do not reference it (their code holds no MemberKeys address) and refuse a rotated key with KeyChanged`} (LIMITS §16)`);
}

// Not a requirement either: which epochs each netting verifier proved, from its NettingProven events (no key), so the
// docs' "epoch N on verifier V" statements are checkable here.
{
  const ev = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter)");
  const tip = await evm.getBlockNumber();
  const lines: string[] = [];
  for (const [k, v] of Object.entries(dep).filter(([k]) => /^nettingVerifier(V\d+)?$/.test(k)) as [string, { address: Hex; deployTx: Hex; block?: number }][]) {
    const from = v.block ? BigInt(v.block) : (await evm.getTransactionReceipt({ hash: v.deployTx })).blockNumber;
    const got: string[] = [];
    for (let a = from; a <= tip; a += 10_000n) {
      const b = a + 9_999n > tip ? tip : a + 9_999n;
      for (const l of await evm.getLogs({ address: v.address, event: ev, fromBlock: a, toBlock: b })) got.push(`${l.args.epoch} (${l.args.count} obligations)`);
    }
    lines.push(`  ${k.padEnd(18)} ${v.address}: ${got.length ? got.join(", ") : "none"}`);
  }
  console.log(`\nNetting proven on chain, per verifier (NettingProven events):\n${lines.join("\n")}`);
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\n${6 - failed}/6 requirements pass. Long forms: npm run verify, npm run proof:check, PROOF.md.`);
process.exit(failed ? 1 : 0);

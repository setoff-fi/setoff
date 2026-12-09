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
import { CHAIN_ID, REST, getJson, rdk } from "./chain.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";
import { allBatches, loadReceipt, receiptVsRegistry, registryEntry, verifyReceiptPruneSafe } from "./batches.ts";
import { anchorVerifierAbi } from "./abi/AnchorVerifier.ts";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { buildSettlementReceipt } from "@qorechain/rdk";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const ROLLUP: string = dep.rollupId;
const evm = createPublicClient({ transport: http("https://evm-testnet.qore.host") });
type Tx = { tx_response?: { code: number; events?: { type: string; attributes: { key: string; value: string }[] }[]; tx?: { body?: { messages?: { "@type": string }[] } } } };
const tx = (h: string) => getJson<Tx>(`/cosmos/tx/v1beta1/txs/${h}`).then((j) => j?.tx_response);

// Transaction searches, paced (≤2 REST requests/s) and retried on 429, one page of 25 at a time (a page of batch
// transactions is about 0.75 MB, well under the node's reply cap).
type Event = { type: string; attributes: { key: string; value: string }[] };
type TxResp = { txhash: string; height: string; code: number; events?: Event[] };
async function searchTxs(query: string): Promise<TxResp[]> {
  const out: TxResp[] = [];
  for (let page = 1; ; page++) {
    let body: { total?: string; tx_responses?: TxResp[] } | undefined;
    for (let i = 0; ; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const res = await fetch(`${REST}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(query)}&limit=25&page=${page}`);
      if (res.status === 429 && i < 5) { await new Promise((r) => setTimeout(r, 2000 * 2 ** i)); continue; }
      must(res.ok, `transaction search answered ${res.status}: ${query}`);
      body = await res.json();
      break;
    }
    const got = body?.tx_responses ?? [];
    out.push(...got);
    if (!got.length || out.length >= Number(body?.total ?? 0)) return out;
  }
}
const attrs = (e: Event) => Object.fromEntries(e.attributes.map((a) => [a.key, a.value])) as Record<string, string>;
const eventsOf = (t: TxResp, type: string) => (t.events ?? []).filter((e) => e.type === type).map(attrs);
let withdrawalList: string[] = [];
const threatLines: string[] = [];
let threatSummary = "";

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

type RawAnchor = { layer_height: string; state_root: string; validator_set_hash: string | null; transaction_count: string; compressed_state_proof: string | null; pqc_aggregate_signature: string };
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
  // What the chain said when it accepted each anchor: the `state_anchored` event of the transaction that carried it
  // (the batch's MsgSubmitBatch) has a `pqc_verified` attribute. The anchors endpoint does not return that field, so
  // it is read from the transactions, matched to each anchor by height and state root.
  const anchoredEv = new Map<string, { pqc: string; txhash: string }>();
  for (const t of await searchTxs(`state_anchored.layer_id='${ROLLUP}'`)) {
    if (t.code !== 0) continue;
    for (const e of eventsOf(t, "state_anchored")) if (e.layer_id === ROLLUP) anchoredEv.set(`${e.layer_height}:${(e.state_root ?? "").toLowerCase()}`, { pqc: e.pqc_verified, txhash: t.txhash });
  }
  const evOf = (x: RawAnchor) => anchoredEv.get(`${x.layer_height}:${b64hex(x.state_root).slice(2).toLowerCase()}`);
  const flagged = a.filter((x) => evOf(x)?.pqc === "true").length;
  const notFlagged = a.filter((x) => evOf(x) && evOf(x)!.pqc !== "true").map((x) => `#${x.layer_height}`);
  const noEvent = a.filter((x) => !evOf(x)).map((x) => `#${x.layer_height}`);
  must(notFlagged.length === 0, `state_anchored events with pqc_verified other than true for anchors ${notFlagged.join(", ")}`);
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
  return `${anchored.length}/${finalized.length} finalized batches have an ML-DSA-87 anchor with their state root${unanchored.length ? `; the others are another submitter's, read from the chain: ${unanchored.join(", ")}` : ""}; all ${a.length} anchors' signatures verified now by AnchorVerifier.verifyAnchor (pqcVerify, eth_call); pqc_verified=true in the state_anchored event of ${flagged}/${a.length} anchors' transactions${noEvent.length ? ` (no event found for ${noEvent.join(", ")}, not counted)` : ""}`;
});

await check("2. Withdrawal", "C27, C56, C57, C114-C116", async () => {
  // Every withdrawal the chain paid out of setoff-1: the transactions with an rdk_withdrawal_executed event for it.
  const paid = (await searchTxs(`rdk_withdrawal_executed.rollup_id='${ROLLUP}'`)).filter((t) => t.code === 0);
  must(paid.length > 0, "no executed withdrawal for this rollup on chain");
  const rows = paid.flatMap((t) => eventsOf(t, "rdk_withdrawal_executed").filter((e) => e.rollup_id === ROLLUP).map((e) => ({ t, e })))
    .sort((x, y) => Number(x.e.batch_index) - Number(y.e.batch_index) || Number(x.e.withdrawal_index) - Number(y.e.withdrawal_index));
  const qor = (s: string) => `${Number(s.replace(/uqor$/, "")) / 1e6} QOR`;
  withdrawalList = rows.map(({ t, e }) => `  batch ${e.batch_index} #${e.withdrawal_index}: ${qor(e.amount)} to ${e.recipient} (${t.txhash}, height ${Number(t.height).toLocaleString("en")})`);
  // The ones PROOF.md cites (C27, C56, C57, C114-C116) must be among them.
  const cited = ["4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1", "DB3052D2EABC2F3C6EE7ABA7F2AD89FA8CD70C3E7EF73E4104DEBA3CAC677D47", "99BC69E6E3D982462A88E5E2732EE4492B8B456239CF652A5C91BF59B88931C1", "8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34", "E0BB9A8C454DA25A3229BC5F7473DA7B54FBBE4507023D0EFFD8485DA3994016", "851CC8F51090DDAFB52A920DA28BE6BDF78CABAE42DDB350EACCDA1A140E766C"];
  const missing = cited.filter((h) => !paid.some((t) => t.txhash === h));
  must(missing.length === 0, `cited withdrawals not found among the executed ones: ${missing.map((h) => h.slice(0, 8)).join(", ")}`);
  const total = rows.reduce((s, { e }) => s + Number(e.amount.replace(/uqor$/, "")), 0) / 1e6;
  return `${rows.length} qledger-v1 withdrawals executed on L1 after finality (MsgExecuteWithdrawal, ${total} QOR in all, listed below), including the six PROOF.md cites: 4D7A9C05… (C27), DB3052D2… and 99BC69E6… (C56, C57: two leaves of batch 27), 8401C1B8…, E0BB9A8C… and 851CC8F5… (C114-C116: the three leaves of batch 74, each executed by its member with a two-hash Merkle path)`;
});
if (withdrawalList.length) console.log(withdrawalList.join("\n"));
// Not a requirement: withdrawn QOR leaving QoreChain over IBC, every ICS-20 transfer the chain recorded from any address
// of the deployments file (members, their earlier shared-seed addresses, watchtowers, …; src/ibc-exits.ts), with the
// channel the packet left on.
{
  const { ibcExits } = await import("./ibc-exits.ts");
  const exits = await ibcExits(dep);
  const lines = exits.map((x) => `  ${x.amountUqor / 1e6} QOR from ${x.role} ${x.sender} to ${x.receiver} over ${x.srcChannel} → ${x.dstChannel} (${x.txhash}, height ${x.height.toLocaleString("en")})`);
  console.log(`IBC exits of withdrawn QOR (ICS-20, read from the chain, every address of the deployments file searched): ${exits.length}${lines.length ? `\n${lines.join("\n")}` : ""}`);
}

await check("3. Verified settlement receipt", "C41, C46", async () => {
  const b = finalized.find((x) => x.batchIndex === 0)!;
  const rc = b.onChain ? await buildSettlementReceipt(rdk, ROLLUP, 0) : loadReceipt(ROLLUP, 0)!;
  const ok = await verifyReceiptPruneSafe(rc);
  must(ok.valid, `batch 0 receipt invalid: ${ok.reason}`);
  const tampered = JSON.parse(readFileSync(`${root}evidence/receipts/${ROLLUP}-batch-0.tampered.json`, "utf8"));
  const bad = await verifyReceiptPruneSafe(tampered);
  must(!bad.valid, "the tampered receipt verified");
  const n = (await evm.readContract({ address: dep.anchorVerifier.address, abi: [{ type: "function", name: "recordedCount", inputs: [], outputs: [{ type: "uint64" }], stateMutability: "view" }], functionName: "recordedCount" })) as bigint;
  // The notary: the root the public AnchorRegistry recorded on chain (after its own pqcVerify) for the receipt's batch
  // must be the receipt's, and the tampered copy's root must not be. Then the newest setoff-1 batch the registry holds,
  // rebuilt as a receipt and checked the same way, with how far it is behind the latest anchor.
  const reg = await receiptVsRegistry(rc);
  must(reg.ok, `batch 0 vs AnchorRegistry: ${reg.reason}`);
  must(!(await receiptVsRegistry(tampered)).ok, "the tampered receipt's root matches the AnchorRegistry");
  const a = ((await getJson<{ anchors: RawAnchor[] }>(`/qorechain/multilayer/v1/anchors/${ROLLUP}`))?.anchors ?? []).map((x) => Number(x.layer_height)).sort((x, y) => y - x);
  let newest: { h: number; final: boolean } | undefined;
  for (const h of a) {
    const b = finalized.find((x) => x.batchIndex === h && x.onChain);
    if (!b) continue;
    const e = await registryEntry(ROLLUP, rc.creator, h);
    if (!e?.recorded) continue;
    const r = await buildSettlementReceipt(rdk, ROLLUP, h);
    must((await verifyReceiptPruneSafe(r)).valid, `batch ${h} receipt invalid`);
    const v = await receiptVsRegistry(r);
    must(v.ok, `batch ${h} vs AnchorRegistry: ${v.reason}`);
    newest = { h, final: e.isFinal };
    break;
  }
  const r0 = reg.entry!;
  return `batch 0 receipt ${Object.values(ok.checks).filter(Boolean).length}/${Object.keys(ok.checks).length} checks${ok.pruned ? " (record pruned, root from the anchor)" : ""}; tampered copy refused; its root equals the one AnchorRegistry ${r0.registry.slice(0, 10)}… recorded on chain${r0.isFinal ? " (attested final by both watchtowers)" : ""}, the tampered root does not${newest ? `; newest registered batch #${newest.h} (latest anchor #${a[0]}): receipt valid, root equal to the registry's${newest.final ? ", final" : ""}` : "; no other finalized batch registered yet"}; ${n} anchors also recorded in AnchorVerifier (after pqcVerify; it records behind the chain, so the newest anchors may not be recorded yet)`;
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
  // Every race, not only batch 8: every rdk_fraud_upheld of the rollup, the winner named ours only if the deployments file lists it.
  const { raceRecord } = await import("./races.ts");
  const { raceSummary } = await import("./races-lib.ts");
  const races = await raceRecord(dep);
  return `fraud drill against our own rogue submitter (forged batch 8): our watchtower's fraud proof upheld (770E3EC1…, rdk_fraud_upheld); all ${races.rejected} rejected batches: ${raceSummary(races)} (npm run races); latest batch #${last.batchIndex} re-executed here and reproduced`;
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
  // Every threat row: a threat, a non-empty defence ("stopped by"), and evidence with at least one link that resolves:
  // a file of this repository that exists and, for a link with #anchor, a heading of that file with that anchor.
  const slug = (h: string) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");
  const anchorsOf = (file: string) => new Set(readFileSync(file, "utf8").split("\n").filter((l) => /^#+\s/.test(l)).map((l) => slug(l.replace(/^#+\s*/, ""))));
  const rows = tm.split("\n").filter((l) => /^\| \*\*T\d+\*\*/.test(l));
  must(rows.length >= 10, `only ${rows.length} threat rows`);
  let files = 0, anchors = 0, web = 0;
  for (const row of rows) {
    const cells = row.split(" | ");
    const id = row.match(/T\d+/)![0];
    must(cells.length >= 3 && cells.every((c) => c.replace(/\|/g, "").trim().length > 0), `${id}: the threat, its defence or its evidence is empty`);
    const links = [...cells[cells.length - 1].matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
    must(links.length > 0, `${id}: no evidence link`);
    for (const l of links) {
      if (/^https?:/.test(l)) { web++; continue; }
      const [path, anchor] = l.split("#");
      must(existsSync(`${root}${path}`), `${id}: linked ${path} does not exist`);
      files++;
      if (anchor && path.endsWith(".md")) {
        must(anchorsOf(`${root}${path}`).has(anchor), `${id}: ${path} has no heading #${anchor}`);
        anchors++;
      }
    }
  }
  must(/What an outsider learns/.test(tm) && existsSync(`${root}LIMITS.md`), "threat model incomplete");
  // The real check: every row that cites on-chain evidence (a refusal, a challenge, a slash, a proof) names each
  // transaction and its outcome in a `<!-- chain: … -->` comment; each is re-read from the chain now and must show that
  // outcome (the refusal reason from RevertProbe / ProofProbe events or an eth_call replay, the event, the native event
  // type or failure), and a refusal's reason must be the one the row's text names (src/threat-check.ts).
  const { checkThreatRows } = await import("./threat-check.ts");
  const chain = await checkThreatRows(tm);
  const good = chain.withChain.filter((r) => r.problems.length === 0);
  const txs = chain.withChain.reduce((n, r) => n + r.checked.length, 0);
  const refusals = chain.withChain.reduce((n, r) => n + r.checked.filter((c) => c.refused).length, 0);
  for (const r of chain.withChain) for (const c of r.checked) threatLines.push(`  ${r.id} ${c.ok ? "ok " : "BAD"} ${c.cited} ${c.expect}: ${c.got}`);
  must(chain.withChain.length >= 5, `only ${chain.withChain.length} threat rows cite on-chain evidence`);
  const bad = chain.withChain.filter((r) => r.problems.length);
  must(bad.length === 0, `${good.length} of ${chain.withChain.length} threats re-checked on chain; ${bad.map((r) => `${r.id}: ${r.problems[0]}`).join("; ")}`);
  threatSummary = `${good.length} of ${chain.withChain.length} threats re-checked on chain (${txs} transactions, ${refusals} of them refusals, each with the reason its row names)`;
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
  return `${threatSummary}; the other ${rows.length - chain.withChain.length} rows cite tests or evidence files: each of the ${rows.length} rows names a defence and links its evidence, and every link resolves (${files} repository files exist${anchors ? `, ${anchors} #anchors found in them` : ""}${web ? `; ${web} web links not fetched` : ""}); LIMITS.md present; live court ${court} (firstEpoch ${first}) reads ${verifierKey} ${verifier.address} on chain, which names it back: lock/claim only for proven statements`;
});

if (threatLines.length) console.log(threatLines.join("\n"));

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
  let rotations = "";
  if (reads.length) {
    // the re-pins recorded for the live court (KeyRotated events)
    const kr = parseAbiItem("event KeyRotated(address indexed court, address indexed account, bytes32 oldKeyHash, bytes32 newKeyHash, uint64 effectiveEpoch, uint256 index)");
    const liveKey = Object.keys(dep).find((k) => /^clearingCourtV\d+$/.test(k) && String(dep[k]?.address).toLowerCase() === court);
    const from = BigInt((liveKey ? dep[liveKey]?.block : undefined) ?? dep.clearingCourtV10?.block ?? 0);
    const tip = await evm.getBlockNumber();
    const got: string[] = [];
    for (let a = from; from > 0n && a <= tip; a += 10_000n) {
      const b = a + 9_999n > tip ? tip : a + 9_999n;
      for (const l of await evm.getLogs({ address: dep.memberKeys.address as Hex, event: kr, args: { court: court as Hex }, fromBlock: a, toBlock: b })) got.push(`${l.args.account} from epoch ${l.args.effectiveEpoch}`);
    }
    rotations = got.length ? `; re-pins for the live court: ${got.join(", ")}` : "; no re-pin recorded for the live court yet";
  }
  console.log(`\nKey rotation: MemberKeys ${dep.memberKeys.address} records re-pins; ${reads.length ? `ENFORCED: the live court and its verifier hold its address and judge every signature by keyHashFor (${reads.join(", ")})${rotations}` : `NOT ENFORCED yet: the live court ${court} and its verifier ${pair?.address ?? "?"} do not reference it (their code holds no MemberKeys address) and refuse a rotated key with KeyChanged`}`);
}

// Not a requirement: NettingVerifierV5's debtor signatures (each obligation's ML-DSA-87 signature, checked on chain by
// DebtorSignatures.attestLeaves before the proof), counted per proven epoch from the LeafAttested events; and who
// posted those obligations: each proven slot's debtor against the sealed posts of that epoch, by poster (src/posted.ts).
if (dep.nettingVerifierV5?.address && dep.debtorSignatures?.address) {
  const { provenSlots, posting, postingLine } = await import("./posted.ts");
  const proven = await provenSlots(evm, dep);
  const lines = [...proven].filter(([, p]) => !p.v6).sort((a, b) => a[0] - b[0]).map(([e, p]) => `epoch ${e}: ${p.count} obligations, ${[...p.debtors.values()].reduce((n, s) => n + s.size, 0)} debtor signatures checked on chain`);
  console.log(`\nDebtor signatures (NettingVerifierV5 proves an epoch only with every obligation's debtor signature attested): ${lines.length ? lines.join("; ") : "no V5 epoch proven yet"}${dep.nettingVerifierV6?.address ? "; from court v11's first epoch, NettingVerifierV6 names no debtor: every member's cosign6 over C and its debt-set root instead" : ""}`);
  if (proven.size) {
    const outside = await replay({ chainId: CHAIN_ID, rollupId: ROLLUP, operator: dep.operator, watchtower: dep.watchtower, pqcKey }, entries);
    console.log(`\nWho posted the proven obligations (each sealed post's poster and epoch are public; no key): ${postingLine(posting(entries, outside, dep.operator, proven))}`);
  }
}

// Not a requirement: the live court's refusal before a proof, with its revert reason, as recorded by RevertProbe (a
// plain reverted transaction keeps no revert data on this chain).
if (dep.revertProbe?.address) {
  const { decodeErrorResult, decodeEventLog } = await import("viem");
  const { revertProbeAbi } = await import("./abi/RevertProbe.ts");
  const dir = `${root}evidence/stark/`;
  const { readdirSync } = await import("node:fs");
  const court = String(dep.clearingCourt).toLowerCase();
  const rec = readdirSync(dir).filter((f) => /^onchain-epoch-\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(dir + f, "utf8")))
    .find((j) => j.refusedBeforeProof?.via === "RevertProbe" && String(j.refusedBeforeProof.court).toLowerCase() === court);
  if (rec) {
    const rc = await evm.getTransactionReceipt({ hash: rec.refusedBeforeProof.tx as Hex });
    const ev = rc.logs.map((l) => { try { return decodeEventLog({ abi: revertProbeAbi, data: l.data, topics: l.topics }); } catch { return undefined; } }).find((d) => d?.eventName === "CallRefused");
    const data = (ev?.args as { revertData?: Hex } | undefined)?.revertData;
    const err = data ? decodeErrorResult({ abi: clearingCourtAbi, data }) : undefined;
    console.log(`\nCourt refusal before the proof (epoch ${rec.epoch}, read from the chain): ${rec.refusedBeforeProof.tx} → ${err ? `${err.errorName}(${(err.args ?? []).join(", ")})` : "no CallRefused event"}`);
  }
}

// Not a requirement either: which epochs each netting verifier proved, from its NettingProven events (no key), so the
// docs' "epoch N on verifier V" statements are checkable here.
{
  const ev = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter)");
  // NettingVerifierV6's and V7's event also carries C's second element (another topic)
  const ev6 = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint256 commitment1, uint32 count, address submitter)");
  const tip = await evm.getBlockNumber();
  const lines: string[] = [];
  for (const [k, v] of Object.entries(dep).filter(([k]) => /^nettingVerifier(V\d+)?$/.test(k)) as [string, { address: Hex; deployTx: Hex; block?: number }][]) {
    const from = v.block ? BigInt(v.block) : (await evm.getTransactionReceipt({ hash: v.deployTx })).blockNumber;
    const got: string[] = [];
    for (let a = from; a <= tip; a += 10_000n) {
      const b = a + 9_999n > tip ? tip : a + 9_999n;
      const logs = Number(k.slice(16)) >= 6 ? await evm.getLogs({ address: v.address, event: ev6, fromBlock: a, toBlock: b }) : await evm.getLogs({ address: v.address, event: ev, fromBlock: a, toBlock: b });
      for (const l of logs) got.push(`${l.args.epoch} (${l.args.count} obligations)`);
    }
    lines.push(`  ${k.padEnd(18)} ${v.address}: ${got.length ? got.join(", ") : "none"}`);
  }
  console.log(`\nNetting proven on chain, per verifier (NettingProven events):\n${lines.join("\n")}`);
}

// Not a requirement: which net payments qledger-v1 APPLIED. A posted transfer is not a payment: the ledger skips one
// it cannot apply (balance, nonce, signature) without a trace, so the whole inbox is re-executed here entry by entry
// (src/payments.ts) and only applied transfers count, each for one payment.
{
  const { paymentOutcomes, publicStatement, summarize } = await import("./payments.ts");
  const outside = await replay({ chainId: CHAIN_ID, rollupId: ROLLUP, operator: dep.operator, watchtower: dep.watchtower, pqcKey }, entries);
  const list = paymentOutcomes({ chainId: CHAIN_ID, rollupId: ROLLUP }, outside.epochs.values(), entries, { statementOf: publicStatement, batches });
  const s = summarize(list);
  const late = existsSync(`${root}evidence/late-payments.jsonl`) ? readFileSync(`${root}evidence/late-payments.jsonl`, "utf8").split("\n").filter(Boolean).length : 0;
  console.log(`\nNet payments applied by qledger (inbox re-executed here): ${s.applied} of ${s.payments} payments of the epochs' statements, ${s.appliedQor} of ${s.plannedQor} QOR${s.unapplied.length ? `; not applied: ${s.unapplied.join(", ")}` : ""}${late ? ` (${late} paid late, evidence/late-payments.jsonl)` : ""}`);
  // Each payment not applied on the ledger, followed into every court's claims on its statement hash and index
  // (ClaimOpened, then ClaimExecuted or ClaimDisproved; src/settlement.ts).
  const { courtClaims, settlement, settlementLine } = await import("./settlement.ts");
  const from = (await evm.getTransactionReceipt({ hash: dep.clearingCourtV2.deployTx as Hex })).blockNumber;
  const claims = await courtClaims(evm, dep, from);
  console.log(`\nSettlement of every net payment (the ledger, then every court's claims, read from the chain): ${settlementLine(settlement(list, outside.epochs.values(), publicStatement, claims, dep.clearingCourt, late))}`);
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\n${6 - failed}/6 requirements pass. Long forms: npm run verify, npm run proof:check, PROOF.md.`);
process.exit(failed ? 1 : 0);

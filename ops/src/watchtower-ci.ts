// The independent watchtower: run by GitHub Actions on GitHub's machines (.github/workflows/watchtower.yml), with its
// own seed (secret WATCHTOWER_CI_MNEMONIC), no operator key, no epoch key and no seat in the court. It re-checks from
// the chain everything an outsider can check about setoff-1 and, when it finds fraud, acts with its own key:
//
//   1. batches: every batch re-executed from the public inbox (checked against the chain's inbox accumulator); a wrong
//      batch still in its challenge window is challenged with the qledger-v1 fraud proof (MsgChallengeBatch);
//   2. anchors: every ML-DSA-87 anchor carries its batch's state root; the latest ones' signatures are verified on
//      chain by AnchorVerifier.verifyAnchor (pqcVerify, eth_call);
//   3. statements: every operator statement's ML-DSA-87 signature; two different statements for one epoch
//      (equivocation) are posted as a signed ALERT with this watchtower's key (and are slashable by anyone in the court);
//   4. netting proofs: for every statement a NettingVerifier marked proven, the proof's member slots are the opening's
//      trading members, the proven commitment is the one the operator posted, and every trading member co-signed.
//      (The STARK itself is re-verified in Python by tools/stark_verify.py in the scheduled verify-testnet workflow.)
//
//   tsx src/watchtower-ci.ts                       one round, report to $WATCHTOWER_REPORT (default /tmp/watchtower-ci.json)
//   tsx src/watchtower-ci.ts --watch-minutes 20    then also judge setoff-1 batches from the mempool for 20 minutes
//
// Without SETOFF_MNEMONIC_WATCHTOWER_CI (or ~/.config/setoff/watchtower-ci.mnemonic) it runs read-only: same checks,
// nothing sent. It never derives anything from the shared testnet seed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  QledgerLedger, buildQledgerFraudProof, checkQledgerFraud, createRdkRegistry, executeQledger, qledgerAccumulate,
  EMPTY_INBOX_ACC, type QledgerEntry,
} from "@qorechain/rdk";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { createPublicClient, http, type Hex } from "viem";
import { ALERT, KIND, bytesToHex, concat, encodeAlert, post, replay, sha256, sign, signedBody, type EpochView } from "@setoff/core";
import { evmMember, memberSlots } from "@setoff/core/stark";
import { CHAIN_ID, client, connectRole, getJson, balanceQor, rdk, type RoleAccount } from "./chain.ts";
import { mnemonicFile, roleKeys } from "./keys.ts";
import { allBatches } from "./batches.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";
import { anchorVerifierAbi } from "./abi/AnchorVerifier.ts";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { nettingVerifierV2Abi } from "./abi/NettingVerifierV2.ts";
import { nettingVerifierV3Abi } from "./abi/NettingVerifierV3.ts";
import { nettingVerifierV4Abi } from "./abi/NettingVerifierV4.ts";
import { log, sleep } from "./util.ts";

const ROLE = "watchtower-ci" as const;
const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const ROLLUP: string = dep.rollupId;
const env = { chainId: CHAIN_ID, rollupId: ROLLUP };
const evm = createPublicClient({ transport: http(client.network.endpoints.evmRpc ?? "https://evm-testnet.qore.host") });
const OUT = process.env.WATCHTOWER_REPORT ?? "/tmp/watchtower-ci.json";
const FEE = { fee: { amount: [{ denom: "uqor", amount: "300000" }], gas: "1500000" } };
const t0 = Date.now();

const hasOwnSeed = !!process.env.SETOFF_MNEMONIC_WATCHTOWER_CI || existsSync(mnemonicFile(ROLE));
const wt: RoleAccount | undefined = hasOwnSeed && !process.argv.includes("--read-only") ? await connectRole(ROLE) : undefined;
const me = wt?.address ?? (hasOwnSeed ? (await roleKeys(ROLE)).address : undefined);

interface Action { what: string; tx?: string; code?: number; height?: number; result?: string }
const report = {
  at: new Date().toISOString(),
  runner: process.env.GITHUB_ACTIONS ? `github-actions ${process.env.RUNNER_OS ?? ""} run ${process.env.GITHUB_RUN_ID ?? "?"}`.trim() : "local",
  rollup: ROLLUP,
  chainId: CHAIN_ID,
  watchtower: me ?? null,
  mode: wt ? "keyed" : "read-only",
  balanceQor: undefined as number | undefined,
  inbox: { entries: 0, source: "" },
  batches: { total: 0, finalized: 0, inWindow: 0, reproduced: 0, prunedCheckedAgainstAnchor: 0, wrong: [] as { index: number; status: string; published: string; reexecuted: string }[] },
  anchors: { total: 0, matchingBatchRoot: 0, mismatched: [] as number[], signaturesVerifiedOnChain: [] as number[], signaturesRefused: [] as number[] },
  statements: { epochs: 0, statements: 0, badSignature: 0, equivocations: [] as string[] },
  netting: { proven: 0, slotsMatch: 0, commitmentMatchesOperatorPost: 0, fullyCosigned: 0, problems: [] as string[] },
  mempool: { minutes: 0, batchesJudged: 0, wrong: 0 },
  actions: [] as Action[],
  failures: [] as string[],
  fraudFound: false,
  ms: 0,
};
const fail = (why: string) => {
  report.failures.push(why);
  log(`FAIL ${why}`);
};

// ---- 1. Batches ----
const { entries: inbox, source } = await readInboxOrArchive(ROLLUP);
report.inbox = { entries: inbox.length, source };
const qe: QledgerEntry[] = inbox.map((e) => ({ height: Number(e.height), poster: e.poster, payload: e.payload }) as unknown as QledgerEntry);
log(`${ROLLUP}: ${inbox.length} inbox entries (${source.slice(0, 60)})`);

type RawBatch = { batch_index: string; status: string; inbox_start: string; inbox_end: string; data_hash: string; prev_state_root: string; state_root: string; withdrawals_root: string };
const rawBatch = (i: number) => getJson<{ batch: RawBatch }>(`/qorechain/rdk/v1/batch/${ROLLUP}/${i}`).then((j) => j?.batch);

async function challenge(index: string, proof: Uint8Array, why: string) {
  if (!wt) {
    report.actions.push({ what: `would challenge batch ${index} (read-only run)` });
    return;
  }
  try {
    const res = await wt.rollup.challengeBatch({ rollupId: ROLLUP, batchIndex: index, proof }, FEE);
    const t = await getJson<{ tx_response?: { code: number; events?: { type: string; attributes: { key: string; value: string }[] }[] } }>(`/cosmos/tx/v1beta1/txs/${res.transactionHash}`);
    const up = t?.tx_response?.events?.find((e) => e.type === "rdk_fraud_upheld");
    const by = up?.attributes.find((a) => a.key === "challenger")?.value;
    const result = res.code !== 0 ? `refused (code ${res.code})` : up ? (by === wt.address ? `UPHELD for this watchtower, reward ${up.attributes.find((a) => a.key === "challenger_reward")?.value}` : `upheld for ${by}`) : "included, no fraud_upheld event";
    report.actions.push({ what: `challenge batch ${index} (${why})`, tx: res.transactionHash, code: res.code, height: Number(res.height), result });
    log(`challenge batch ${index}: ${res.transactionHash} code ${res.code} height ${res.height}: ${result}`);
  } catch (e) {
    const msg = (e as Error).message.slice(0, 200);
    report.actions.push({ what: `challenge batch ${index} (${why})`, result: `not accepted: ${msg}` });
    log(`challenge batch ${index} not accepted (another challenger may have won the race): ${msg}`);
  }
}

const batches = await allBatches(ROLLUP);
report.batches.total = batches.length;
report.batches.finalized = batches.filter((b) => b.status === "finalized").length;
type RawAnchor = { layer_height: string; state_root: string; validator_set_hash: string | null; transaction_count: string; compressed_state_proof: string | null; pqc_aggregate_signature: string; pqc_verified?: boolean };
const anchors = (await getJson<{ anchors: RawAnchor[] }>(`/qorechain/multilayer/v1/anchors/${ROLLUP}`))?.anchors ?? [];
const anchorAt = new Map(anchors.map((a) => [Number(a.layer_height), a]));
const b64hex = (s: string | null) => (s ? Buffer.from(s, "base64").toString("hex") : "");
{
  // Incremental re-execution: the ledger after one batch is the parent of the next.
  const sorted = [...batches].sort((a, b) => a.inboxStart - b.inboxStart);
  const ledger = new QledgerLedger();
  let acc: Uint8Array | string = EMPTY_INBOX_ACC;
  let done = 0;
  const advance = (to: number) => {
    if (to <= done) return;
    const more = qe.slice(done, to);
    executeQledger(env, ledger, more);
    acc = qledgerAccumulate({ ...env, from: done, accFrom: acc, entries: more });
    done = to;
  };
  for (const b of sorted) {
    advance(b.inboxStart);
    if (b.status === "submitted") {
      report.batches.inWindow++;
      const raw = await rawBatch(b.batchIndex);
      if (!raw) continue;
      const { proof, honest } = buildQledgerFraudProof(env, ledger.clone(), acc, qe.slice(b.inboxStart, b.inboxEnd));
      const claim = { inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, dataHash: raw.data_hash, prevStateRoot: raw.prev_state_root, stateRoot: raw.state_root, withdrawalsRoot: raw.withdrawals_root };
      let fraud = false;
      try {
        fraud = checkQledgerFraud(env, claim, proof);
      } catch (e) {
        fail(`batch ${b.batchIndex}: cannot decide (${(e as Error).message.slice(0, 80)})`);
      }
      if (fraud) {
        report.fraudFound = true;
        report.batches.wrong.push({ index: b.batchIndex, status: b.status, published: raw.state_root, reexecuted: bytesToHex(honest.stateRoot) });
        log(`batch ${b.batchIndex} is WRONG: published ${raw.state_root.slice(0, 12)}…, re-execution gives ${bytesToHex(honest.stateRoot).slice(0, 12)}…`);
        await challenge(String(b.batchIndex), proof, "found by the scheduled round");
        // The chain rolls the inbox back: later batches' parent is no longer this one, stop judging past it.
        break;
      }
    }
    advance(b.inboxEnd);
    const rootHex = bytesToHex(ledger.root());
    const anchor = anchorAt.get(b.batchIndex);
    if (b.onChain) {
      if (rootHex === b.stateRoot.replace(/^0x/, "")) report.batches.reproduced++;
      else if (b.status !== "submitted") {
        report.fraudFound = true;
        report.batches.wrong.push({ index: b.batchIndex, status: b.status, published: b.stateRoot, reexecuted: rootHex });
        fail(`batch ${b.batchIndex} (${b.status}) does not reproduce: ${b.stateRoot.slice(0, 12)}… vs ${rootHex.slice(0, 12)}…`);
      }
    } else if (anchor && b64hex(anchor.state_root) === rootHex) report.batches.prunedCheckedAgainstAnchor++;
    else fail(`batch ${b.batchIndex} (record pruned): re-executed root ${rootHex.slice(0, 12)}… has no matching anchor`);
  }
}
log(`batches: ${report.batches.reproduced} reproduced, ${report.batches.prunedCheckedAgainstAnchor} pruned and matched to their anchor, ${report.batches.inWindow} in their challenge window, ${report.batches.wrong.length} wrong`);

// ---- 2. Anchors ----
report.anchors.total = anchors.length;
for (const a of anchors) {
  const b = batches.find((x) => x.batchIndex === Number(a.layer_height));
  if (!b) continue;
  if (b64hex(a.state_root) === b.stateRoot.replace(/^0x/, "")) report.anchors.matchingBatchRoot++;
  else {
    report.anchors.mismatched.push(b.batchIndex);
    fail(`anchor ${a.layer_height}: state root ${b64hex(a.state_root).slice(0, 12)}… is not batch ${b.batchIndex}'s ${b.stateRoot.slice(0, 12)}…`);
  }
}
if (dep.anchorVerifier?.address) {
  const latest = [...anchors].sort((x, y) => Number(y.layer_height) - Number(x.layer_height)).slice(0, Number(process.env.ANCHOR_SIGNATURES ?? 3));
  for (const x of latest) {
    const ok = (await evm.readContract({
      address: dep.anchorVerifier.address as Hex, abi: anchorVerifierAbi, functionName: "verifyAnchor",
      args: [BigInt(x.layer_height), `0x${b64hex(x.state_root)}`, `0x${b64hex(x.validator_set_hash)}`, BigInt(x.transaction_count), `0x${b64hex(x.compressed_state_proof)}`, `0x${b64hex(x.pqc_aggregate_signature)}`],
    }).catch(() => false)) as boolean;
    (ok ? report.anchors.signaturesVerifiedOnChain : report.anchors.signaturesRefused).push(Number(x.layer_height));
    if (!ok) fail(`anchor ${x.layer_height}: AnchorVerifier.verifyAnchor refused its ML-DSA-87 signature`);
  }
}
log(`anchors: ${report.anchors.matchingBatchRoot}/${anchors.length} carry their batch's root; signatures verified on chain: ${report.anchors.signaturesVerifiedOnChain.join(", ")}`);

// ---- 3. Statements (as an outsider: no epoch key) ----
const watchtowers = [...(dep.watchtowers ?? []), dep.watchtower3?.address, dep.watchtower4?.address, me].filter(Boolean) as string[];
const courts = Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k)).map((k) => dep[k]?.address).filter(Boolean);
const r = await replay({ chainId: CHAIN_ID, rollupId: ROLLUP, operator: dep.operator, watchtower: dep.watchtower, watchtowers, court: dep.clearingCourt, courts, pqcKey }, inbox);
report.statements.epochs = r.epochs.size;
async function alert(v: EpochView, code: number, evidenceHash: Uint8Array, what: string) {
  if (v.alerts.some((a) => a.valid && a.by === me && a.alert.code === code)) return;
  if (!wt) return void report.actions.push({ what: `would post ${what} (read-only run)` });
  const message = encodeAlert({ chainId: CHAIN_ID, rollupId: ROLLUP, epoch: v.epoch, code, evidenceHash });
  const res = await wt.rollup.postRollupData({ rollupId: ROLLUP, data: post(KIND.alert, signedBody(message, sign(wt.pqcKeypair.secretKey, message))) });
  report.actions.push({ what, tx: res.transactionHash, code: res.code, height: Number(res.height) });
  log(`posted ${what} ${res.transactionHash} (code ${res.code})`);
}
for (const v of [...r.epochs.values()].sort((a, b) => Number(a.epoch - b.epoch))) {
  report.statements.statements += v.statements.length;
  report.statements.badSignature += v.statements.filter((s) => !s.validSig).length;
  if (v.equivocation) {
    const [a, b] = v.equivocation;
    report.statements.equivocations.push(`epoch ${v.epoch}: ${bytesToHex(a.hash).slice(0, 12)}… and ${bytesToHex(b.hash).slice(0, 12)}…`);
    await alert(v, ALERT.equivocation, sha256(concat(a.hash, b.hash)), `ALERT equivocation epoch ${v.epoch}`);
  }
}
log(`statements: ${report.statements.statements} in ${r.epochs.size} epochs, ${report.statements.badSignature} with a bad signature, ${report.statements.equivocations.length} equivocation(s)`);

// ---- 4. Netting proofs ----
const verifiers = [
  { version: 4, address: dep.nettingVerifierV4?.address, abi: nettingVerifierV4Abi as readonly unknown[] },
  { version: 3, address: dep.nettingVerifierV3?.address, abi: nettingVerifierV3Abi as readonly unknown[] },
  { version: 2, address: dep.nettingVerifierV2?.address, abi: nettingVerifierV2Abi as readonly unknown[] },
  { version: 1, address: dep.nettingVerifier?.address, abi: nettingVerifierAbi as readonly unknown[] },
].filter((x) => x.address) as { version: number; address: Hex; abi: readonly unknown[] }[];
for (const v of r.epochs.values()) {
  if (!v.opening) continue;
  for (const s of v.statements.filter((x) => x.validSig)) {
    const id = `0x${bytesToHex(s.hash)}` as Hex;
    for (const nv of verifiers) {
      const p = (await evm.readContract({ address: nv.address, abi: nv.abi as never, functionName: "proven" as never, args: [id] as never }).catch(() => undefined)) as readonly [boolean, bigint] | undefined;
      if (!p?.[0]) continue;
      report.netting.proven++;
      const where = `epoch ${v.epoch} (v${nv.version}, ${id.slice(0, 12)}…)`;
      if (nv.version >= 2) {
        const proven = ((await evm.readContract({ address: nv.address, abi: nv.abi as never, functionName: "provenDetail" as never, args: [id] as never })) as unknown as readonly [readonly string[]])[0].map((a) => a.toLowerCase());
        const slots = memberSlots(v.opening, proven.length);
        const expected = Array.from({ length: proven.length }, (_, i) => evmMember(slots[i] ?? "").toLowerCase());
        if (JSON.stringify(proven) === JSON.stringify(expected)) report.netting.slotsMatch++;
        else report.netting.problems.push(`${where}: proof's member slots are not the opening's trading members`);
      }
      const posted = v.netproofs.filter((n) => n.statementHash === bytesToHex(s.hash));
      if (posted.some((n) => n.commitment === p[1])) report.netting.commitmentMatchesOperatorPost++;
      else if (posted.length) report.netting.problems.push(`${where}: proven commitment is not the one the operator posted`);
      const parties = memberSlots(v.opening, 64);
      if (parties.every((m) => { const c = v.cosigns.get(m); return c?.valid && c.statementHash === bytesToHex(s.hash); })) report.netting.fullyCosigned++;
      break;
    }
  }
}
for (const p of report.netting.problems) fail(`netting: ${p}`);
log(`netting proofs: ${report.netting.proven} proven statements; member slots match ${report.netting.slotsMatch}, commitment = operator's post ${report.netting.commitmentMatchesOperatorPost}, co-signed by every trading member ${report.netting.fullyCosigned}`);

// ---- Optional: the mempool path, for drills (judge a MsgSubmitBatch before its block commits) ----
const minutes = Number(process.argv[process.argv.indexOf("--watch-minutes") + 1] ?? 0);
if (process.argv.includes("--watch-minutes") && minutes > 0) {
  report.mempool.minutes = minutes;
  const registry = createRdkRegistry();
  const seen = new Set<string>();
  const until = Date.now() + minutes * 60_000;
  let cache = [...qe];
  log(`watching the mempool for setoff-1 batches for ${minutes} min`);
  while (Date.now() < until) {
    try {
      const j = (await (await fetch(`${client.network.endpoints.rpc}/unconfirmed_txs?limit=100`)).json()) as { result?: { txs?: string[] | null } };
      for (const b64 of j.result?.txs ?? []) {
        if (seen.has(b64)) continue;
        seen.add(b64);
        const tSeen = Date.now();
        const body = TxBody.decode(TxRaw.decode(Buffer.from(b64, "base64")).bodyBytes);
        for (const any of body.messages) {
          if (any.typeUrl !== "/qorechain.rdk.v1.MsgSubmitBatch") continue;
          const m = registry.decode(any) as { rollupId: string; batchIndex: bigint; stateRoot: Uint8Array; prevStateRoot: Uint8Array; dataHash: Uint8Array; withdrawalsRoot: Uint8Array; inboxEnd: bigint };
          if (m.rollupId !== ROLLUP) continue;
          report.mempool.batchesJudged++;
          const start = Number((await rdk.rest.getInbox(ROLLUP)).consumedSequence);
          const end = Number(m.inboxEnd);
          if (cache.length < end) cache = (await readInboxOrArchive(ROLLUP)).entries.map((e) => ({ height: Number(e.height), poster: e.poster, payload: e.payload }) as unknown as QledgerEntry);
          const parent = new QledgerLedger();
          executeQledger(env, parent, cache.slice(0, start));
          const accFrom = qledgerAccumulate({ ...env, from: 0, accFrom: EMPTY_INBOX_ACC, entries: cache.slice(0, start) });
          const { proof, honest } = buildQledgerFraudProof(env, parent, accFrom, cache.slice(start, end));
          const claim = { inboxStart: start, inboxEnd: end, dataHash: m.dataHash, prevStateRoot: m.prevStateRoot, stateRoot: m.stateRoot, withdrawalsRoot: m.withdrawalsRoot };
          let fraud = false;
          try {
            fraud = checkQledgerFraud(env, claim, proof);
          } catch (e) {
            log(`mempool batch ${m.batchIndex}: undecidable (${(e as Error).message.slice(0, 80)})`);
            continue;
          }
          if (!fraud) {
            log(`mempool batch ${m.batchIndex}: honest (${Date.now() - tSeen} ms)`);
            continue;
          }
          report.fraudFound = true;
          report.mempool.wrong++;
          log(`MEMPOOL batch ${m.batchIndex} WRONG (${bytesToHex(m.stateRoot).slice(0, 12)}… vs ${bytesToHex(honest.stateRoot).slice(0, 12)}…), challenging ${Date.now() - tSeen} ms after seeing it`);
          await challenge(String(m.batchIndex), proof, `seen in the mempool, judged in ${Date.now() - tSeen} ms`);
        }
      }
    } catch (e) {
      log(`mempool read failed: ${(e as Error).message.slice(0, 80)}`);
    }
    await sleep(700);
  }
}

if (me) report.balanceQor = await balanceQor(me);
report.ms = Date.now() - t0;
writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
log(`report written to ${OUT}: ${report.failures.length} failure(s), fraud found: ${report.fraudFound}, ${report.actions.length} action(s)`);
process.exit(report.failures.length ? 1 : 0);

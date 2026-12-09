// The off-machine watchtower: run by GitHub Actions on GitHub's machines (.github/workflows/watchtower.yml), with its
// own seed (secret WATCHTOWER_CI_MNEMONIC; the team that generated it keeps a local copy, so its key is not independent
// of us), no operator key and no epoch key (court v10 gives it a watchtower seat). It re-checks from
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
//   5. bonded verdicts: if this watchtower has a bond in WatchtowerBond, it signs its verdict (honest / wrong, from step
//      1) on the newest setoff-1 batches it has not attested yet and posts each in the inbox (kind 13); our relayer, or
//      anyone, puts them on chain (WatchtowerBond.attest checks the signature with pqcVerify), so this job needs no EVM key.
//
//   tsx src/watchtower-ci.ts                       one round, report to $WATCHTOWER_REPORT (default /tmp/watchtower-ci.json)
//   tsx src/watchtower-ci.ts --watch-minutes 20    then also judge setoff-1 batches from the mempool for 20 minutes
//
// Without SETOFF_MNEMONIC_WATCHTOWER_CI (or ~/.config/setoff/watchtower-ci.mnemonic) it runs read-only: same checks,
// nothing sent. It never derives anything from the shared testnet seed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  QledgerLedger, buildQledgerFraudProof, checkQledgerFraud, createRdkRegistry, executeQledger, fetchQledgerEntries, qledgerAccumulate,
  EMPTY_INBOX_ACC, challengeBatchMsg, type QledgerEntry,
} from "@qorechain/rdk";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { createSubscriptionClient } from "@qorechain/sdk";
import { createPublicClient, http, type Hex } from "viem";
import {
  ALERT, KIND, VERDICT, addr, attestMessage, bytesToHex, concat, decodeAttestMessage, encodeAlert, hexToBytes, parsePost, post, replay, sha256, sign,
  signedBody, splitSigned, type EpochView, type Verdict,
} from "@setoff/core";
import { watchtowerBondAbi } from "./abi/WatchtowerBond.ts";
import { evmMember, memberSlots } from "@setoff/core/stark";
import { CHAIN_ID, challengeFee, client, connectRole, getJson, balanceQor, rdk, type RoleAccount } from "./chain.ts";
import { mnemonicFile, roleKeys } from "./keys.ts";
import { allBatches } from "./batches.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";
import { anchorVerifierAbi } from "./abi/AnchorVerifier.ts";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { nettingVerifierV2Abi } from "./abi/NettingVerifierV2.ts";
import { nettingVerifierV3Abi } from "./abi/NettingVerifierV3.ts";
import { nettingVerifierV4Abi } from "./abi/NettingVerifierV4.ts";
import { nettingVerifierV5Abi } from "./abi/NettingVerifierV5.ts";
import { nettingVerifierV6Abi } from "./abi/NettingVerifierV6.ts";
import { nettingVerifierV7Abi } from "./abi/NettingVerifierV7.ts";
import { log, sleep } from "./util.ts";
import { Challenger, HIGH_GAS_PRICE, blockFeed, challengeGas, feeOf, priceBelow, txHash, warmBroadcast, type CommittedBlock, type Signed } from "./race.ts";

const ROLE = "watchtower-ci" as const;
const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const ROLLUP: string = dep.rollupId;
const env = { chainId: CHAIN_ID, rollupId: ROLLUP };
const evm = createPublicClient({ transport: http(client.network.endpoints.evmRpc ?? "https://evm-testnet.qore.host") });
const OUT = process.env.WATCHTOWER_REPORT ?? "/tmp/watchtower-ci.json";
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
  bond: undefined as undefined | { contract: string; bondedQor: number; slashed: boolean; posted: { batch: number; verdict: string; tx: string }[] },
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
    const res = await wt.rollup.challengeBatch({ rollupId: ROLLUP, batchIndex: index, proof }, challengeFee(proof));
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
const judged: { index: number; root: string; verdict: Verdict }[] = [];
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
        judged.push({ index: b.batchIndex, root: raw.state_root.replace(/^0x/, ""), verdict: VERDICT.wrong });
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
      if (rootHex === b.stateRoot.replace(/^0x/, "")) {
        report.batches.reproduced++;
        judged.push({ index: b.batchIndex, root: rootHex, verdict: VERDICT.honest });
      } else if (b.status !== "submitted") {
        judged.push({ index: b.batchIndex, root: b.stateRoot.replace(/^0x/, ""), verdict: VERDICT.wrong });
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
  { version: 7, address: dep.nettingVerifierV7?.address, abi: nettingVerifierV7Abi as readonly unknown[] },
  { version: 6, address: dep.nettingVerifierV6?.address, abi: nettingVerifierV6Abi as readonly unknown[] },
  { version: 5, address: dep.nettingVerifierV5?.address, abi: nettingVerifierV5Abi as readonly unknown[] },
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

// ---- 5. Bonded verdicts (WatchtowerBond) ----
if (dep.watchtowerBond?.address && me) {
  const BOND = dep.watchtowerBond.address as Hex;
  const me20 = `0x${bytesToHex(addr(me))}` as Hex;
  try {
    const w = (await evm.readContract({ address: BOND, abi: watchtowerBondAbi, functionName: "watcherOf", args: [me20] })) as { bonded: bigint; slashed: boolean };
    report.bond = { contract: BOND, bondedQor: Number(w.bonded) / 1e18, slashed: w.slashed, posted: [] };
    if (w.bonded > 0n && !w.slashed) {
      const postedBefore = new Set(inbox.flatMap((e) => {
        if (e.poster !== me) return [];
        const p = parsePost(e.payload);
        if (!p || p.kind !== KIND.attest) return [];
        try {
          return [String(decodeAttestMessage(splitSigned(p.body).message).batchIndex)];
        } catch {
          return [];
        }
      }));
      for (const j of [...judged].sort((x, y) => y.index - x.index).slice(0, Number(process.env.ATTEST_BATCHES ?? 2))) {
        if (postedBefore.has(String(j.index))) continue;
        await sleep(600);
        const onchain = (await evm.readContract({ address: BOND, abi: watchtowerBondAbi, functionName: "attestationOf", args: [me20, ROLLUP, BigInt(j.index)] })) as { at: bigint };
        if (onchain.at !== 0n) continue;
        const verdict = j.verdict === VERDICT.honest ? "honest" : "wrong";
        if (!wt) {
          report.actions.push({ what: `would post a bonded attestation of batch ${j.index} ${verdict} (read-only run)` });
          continue;
        }
        const message = attestMessage({ chainId: CHAIN_ID, rollupId: ROLLUP, batchIndex: BigInt(j.index), stateRoot: hexToBytes(j.root), verdict: j.verdict });
        const res = await wt.rollup.postRollupData({ rollupId: ROLLUP, data: post(KIND.attest, signedBody(message, sign(wt.pqcKeypair.secretKey, message))) });
        report.actions.push({ what: `bonded attestation batch ${j.index} ${verdict} (kind 13)`, tx: res.transactionHash, code: res.code, height: Number(res.height) });
        report.bond.posted.push({ batch: j.index, verdict, tx: res.transactionHash });
        log(`bonded attestation of batch ${j.index} ${verdict} posted: ${res.transactionHash} (code ${res.code})`);
      }
    }
  } catch (e) {
    fail(`bonded attestations: ${(e as Error).message.slice(0, 160)}`);
  }
}

/** Waits for a challenge of ours to be in a block (REST) and records what it did. */
async function outcome(hash: string, what: string) {
  for (let i = 0; i < 20; i++) {
    await sleep(2000);
    const t = await getJson<{ tx_response?: { code: number; height: string; raw_log?: string; events?: { type: string; attributes: { key: string; value: string }[] }[] } }>(`/cosmos/tx/v1beta1/txs/${hash}`);
    const r = t?.tx_response;
    if (!r) continue;
    const up = r.events?.find((e) => e.type === "rdk_fraud_upheld");
    const by = up?.attributes.find((a) => a.key === "challenger")?.value;
    const result = r.code !== 0 ? `refused (code ${r.code}): ${(r.raw_log ?? "").slice(0, 120)}` : up ? (by === wt!.address ? `UPHELD for this watchtower, reward ${up.attributes.find((a) => a.key === "challenger_reward")?.value}` : `upheld for ${by}`) : "included, no fraud_upheld event";
    report.actions.push({ what, tx: hash, code: r.code, height: Number(r.height), result });
    return log(`${what}: ${hash} height ${r.height}: ${result}`);
  }
  report.actions.push({ what, tx: hash, result: "not found in a block within 40 s" });
}

/**
 * The race path (ops/src/race.ts), for a wrong batch still in the mempool, with this watchtower's one key: a challenge
 * priced just below the batch goes at once (the block orders by gas price, so it lands after the batch in the same
 * block), and the next one in sequence, priced above the other watchers, is signed now and sent the instant the
 * batch's block commits, in case the first missed that block.
 */
let racer: Challenger | undefined;
const held = new Map<string, { index: string; proof: Uint8Array; same?: string; next: Signed; tSeen: number }>();
async function race(index: string, proof: Uint8Array, batchBytes: Uint8Array, tSeen: number) {
  racer ??= await Challenger.open(ROLE);
  const { fee, gas } = await feeOf(batchBytes);
  const below = gas ? priceBelow(fee, gas, challengeGas(proof.length)) : undefined;
  let same: string | undefined;
  if (below !== undefined) {
    const t = await racer.signChallenge(ROLLUP, index, proof, below);
    const r = await racer.send(t);
    log(`batch ${index}: same-block challenge ${t.hash} at ${below.toFixed(7)} uqor/gas (batch ${(fee / gas).toFixed(7)}), CheckTx ${r.code}, ${Date.now() - tSeen} ms after seeing the batch`);
    if (r.code === 0) {
      same = t.hash;
      void outcome(t.hash, `challenge batch ${index} (mempool, same block)`);
    }
  }
  const next = await racer.signChallenge(ROLLUP, index, proof, HIGH_GAS_PRICE);
  held.set(txHash(batchBytes), { index, proof, same, next, tSeen });
}
function onBlock(blk: CommittedBlock) {
  for (const t of blk.txs) {
    const h = held.get(t.hash);
    if (!h) continue;
    held.delete(t.hash);
    if (t.code !== 0) return log(`batch ${h.index}: the forged batch itself failed (code ${t.code})`);
    if (h.same && blk.txs.find((x) => x.hash === h.same)?.code === 0) return log(`batch ${h.index}: our same-block challenge executed in block ${blk.height}`);
    void (async () => {
      const t0 = Date.now();
      const { tx, res } = await racer!.sendFresh(h.next, () => [challengeBatchMsg({ challenger: racer!.address, rollupId: ROLLUP, batchIndex: h.index, proof: h.proof })]);
      log(`batch ${h.index}: committed at ${blk.height}; next-block challenge ${tx.hash} sent ${t0 - blk.seenAt} ms after NewBlock, CheckTx ${res.code}`);
      if (res.code === 0) await outcome(tx.hash, `challenge batch ${h.index} (mempool, next block)`);
    })().catch((e) => log(`batch ${h.index}: ${(e as Error).message.slice(0, 120)}`));
  }
}

// ---- Optional: the mempool path, for drills (judge a MsgSubmitBatch before its block commits) ----
const minutes = Number(process.argv[process.argv.indexOf("--watch-minutes") + 1] ?? 0);
if (process.argv.includes("--watch-minutes") && minutes > 0) {
  report.mempool.minutes = minutes;
  const registry = createRdkRegistry();
  const seen = new Set<string>();
  const judged = new Set<string>();
  const until = Date.now() + minutes * 60_000;
  // The inbox kept current every other loop (only new entries, checked against the chain's accumulator), so a batch
  // seen in the mempool is judged at once.
  let cache = [...qe];
  let cacheAcc: Uint8Array | string = qledgerAccumulate({ ...env, from: 0, accFrom: EMPTY_INBOX_ACC, entries: cache });
  let consumed = Number((await rdk.rest.getInbox(ROLLUP)).consumedSequence);
  // Serialized: the websocket and the judges both extend the cache, and two reads from the same position must not
  // both append.
  let queue: Promise<void> = Promise.resolve();
  const extend = (head: number): Promise<void> => {
    const run = queue.then(async () => {
      if (head <= cache.length) return;
      const more = await fetchQledgerEntries(rdk.rest, { ...env, from: cache.length, to: head, accFrom: cacheAcc });
      cacheAcc = qledgerAccumulate({ ...env, from: cache.length, accFrom: cacheAcc, entries: more });
      cache = cache.concat(more);
    });
    queue = run.catch(() => undefined);
    return run;
  };
  type Claim = { batchIndex: string; inboxEnd: number; stateRoot: Uint8Array | string; prevStateRoot: Uint8Array | string; dataHash: Uint8Array | string; withdrawalsRoot: Uint8Array | string };
  const judge = async (c: Claim, how: string, tSeen: number, startAt?: number, batchBytes?: Uint8Array) => {
    const published = typeof c.stateRoot === "string" ? c.stateRoot : bytesToHex(c.stateRoot);
    const key = `${c.batchIndex}/${published}`;
    if (judged.has(key)) return;
    judged.add(key);
    report.mempool.batchesJudged++;
    await extend(c.inboxEnd);
    for (let attempt = 0; attempt < 2; attempt++) {
      const start = startAt ?? consumed;
      const parent = new QledgerLedger();
      executeQledger(env, parent, cache.slice(0, start));
      const accFrom = qledgerAccumulate({ ...env, from: 0, accFrom: EMPTY_INBOX_ACC, entries: cache.slice(0, start) });
      const { proof, honest } = buildQledgerFraudProof(env, parent, accFrom, cache.slice(start, c.inboxEnd));
      const claim = { inboxStart: start, inboxEnd: c.inboxEnd, dataHash: c.dataHash, prevStateRoot: c.prevStateRoot, stateRoot: c.stateRoot, withdrawalsRoot: c.withdrawalsRoot };
      let fraud: boolean;
      try {
        fraud = checkQledgerFraud(env, claim, proof);
      } catch (e) {
        // Most likely a stale start (a batch landed meanwhile): re-read where the chain's inbox was consumed, once.
        if (attempt === 0 && startAt === undefined) {
          consumed = Number((await rdk.rest.getInbox(ROLLUP)).consumedSequence);
          continue;
        }
        return log(`${how} batch ${c.batchIndex}: undecidable (${(e as Error).message.slice(0, 80)})`);
      }
      if (!fraud) return log(`${how} batch ${c.batchIndex}: honest (${Date.now() - tSeen} ms)`);
      report.fraudFound = true;
      report.mempool.wrong++;
      report.batches.wrong.push({ index: Number(c.batchIndex), status: how, published, reexecuted: bytesToHex(honest.stateRoot) });
      log(`${how.toUpperCase()} batch ${c.batchIndex} WRONG (${published.slice(0, 12)}… vs ${bytesToHex(honest.stateRoot).slice(0, 12)}…), challenging ${Date.now() - tSeen} ms after seeing it`);
      if (batchBytes && wt) return race(c.batchIndex, proof, batchBytes, tSeen);
      return challenge(c.batchIndex, proof, `${how}, judged ${Date.now() - tSeen} ms after it was seen`);
    }
  };
  // Block path over the consensus websocket (no REST polling): a new post extends the inbox cache at once, a new
  // MsgSubmitBatch is read and judged the moment its block commits, in case the mempool poll missed it.
  {
    const sub = await createSubscriptionClient(client.network.endpoints.rpc.replace(/^http/, "ws"));
    const str = (x: unknown) => (x instanceof Uint8Array ? new TextDecoder().decode(x) : String(x));
    const attrsOf = (ev: { result?: unknown }) =>
      (((ev.result as { events?: { type: string; attributes: { key: unknown; value: unknown }[] }[] })?.events) ?? [])
        .map((e) => ({ type: e.type, a: Object.fromEntries(e.attributes.map((x) => [str(x.key), str(x.value)])) as Record<string, string> }));
    sub.subscribeTx(`tm.event='Tx' AND rdk_data_posted.rollup_id='${ROLLUP}'`).subscribe({
      next: (ev) => {
        for (const { type, a } of attrsOf(ev)) if (type === "rdk_data_posted" && a.rollup_id === ROLLUP && a.sequence) void extend(Number(a.sequence)).catch(() => undefined);
      },
      error: (err) => log(`websocket (posts): ${String(err).slice(0, 80)}`),
    });
    for (const q of [`rdk_inbox_consumed.rollup_id='${ROLLUP}'`, `rdk_inbox_rolled_back.rollup_id='${ROLLUP}'`]) {
      sub.subscribeTx(`tm.event='Tx' AND ${q}`).subscribe({
        next: (ev) => {
          for (const { type, a } of attrsOf(ev)) {
            if (a.rollup_id !== ROLLUP) continue;
            if (type === "rdk_inbox_consumed" && a.inbox_end) consumed = Number(a.inbox_end);
            if (type === "rdk_inbox_rolled_back" && a.consumed_sequence) consumed = Number(a.consumed_sequence);
          }
        },
        error: (err) => log(`websocket (inbox): ${String(err).slice(0, 80)}`),
      });
    }
    sub.subscribeTx("tm.event='Tx' AND message.action='/qorechain.rdk.v1.MsgSubmitBatch'").subscribe({
      next: (ev) => {
        const t = Date.now();
        const hit = attrsOf(ev).find((x) => x.a.rollup_id === ROLLUP && x.a.batch_index !== undefined);
        if (!hit) return;
        void (async () => {
          const raw = await rawBatch(Number(hit.a.batch_index));
          if (!raw || raw.status !== "submitted") return log(`block: batch ${hit.a.batch_index} already ${raw?.status ?? "gone"} when read`);
          // A batch on chain starts at its own inbox_start (the consumed position already includes it).
          await judge({ batchIndex: raw.batch_index, inboxEnd: Number(raw.inbox_end), stateRoot: raw.state_root, prevStateRoot: raw.prev_state_root, dataHash: raw.data_hash, withdrawalsRoot: raw.withdrawals_root }, "block", t, Number(raw.inbox_start));
        })().catch((e) => log(`block judge failed: ${(e as Error).message.slice(0, 120)}`));
      },
      error: (err) => log(`websocket (batches): ${String(err).slice(0, 80)}`),
    });
  }
  if (wt) racer = await Challenger.open(ROLE);
  warmBroadcast();
  const feed = blockFeed(onBlock);
  log(`watching the mempool and new blocks for setoff-1 batches for ${minutes} min`);
  for (let i = 0; Date.now() < until; i++) {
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
          log(`mempool: MsgSubmitBatch for ${ROLLUP} batch ${m.batchIndex}`);
          await judge({ ...m, batchIndex: String(m.batchIndex), inboxEnd: Number(m.inboxEnd) }, "mempool", tSeen, undefined, Buffer.from(b64, "base64")).catch((e) => log(`mempool judge failed: ${(e as Error).message.slice(0, 120)}`));
        }
      }
      // Every 20th loop, a safety read of the inbox (the websocket keeps the cache current between them).
      if (i % 20 === 19) {
        const ib = await rdk.rest.getInbox(ROLLUP);
        consumed = Number(ib.consumedSequence);
        await extend(Number(ib.headSequence));
      }
    } catch (e) {
      log(`watch loop: ${(e as Error).message.slice(0, 80)}`);
    }
    await sleep(50); // the request spacing (SETOFF_MAX_RPS) sets the pace
  }
}

await sleep(held.size || report.actions.some((a) => !a.height) ? 30_000 : 0); // let a race in flight settle
if (me) report.balanceQor = await balanceQor(me);
report.ms = Date.now() - t0;
writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
log(`report written to ${OUT}: ${report.failures.length} failure(s), fraud found: ${report.fraudFound}, ${report.actions.length} action(s)`);
process.exit(report.failures.length ? 1 : 0);

// The Setoff watchtower. It is a member of every epoch (it receives the epoch keys) but holds no position.
//
// Each round it:
// 1. re-executes every batch still in its challenge window from chain data and, if a batch's state root or
//    withdrawals root is wrong, sends MsgChallengeBatch with the qledger-v1 fraud proof (the money layer);
// 2. replays the sealed obligations of every epoch with its epoch key and checks the operator's statement against
//    them; a mismatch or two different statements for one epoch is posted as a signed ALERT (the private layer,
//    which no outside watcher can check);
// 3. for every payment of every statement, looks for the debtor's qledger transfer in a finalized batch and posts a
//    signed PAID attestation, which the ClearingCourt accepts to cancel a claim on the debtor's margin;
// 4. if this watchtower has a bond in WatchtowerBond, signs its verdict (honest / wrong, from its own re-execution) on
//    the newest setoff-1 batches it has not attested yet, and the relayer posts them on chain; watchtower-3 also relays
//    the attestations other watchers posted in the inbox (kind 13, e.g. watchtower-ci) and slashes an equivocating one
//    (src/attest.ts). Relayer sends only under cycle.lock (a daemon cycle, or the lock taken here).
//
//   tsx src/watchtower.ts            one round
//   tsx src/watchtower.ts --loop     every 20 s
import {
  EMPTY_INBOX_ACC, QledgerLedger, buildQledgerFraudProof, checkQledgerFraud, decodeQledgerTx, executeQledger,
  fetchQledgerEntries, qledgerAccountId, qledgerAccumulate,
} from "@qorechain/rdk";
import {
  ALERT, KIND, bytesToHex, encodeAlert, encodePaid, equalBytes, post, sha256, sign, signedBody, concat,
  type EpochView, type Replay,
} from "@setoff/core";
import { CHAIN_ID, connectRole, rdk, getJson, type RoleAccount } from "./chain.ts";
import { replayAs, ROLLUP_ID } from "./epoch.ts";
import { log, sleep } from "./util.ts";
import { assignPayments, executedTransfers } from "./payments.ts";
import type { Role } from "./keys.ts";
import { readFileSync } from "node:fs";

const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));

/** Which watchtower this process is (`WATCHTOWER_ROLE=watchtower-2` for the second one). */
const ROLE = (process.env.WATCHTOWER_ROLE ?? "watchtower") as Role;

interface RawBatch {
  batch_index: string;
  status: string;
  inbox_start: string;
  inbox_end: string;
  data_hash: string;
  prev_state_root: string;
  state_root: string;
  withdrawals_root: string;
}

async function batches(): Promise<RawBatch[]> {
  const out: RawBatch[] = [];
  let start = 0;
  for (;;) {
    const page = await getJson<{ batches: RawBatch[]; next_index: string }>(`/qorechain/rdk/v1/batches/${ROLLUP_ID}?start_index=${start}`);
    if (!page?.batches.length) break;
    out.push(...page.batches);
    const next = Number(page.next_index);
    if (!next || next <= start) break;
    start = next;
  }
  return out;
}

/**
 * 1. Ledger: re-execute every batch still in its window from the parent state the chain holds and challenge a wrong
 * one. The proof is checked locally exactly as the chain decides it before anything is sent, so the watchtower never
 * forfeits a challenge on an honest batch.
 */
async function checkLedger(wt: RoleAccount, all: RawBatch[]) {
  const pending = all.filter((b) => b.status === "submitted");
  if (!pending.length) return;
  const env = { chainId: CHAIN_ID, rollupId: ROLLUP_ID };
  const maxEnd = Math.max(...pending.map((b) => Number(b.inbox_end)));
  const entries = await fetchQledgerEntries(rdk.rest, { ...env, from: 0, to: maxEnd, accFrom: EMPTY_INBOX_ACC });
  for (const b of pending) {
    const start = Number(b.inbox_start), end = Number(b.inbox_end);
    const parent = new QledgerLedger();
    executeQledger(env, parent, entries.slice(0, start));
    const accFrom = qledgerAccumulate({ ...env, from: 0, accFrom: EMPTY_INBOX_ACC, entries: entries.slice(0, start) });
    const { proof, honest } = buildQledgerFraudProof(env, parent, accFrom, entries.slice(start, end));
    const claim = {
      inboxStart: start, inboxEnd: end, dataHash: b.data_hash, prevStateRoot: b.prev_state_root,
      stateRoot: b.state_root, withdrawalsRoot: b.withdrawals_root,
    };
    let fraud = false;
    try {
      fraud = checkQledgerFraud(env, claim, proof);
    } catch (e) {
      log(`batch ${b.batch_index}: cannot decide (${(e as Error).message}); not challenging`);
      continue;
    }
    if (!fraud) continue;
    log(`batch ${b.batch_index} is WRONG: published ${b.state_root.slice(0, 12)}…, re-execution gives ${bytesToHex(honest.stateRoot).slice(0, 12)}…; challenging`);
    try {
      const res = await wt.rollup.challengeBatch({ rollupId: ROLLUP_ID, batchIndex: b.batch_index, proof });
      log(`challenge sent ${res.transactionHash} (code ${res.code})`);
    } catch (e) {
      log(`challenge not accepted (another watcher may have won the race): ${(e as Error).message.slice(0, 200)}`);
    }
  }
}

function alreadyAlerted(v: EpochView, code: number, by: string) {
  return v.alerts.some((a) => a.valid && a.by === by && a.alert.code === code);
}

/** 2. Private layer: check statements against the sealed obligations. */
async function checkStatements(wt: RoleAccount, r: Replay) {
  for (const v of r.epochs.values()) {
    if (v.equivocation && !alreadyAlerted(v, ALERT.equivocation, wt.address)) {
      const [a, b] = v.equivocation;
      const alert = encodeAlert({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch: v.epoch, code: ALERT.equivocation, evidenceHash: sha256(concat(a.hash, b.hash)) });
      await postSigned(wt, KIND.alert, alert, `ALERT equivocation epoch ${v.epoch}`);
    }
    if (v.matches === false && !alreadyAlerted(v, ALERT.statementMismatch, wt.address)) {
      const alert = encodeAlert({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch: v.epoch, code: ALERT.statementMismatch, evidenceHash: v.statements[0].hash });
      await postSigned(wt, KIND.alert, alert, `ALERT statement mismatch epoch ${v.epoch} (expected ${bytesToHex(v.expected!.hash).slice(0, 12)}…)`);
    }
  }
}

/**
 * 3. Payments: attest each plan payment whose transfer **executed** in a finalized batch (see payments.ts: transfers
 * the ledger skipped prove nothing, and one transfer pays at most one payment across all epochs).
 */
async function attestPayments(wt: RoleAccount, r: Replay, all: RawBatch[]) {
  const final = all.filter((x) => x.status === "finalized");
  if (!final.length) return;
  const batchOf = new Map<bigint, bigint>(); // inbox seq -> finalized batch index
  for (const b of final) for (let s = BigInt(b.inbox_start) + 1n; s <= BigInt(b.inbox_end); s++) batchOf.set(s, BigInt(b.batch_index));
  const env = { chainId: CHAIN_ID, rollupId: ROLLUP_ID };
  const end = Math.max(...final.map((b) => Number(b.inbox_end)));
  const entries = await fetchQledgerEntries(rdk.rest, { ...env, from: 0, to: end, accFrom: EMPTY_INBOX_ACC });
  const transfers = executedTransfers(env, entries).filter((t) => batchOf.has(t.seq));
  for (const a of assignPayments(r.epochs.values(), transfers)) {
    const v = r.epochs.get(a.epoch)!;
    if (v.paid.some((x) => x.valid && x.by === wt.address && x.paid.index === a.index && equalBytes(x.paid.statementHash, a.statement.hash))) continue;
    const batch = batchOf.get(a.transfer.seq)!;
    const paid = encodePaid({ statementHash: a.statement.hash, index: a.index, batchIndex: batch });
    await postSigned(wt, KIND.paid, paid, `PAID epoch ${a.epoch} payment #${a.index} (executed transfer at inbox ${a.transfer.seq}, batch ${batch})`);
  }
}

async function postSigned(wt: RoleAccount, kind: (typeof KIND)[keyof typeof KIND], message: Uint8Array, what: string) {
  const res = await wt.rollup.postRollupData({ rollupId: ROLLUP_ID, data: post(kind, signedBody(message, sign(wt.pqcKeypair.secretKey, message))) });
  log(`watchtower posted ${what} ${res.transactionHash} (code ${res.code})`);
}

/** 4. Bonded verdicts on setoff-1 batches (WatchtowerBond). A failure here never stops the round. */
async function bondedAttestations() {
  if (!dep.watchtowerBond?.address || process.env.ATTEST === "0") return;
  try {
    const { attestRound, relayInbox, withLock } = await import("./attest.ts");
    await withLock(`watchtower-${ROLE}`, async () => {
      const res = await attestRound(ROLE);
      if (res.posted.length) log(`bonded attestations: ${res.posted.map((p) => `batch ${p.batch} ${p.verdict} ${p.tx}`).join(", ")}`);
      if (ROLE === "watchtower-3") {
        const inbox = await relayInbox();
        if (inbox.relayed.length || inbox.slashed.length) log(`inbox attestations: ${inbox.relayed.length} relayed, ${inbox.slashed.length} slashed`);
      }
    });
  } catch (e) {
    log(`bonded attestations skipped: ${(e as Error).message.slice(0, 200)}`);
  }
}

export async function round(wt: RoleAccount) {
  const all = await batches();
  await checkLedger(wt, all);
  const r = await replayAs(ROLE);
  await checkStatements(wt, r);
  await attestPayments(wt, r, all);
  await bondedAttestations();
  const fin = all.filter((b) => b.status === "finalized").length;
  log(`round done: ${all.length} batches (${fin} final), ${r.epochs.size} epochs`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const wt = await connectRole(ROLE);
  log(`watchtower ${wt.address} on ${CHAIN_ID}/${ROLLUP_ID}`);
  if (process.argv.includes("--loop")) {
    for (;;) {
      try {
        await round(wt);
      } catch (e) {
        log(`round failed: ${(e as Error).message}`);
      }
      await sleep(20_000);
    }
  } else await round(wt);
}

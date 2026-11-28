// The Setoff watchtower. It is a member of every epoch (it receives the epoch keys) but holds no position.
//
// Each round it:
// 1. re-executes every batch still in its challenge window from chain data and, if a batch's state root or
//    withdrawals root is wrong, sends MsgChallengeBatch with the qledger-v1 fraud proof (the money layer);
// 2. replays the sealed obligations of every epoch with its epoch key and checks the operator's statement against
//    them; a mismatch or two different statements for one epoch is posted as a signed ALERT (the private layer,
//    which no outside watcher can check);
// 3. for every payment of every statement, looks for the debtor's qledger transfer in a finalized batch and posts a
//    signed PAID attestation, which the ClearingCourt accepts to cancel a claim on the debtor's margin.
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
import type { Role } from "./keys.ts";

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
      const alert = encodeAlert({ rollupId: ROLLUP_ID, epoch: v.epoch, code: ALERT.equivocation, evidenceHash: sha256(concat(a.hash, b.hash)) });
      await postSigned(wt, KIND.alert, alert, `ALERT equivocation epoch ${v.epoch}`);
    }
    if (v.matches === false && !alreadyAlerted(v, ALERT.statementMismatch, wt.address)) {
      const alert = encodeAlert({ rollupId: ROLLUP_ID, epoch: v.epoch, code: ALERT.statementMismatch, evidenceHash: v.statements[0].hash });
      await postSigned(wt, KIND.alert, alert, `ALERT statement mismatch epoch ${v.epoch} (expected ${bytesToHex(v.expected!.hash).slice(0, 12)}…)`);
    }
  }
}

/** 3. Payments: attest each plan payment found in a finalized batch. */
async function attestPayments(wt: RoleAccount, r: Replay, all: RawBatch[]) {
  const finalizedUpTo = new Map<bigint, bigint>(); // inbox seq -> batch index, for finalized batches
  for (const b of all.filter((x) => x.status === "finalized")) {
    for (let s = BigInt(b.inbox_start) + 1n; s <= BigInt(b.inbox_end); s++) finalizedUpTo.set(s, BigInt(b.batch_index));
  }
  const transfers = r.other
    .map((e) => ({ e, tx: decodeQledgerTx(e.payload) }))
    .filter((x) => x.tx && x.tx.kind === 1 && finalizedUpTo.has(x.e.seq));
  for (const v of r.epochs.values()) {
    // Attest only against the statement that matches the sealed obligations (never a misstated one).
    const st = v.statements.find((s) => v.expected && equalBytes(s.hash, v.expected.hash));
    if (!st || !v.opening) continue;
    const accountOf = new Map(v.opening.members.map((m) => [m.member, m.accountId]));
    const used = new Set<bigint>();
    for (const [index, p] of st.statement.payments.entries()) {
      if (v.paid.some((x) => x.valid && x.by === wt.address && x.paid.index === index && equalBytes(x.paid.statementHash, st.hash))) continue;
      const from = accountOf.get(p.debtor), to = accountOf.get(p.creditor);
      if (!from || !to) continue;
      const hit = transfers.find(({ e, tx }) => !used.has(e.seq) && e.seq > st.seq && tx!.amount >= p.amount && equalBytes(tx!.to!, to) && equalBytes(qledgerAccountId(tx!.publicKey, tx!.scheme), from));
      if (!hit) continue;
      used.add(hit.e.seq);
      const paid = encodePaid({ statementHash: st.hash, index, batchIndex: finalizedUpTo.get(hit.e.seq)! });
      await postSigned(wt, KIND.paid, paid, `PAID epoch ${v.epoch} payment #${index} (inbox ${hit.e.seq}, batch ${finalizedUpTo.get(hit.e.seq)})`);
    }
  }
}

async function postSigned(wt: RoleAccount, kind: (typeof KIND)[keyof typeof KIND], message: Uint8Array, what: string) {
  const res = await wt.rollup.postRollupData({ rollupId: ROLLUP_ID, data: post(kind, signedBody(message, sign(wt.pqcKeypair.secretKey, message))) });
  log(`watchtower posted ${what} ${res.transactionHash} (code ${res.code})`);
}

export async function round(wt: RoleAccount) {
  const all = await batches();
  await checkLedger(wt, all);
  const r = await replayAs(ROLE);
  await checkStatements(wt, r);
  await attestPayments(wt, r, all);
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

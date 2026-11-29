// Which statement payments were really paid on the ledger (red-team findings C1 and H2).
//
// A payment counts only if a qledger-v1 transfer from the debtor's account to the creditor's account, of at least the
// amount, **executed**: re-running the ledger entry by entry, the sender's nonce advanced and the recipient's balance
// rose by the amount. A transfer the ledger skipped (bad signature, stale nonce, insufficient balance) proves nothing.
// Each executed transfer pays at most one payment across all epochs, assigned deterministically in two passes: first
// transfers of exactly the payment's amount (what `epoch.ts pay` sends), then, for payments still unpaid, any larger
// one; in each pass statements in inbox order, payments in plan order, earliest eligible transfer first. (With a
// single "at least the amount" pass, an unpaid payment of an earlier epoch took a later epoch's larger transfer, and
// the later payment was then left unpaid: epoch 40 payment #2 took epoch 41 payment #0's transfer, docs/HISTORY.md.)
import { QledgerLedger, decodeQledgerTx, executeQledger, qledgerAccountId, verifyQledgerTx, type QledgerEntry } from "@qorechain/rdk";
import { existsSync, readFileSync } from "node:fs";
import { bytesToHex, equalBytes, type EpochView, type SeenStatement } from "@setoff/core";

export interface ExecutedTransfer {
  seq: bigint; // inbox position (1-based)
  from: Uint8Array;
  to: Uint8Array;
  amount: bigint;
}

/** Re-executes `entries` (inbox positions 1..n) one at a time and returns the transfers that changed state. */
export function executedTransfers(env: { chainId: string; rollupId: string }, entries: QledgerEntry[]): ExecutedTransfer[] {
  const ledger = new QledgerLedger();
  const out: ExecutedTransfer[] = [];
  entries.forEach((e, i) => {
    const tx = decodeQledgerTx(e.payload);
    if (!tx || tx.kind !== 1 || !tx.to) {
      executeQledger(env, ledger, [e]);
      return;
    }
    const from = qledgerAccountId(tx.publicKey, tx.scheme);
    const before = { f: ledger.get(from), t: ledger.get(tx.to) };
    executeQledger(env, ledger, [e]);
    const after = { f: ledger.get(from), t: ledger.get(tx.to) };
    const executed = after.f.nonce === before.f.nonce + 1n && after.t.balance === before.t.balance + tx.amount && !equalBytes(from, tx.to);
    if (executed) out.push({ seq: BigInt(i + 1), from, to: tx.to, amount: tx.amount });
  });
  return out;
}

export interface Assignment {
  epoch: bigint;
  statement: SeenStatement;
  index: number;
  transfer: ExecutedTransfer;
}

/** The statement an epoch's payments are read from: by default the one the reader recomputed (`agreed`). */
export type StatementOf = (v: EpochView) => SeenStatement | undefined;
export const agreedStatement: StatementOf = (v) => v.statements.find((s) => v.expected && equalBytes(s.hash, v.expected.hash));

/**
 * The statement an epoch is settled by: the one the reader recomputed (`agreed`), else the operator's statement whose
 * hash a netting verifier proved on chain (evidence/stark/onchain-epoch-N.json). The second covers epoch 43, whose
 * member-f obligations the replay now reads as badly signed because it checks them against member-f's current
 * (rotated) key, while NettingVerifierV5 proved them with the key MemberKeys assigned at the time.
 */
export const settledStatement: StatementOf = (v) => {
  const a = agreedStatement(v);
  if (a) return a;
  const f = new URL(`../../evidence/stark/onchain-epoch-${v.epoch}.json`, import.meta.url).pathname;
  if (!existsSync(f)) return undefined;
  const rec = JSON.parse(readFileSync(f, "utf8")) as { statementHash?: string; verifyTx?: string };
  if (!rec.verifyTx || !rec.statementHash) return undefined;
  return v.statements.find((s) => s.validSig && `0x${bytesToHex(s.hash)}` === rec.statementHash!.toLowerCase());
};

/**
 * For a reader with no key (judge, docs:numbers): `settledStatement`, else the operator's statement when it signed
 * exactly one for the epoch (a confidential epoch's net plan is public; only its obligations are sealed). An epoch with
 * two signed statements (an equivocation drill) has no settled plan and is not counted.
 */
export const publicStatement: StatementOf = (v) => {
  const s = settledStatement(v);
  if (s) return s;
  const signed = v.statements.filter((x) => x.validSig);
  return signed.length === 1 && !v.equivocation ? signed[0] : undefined;
};

export interface PaymentSummary {
  payments: number;
  applied: number;
  plannedQor: number;
  appliedQor: number;
  /** "epoch#index" of every payment qledger did not apply. */
  unapplied: string[];
}

export function summarize(list: PaymentOutcome[]): PaymentSummary {
  const sum = (l: PaymentOutcome[]) => Math.round(Number(l.reduce((s, p) => s + p.amount, 0n)) / 1e4) / 100;
  const ok = list.filter((p) => p.applied);
  return { payments: list.length, applied: ok.length, plannedQor: sum(list), appliedQor: sum(ok), unapplied: list.filter((p) => !p.applied).map((p) => `${p.epoch}#${p.index}`) };
}

/** Assigns executed transfers to the payments of every epoch's agreed statement, each transfer at most once. */
export function assignPayments(epochs: Iterable<EpochView>, transfers: ExecutedTransfer[], statementOf: StatementOf = agreedStatement): Assignment[] {
  const used = new Set<bigint>();
  const done = new Set<string>();
  const out: Assignment[] = [];
  const agreed = [...epochs]
    .map((v) => ({ v, st: statementOf(v) }))
    .filter((x): x is { v: EpochView; st: SeenStatement } => !!x.st && !!x.v.opening)
    .sort((a, b) => (a.st.seq < b.st.seq ? -1 : 1));
  for (const exact of [true, false]) {
    for (const { v, st } of agreed) {
      const accountOf = new Map(v.opening!.members.map((m) => [m.member, m.accountId]));
      for (const [index, p] of st.statement.payments.entries()) {
        const key = `${v.epoch}/${index}`;
        if (done.has(key)) continue;
        const from = accountOf.get(p.debtor), to = accountOf.get(p.creditor);
        if (!from || !to) continue;
        const t = transfers.find((x) => !used.has(x.seq) && x.seq > st.seq && (exact ? x.amount === p.amount : x.amount >= p.amount) && equalBytes(x.from, from) && equalBytes(x.to, to));
        if (!t) continue;
        used.add(t.seq);
        done.add(key);
        out.push({ epoch: v.epoch, statement: st, index, transfer: t });
      }
    }
  }
  return out.sort((a, b) => (a.statement.seq === b.statement.seq ? a.index - b.index : a.statement.seq < b.statement.seq ? -1 : 1));
}

export interface SkippedTransfer {
  seq: bigint;
  from: Uint8Array;
  to: Uint8Array;
  amount: bigint;
  /** Why qledger-v1 skipped it: bad signature, nonce, zero amount, balance. */
  reason: string;
}

/** The transfers posted to the inbox that qledger-v1 did NOT apply, each with the reason, in inbox order. */
export function skippedTransfers(env: { chainId: string; rollupId: string }, entries: QledgerEntry[]): SkippedTransfer[] {
  const ledger = new QledgerLedger();
  const out: SkippedTransfer[] = [];
  entries.forEach((e, i) => {
    const tx = decodeQledgerTx(e.payload);
    if (!tx || tx.kind !== 1 || !tx.to) {
      executeQledger(env, ledger, [e]);
      return;
    }
    const from = qledgerAccountId(tx.publicKey, tx.scheme);
    const before = ledger.get(from);
    executeQledger(env, ledger, [e]);
    if (ledger.get(from).nonce === before.nonce + 1n) return;
    const reason = !verifyQledgerTx(tx, env.chainId, env.rollupId)
      ? "bad signature"
      : tx.nonce !== before.nonce
        ? `nonce ${tx.nonce}, the account's is ${before.nonce}`
        : tx.amount === 0n
          ? "zero amount"
          : before.balance < tx.amount
            ? `balance ${Number(before.balance) / 1e6} QOR < ${Number(tx.amount) / 1e6} QOR`
            : "skipped by qledger";
    out.push({ seq: BigInt(i + 1), from, to: tx.to, amount: tx.amount, reason });
  });
  return out;
}

export interface PaymentOutcome {
  epoch: bigint;
  index: number;
  debtor: string;
  creditor: string;
  amount: bigint;
  applied: boolean;
  /** The applied transfer's inbox position and the batch holding it (if a batch covers it yet). */
  seq?: bigint;
  batch?: number;
  /** Not applied: why (the last skipped transfer's reason, or "no transfer posted"). */
  reason?: string;
  /** Transfers for this payment that qledger skipped. */
  skipped: { seq: bigint; reason: string }[];
}

/**
 * Every payment of every epoch's statement (`statementOf`), applied or not: applied if an executed transfer is
 * assigned to it (assignPayments), else not, with the reason qledger skipped the transfers posted for it.
 */
export function paymentOutcomes(
  env: { chainId: string; rollupId: string },
  epochs: Iterable<EpochView>,
  entries: QledgerEntry[],
  opts: { statementOf?: StatementOf; batches?: { batchIndex: number; inboxStart: number; inboxEnd: number }[] } = {},
): PaymentOutcome[] {
  const statementOf = opts.statementOf ?? agreedStatement;
  const list = [...epochs];
  const assigned = new Map(assignPayments(list, executedTransfers(env, entries), statementOf).map((a) => [`${a.epoch}/${a.index}`, a]));
  const skipped = skippedTransfers(env, entries);
  const batchOf = (seq: bigint) => opts.batches?.find((b) => seq > BigInt(b.inboxStart) && seq <= BigInt(b.inboxEnd))?.batchIndex;
  const out: PaymentOutcome[] = [];
  for (const v of list.sort((a, b) => (a.epoch < b.epoch ? -1 : 1))) {
    const st = statementOf(v);
    if (!st || !v.opening) continue;
    const accountOf = new Map(v.opening.members.map((m) => [m.member, m.accountId]));
    for (const [index, p] of st.statement.payments.entries()) {
      const a = assigned.get(`${v.epoch}/${index}`);
      const from = accountOf.get(p.debtor), to = accountOf.get(p.creditor);
      const mine = skipped.filter((t) => t.seq > st.seq && t.amount >= p.amount && !!from && !!to && equalBytes(t.from, from) && equalBytes(t.to, to) && (!a || t.seq < a.transfer.seq));
      const base = { epoch: v.epoch, index, debtor: p.debtor, creditor: p.creditor, amount: p.amount, skipped: mine.map((t) => ({ seq: t.seq, reason: t.reason })) };
      out.push(a ? { ...base, applied: true, seq: a.transfer.seq, batch: batchOf(a.transfer.seq) } : { ...base, applied: false, reason: mine.at(-1)?.reason ?? "no transfer posted" });
    }
  }
  return out;
}

// Which statement payments were really paid on the ledger (red-team findings C1 and H2).
//
// A payment counts only if a qledger-v1 transfer from the debtor's account to the creditor's account, of at least the
// amount, **executed**: re-running the ledger entry by entry, the sender's nonce advanced and the recipient's balance
// rose by the amount. A transfer the ledger skipped (bad signature, stale nonce, insufficient balance) proves nothing.
// Each executed transfer pays at most one payment across all epochs, assigned deterministically: statements in inbox
// order, payments in plan order, earliest eligible transfer first.
import { QledgerLedger, decodeQledgerTx, executeQledger, qledgerAccountId, type QledgerEntry } from "@qorechain/rdk";
import { equalBytes, type EpochView, type SeenStatement } from "@setoff/core";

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

/** Assigns executed transfers to the payments of every epoch's agreed statement, each transfer at most once. */
export function assignPayments(epochs: Iterable<EpochView>, transfers: ExecutedTransfer[]): Assignment[] {
  const used = new Set<bigint>();
  const out: Assignment[] = [];
  const agreed = [...epochs]
    .map((v) => ({ v, st: v.statements.find((s) => v.expected && equalBytes(s.hash, v.expected.hash)) }))
    .filter((x): x is { v: EpochView; st: SeenStatement } => !!x.st && !!x.v.opening)
    .sort((a, b) => (a.st.seq < b.st.seq ? -1 : 1));
  for (const { v, st } of agreed) {
    const accountOf = new Map(v.opening!.members.map((m) => [m.member, m.accountId]));
    for (const [index, p] of st.statement.payments.entries()) {
      const from = accountOf.get(p.debtor), to = accountOf.get(p.creditor);
      if (!from || !to) continue;
      const t = transfers.find((x) => !used.has(x.seq) && x.seq > st.seq && x.amount >= p.amount && equalBytes(x.from, from) && equalBytes(x.to, to));
      if (!t) continue;
      used.add(t.seq);
      out.push({ epoch: v.epoch, statement: st, index, transfer: t });
    }
  }
  return out;
}

// Multilateral netting (docs/PROTOCOL.md §3.3): nets per member and the deterministic payment plan.
import { addr, bytesToHex, concat, sha256 } from "./bytes.ts";
import type { Payment, SignedObligation } from "./messages.ts";

/** Net position per member: positive = owed money, negative = owes money. Sums to zero. */
export function nets(obligations: Pick<SignedObligation, "debtor" | "creditor" | "amount">[]): Map<string, bigint> {
  const n = new Map<string, bigint>();
  for (const o of obligations) {
    n.set(o.debtor, (n.get(o.debtor) ?? 0n) - o.amount);
    n.set(o.creditor, (n.get(o.creditor) ?? 0n) + o.amount);
  }
  return n;
}

const byAddress = (a: string, b: string) => {
  const x = bytesToHex(addr(a)), y = bytesToHex(addr(b));
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Debtors and creditors sorted by address bytes; repeatedly pay min(debt, credit) from the first debtor still owing
 * to the first creditor still owed. At most (members with a non-zero net) − 1 payments.
 */
export function paymentPlan(positions: Map<string, bigint>): Payment[] {
  const debtors = [...positions].filter(([, v]) => v < 0n).map(([m, v]) => ({ m, left: -v })).sort((a, b) => byAddress(a.m, b.m));
  const creditors = [...positions].filter(([, v]) => v > 0n).map(([m, v]) => ({ m, left: v })).sort((a, b) => byAddress(a.m, b.m));
  const plan: Payment[] = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = debtors[i].left < creditors[j].left ? debtors[i].left : creditors[j].left;
    plan.push({ debtor: debtors[i].m, creditor: creditors[j].m, amount });
    debtors[i].left -= amount;
    creditors[j].left -= amount;
    if (debtors[i].left === 0n) i++;
    if (creditors[j].left === 0n) j++;
  }
  return plan;
}

/** H(H(o_1) | H(o_2) | …) over the obligations' exact bytes, in inbox order; H("") when empty. */
export function obligationsHash(obligations: Pick<SignedObligation, "bytes">[]): Uint8Array {
  return sha256(concat(...obligations.map((o) => sha256(o.bytes))));
}

/** Gross amount that changed hands vs. what actually has to move after netting. */
export function nettingSavings(obligations: Pick<SignedObligation, "amount">[], plan: Payment[]) {
  const gross = obligations.reduce((s, o) => s + o.amount, 0n);
  const settled = plan.reduce((s, p) => s + p.amount, 0n);
  return { gross, settled, transfersBefore: obligations.length, transfersAfter: plan.length };
}

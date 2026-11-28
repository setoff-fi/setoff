// Pure derivations for the netting picture: the gross obligations of one epoch between the three providers, and the
// net transfers the statement settles them with.
import type { EpochView } from "@setoff/core";

export interface Flow {
  from: string; // qor1
  to: string;
  amount: bigint; // uqor
  memo?: string;
}

export interface NettingPicture {
  epoch: bigint;
  gross: Flow[];
  net: Flow[];
  grossTotal: bigint;
  netTotal: bigint;
  /** Share of the gross value that never has to move, in percent (0–100). */
  reduction: number;
  /** Transfers avoided. */
  saved: number;
}

export function picture(epoch: bigint, gross: Flow[], net: Flow[]): NettingPicture {
  const grossTotal = gross.reduce((s, f) => s + f.amount, 0n);
  const netTotal = net.reduce((s, f) => s + f.amount, 0n);
  const reduction = grossTotal > 0n ? Number(((grossTotal - netTotal) * 10_000n) / grossTotal) / 100 : 0;
  return { epoch, gross, net, grossTotal, netTotal, reduction, saved: Math.max(0, gross.length - net.length) };
}

/**
 * The most recent epoch a reader could open whose agreed statement was published: its valid obligations (gross) and
 * the statement's payments (net). Undefined when no epoch is readable.
 */
export function latestPicture(epochs: Iterable<EpochView>): NettingPicture | undefined {
  const readable = [...epochs]
    .filter((v) => v.readable && v.agreed && v.obligations.some((o) => o.status === "valid"))
    .sort((a, b) => (a.epoch < b.epoch ? 1 : -1));
  const v = readable[0];
  if (!v?.agreed) return undefined;
  const gross = v.obligations
    .filter((o) => o.status === "valid")
    .map((o) => ({ from: o.obligation.debtor, to: o.obligation.creditor, amount: o.obligation.amount, memo: o.obligation.memo }));
  const net = v.agreed.statement.payments.map((p) => ({ from: p.debtor, to: p.creditor, amount: p.amount }));
  return picture(v.epoch, gross, net);
}

/** Bilateral sums: one arrow per ordered pair, for a lighter drawing. */
export function pairs(flows: Flow[]): Flow[] {
  const m = new Map<string, Flow>();
  for (const f of flows) {
    const k = `${f.from}>${f.to}`;
    const cur = m.get(k);
    m.set(k, cur ? { ...cur, amount: cur.amount + f.amount } : { from: f.from, to: f.to, amount: f.amount });
  }
  return [...m.values()];
}

/** Point on a quadratic curve between two nodes, bent by `bend` (positive bends left of the direction of travel). */
export function curve(a: { x: number; y: number }, b: { x: number; y: number }, bend: number) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx - (dy / len) * bend, cy = my + (dx / len) * bend;
  return { cx, cy, path: `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}` };
}

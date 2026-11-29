// Pure derivations for the Court page: addresses as roles, wei as QOR, and each claim's story from the contract's
// events (opened → disproved by the watchtower's attestation, or executed from the debtor's margin).
import { bytesToHex, hexToBytes, qorAddress } from "@setoff/core";

export const WEI_PER_UQOR = 1_000_000_000_000n;

/** An EVM address as the qor1 address of the same 20 bytes (how ROLES knows every account). */
export function qorOf(evm: string): string {
  return qorAddress(hexToBytes(evm.toLowerCase()));
}

/** Wei (18 decimals) → uqor (6 decimals), rounding down. */
export function weiToUqor(wei: bigint): bigint {
  return wei / WEI_PER_UQOR;
}

/** "12 min 5 s", "1 h 4 min", or "now" once passed. */
export function countdown(untilSec: number, nowSec: number): string {
  const s = Math.max(0, Math.round(untilSec - nowSec));
  if (s === 0) return "now";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${r} s`;
  return `${r} s`;
}

export interface CourtLog {
  eventName: string;
  args: Record<string, unknown>;
  transactionHash: string;
  blockNumber: bigint;
  /** Position in the block (orders two events of one block). */
  logIndex?: number;
  /** The block's time (unix seconds), when the node includes it in the log. */
  blockTimestamp?: number;
}

/** A claim's payout to its creditor: withdrawOwed after the execution (it pays out the creditor's whole owed balance). */
export interface Payout {
  amountWei: bigint;
  tx: string;
  at?: number;
}

export type ClaimStatus =
  | { kind: "open"; unlocked: boolean }
  | { kind: "disproved"; batchIndex: bigint; by: string; tx: string; at?: number }
  | { kind: "executed"; paidWei: bigint; shortfallWei: bigint; tx: string; at?: number; payout?: Payout };

/** "open", "disproved", "executed" (owed to the creditor) or "paid out" (the creditor withdrew it). */
export function claimStage(s: ClaimStatus): "open" | "disproved" | "executed" | "paid out" {
  return s.kind === "executed" && s.payout ? "paid out" : s.kind;
}

/** "0 open, 1 disproved, 1 paid out": the claims by stage, the empty stages left out (except open). */
export function claimCounts(claims: { status: ClaimStatus }[]): string {
  const n = (stage: string) => claims.filter((x) => claimStage(x.status) === stage).length;
  const parts = [`${n("open")} open`];
  for (const stage of ["disproved", "executed", "paid out"]) if (n(stage) > 0) parts.push(`${n(stage)} ${stage === "executed" ? "executed, still owed" : stage}`);
  return parts.join(", ");
}

export interface ClaimRow {
  claimId: string;
  statementHash: string;
  epoch: bigint;
  index: number;
  debtor: string; // qor1
  creditor: string; // qor1
  amountWei: bigint;
  openedAt: number; // unix seconds (unlockAt − dispute window)
  unlockAt: number;
  openTx: string;
  /** The block the claim was opened in. */
  openBlock: bigint;
  status: ClaimStatus;
}

const lc = (x: unknown) => String(x).toLowerCase();

/** Chain order: block, then position in the block (a stable sort keeps the given order otherwise). */
const chainOrder = (x: CourtLog, y: CourtLog) =>
  x.blockNumber === y.blockNumber ? (x.logIndex ?? 0) - (y.logIndex ?? 0) : x.blockNumber < y.blockNumber ? -1 : 1;

/**
 * Every claim the court opened, newest first, with its outcome: open, disproved by the watchtowers' attestations,
 * executed from the debtor's margin (then owed to the creditor), and paid out once the creditor's owed balance was
 * withdrawn after the execution (withdrawOwed pays the whole balance, and only executed claims add to it).
 */
export function claimsFrom(logs: CourtLog[], disputeWindow: number, nowSec: number): ClaimRow[] {
  const rows = new Map<string, ClaimRow>();
  const ordered = [...logs].sort(chainOrder);
  for (const l of ordered) {
    if (l.eventName !== "ClaimOpened") continue;
    const a = l.args;
    const unlockAt = Number(a.unlockAt);
    rows.set(lc(a.claimId), {
      claimId: lc(a.claimId), statementHash: lc(a.statementHash), epoch: BigInt(a.epoch as bigint), index: Number(a.index),
      debtor: qorOf(String(a.debtor)), creditor: qorOf(String(a.creditor)), amountWei: BigInt(a.amountWei as bigint),
      openedAt: unlockAt - disputeWindow, unlockAt, openTx: l.transactionHash, openBlock: l.blockNumber,
      status: { kind: "open", unlocked: nowSec >= unlockAt },
    });
  }
  // Per creditor (qor1): the executed claims whose amount is still owed, in chain order.
  const owed = new Map<string, ClaimRow[]>();
  for (const l of ordered) {
    if (l.eventName === "OwedWithdrawn") {
      const creditor = qorOf(String(l.args.creditor));
      const payout = { amountWei: BigInt(l.args.amount as bigint), tx: l.transactionHash, at: l.blockTimestamp };
      for (const row of owed.get(creditor) ?? []) if (row.status.kind === "executed") row.status.payout = payout;
      owed.delete(creditor);
      continue;
    }
    const row = rows.get(lc(l.args.claimId));
    if (!row) continue;
    if (l.eventName === "ClaimDisproved")
      row.status = { kind: "disproved", batchIndex: BigInt(l.args.batchIndex as bigint), by: qorOf(String(l.args.by)), tx: l.transactionHash, at: l.blockTimestamp };
    if (l.eventName === "ClaimExecuted") {
      const paidWei = BigInt(l.args.paidWei as bigint);
      row.status = { kind: "executed", paidWei, shortfallWei: BigInt(l.args.shortfallWei as bigint), tx: l.transactionHash, at: l.blockTimestamp };
      if (paidWei > 0n) owed.set(row.creditor, [...(owed.get(row.creditor) ?? []), row]);
    }
  }
  return [...rows.values()].sort((x, y) => y.openedAt - x.openedAt || (y.openBlock === x.openBlock ? 0 : y.openBlock > x.openBlock ? 1 : -1));
}

export interface Slash {
  epoch: bigint;
  statementA: string;
  statementB: string;
  reporter: string; // qor1
  amountWei: bigint;
  tx: string;
}

export function slashesFrom(logs: CourtLog[]): Slash[] {
  return logs
    .filter((l) => l.eventName === "EquivocationSlashed")
    .map((l) => ({
      epoch: BigInt(l.args.epoch as bigint), statementA: lc(l.args.statementA), statementB: lc(l.args.statementB),
      reporter: qorOf(String(l.args.reporter)), amountWei: BigInt(l.args.amount as bigint), tx: l.transactionHash,
    }));
}

/** The hex of a 32-byte hash as the replay stores it (no 0x), for matching. */
export function hashKey(h: Uint8Array | string): string {
  return typeof h === "string" ? h.toLowerCase().replace(/^0x/, "") : bytesToHex(h);
}

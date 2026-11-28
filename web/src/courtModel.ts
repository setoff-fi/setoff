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
}

export type ClaimStatus =
  | { kind: "open"; unlocked: boolean }
  | { kind: "disproved"; batchIndex: bigint; by: string; tx: string }
  | { kind: "executed"; paidWei: bigint; shortfallWei: bigint; tx: string };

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
  status: ClaimStatus;
}

const lc = (x: unknown) => String(x).toLowerCase();

/** Every claim the court opened, newest first, with its outcome. */
export function claimsFrom(logs: CourtLog[], disputeWindow: number, nowSec: number): ClaimRow[] {
  const rows = new Map<string, ClaimRow>();
  for (const l of logs) {
    if (l.eventName !== "ClaimOpened") continue;
    const a = l.args;
    const unlockAt = Number(a.unlockAt);
    rows.set(lc(a.claimId), {
      claimId: lc(a.claimId), statementHash: lc(a.statementHash), epoch: BigInt(a.epoch as bigint), index: Number(a.index),
      debtor: qorOf(String(a.debtor)), creditor: qorOf(String(a.creditor)), amountWei: BigInt(a.amountWei as bigint),
      openedAt: unlockAt - disputeWindow, unlockAt, openTx: l.transactionHash, status: { kind: "open", unlocked: nowSec >= unlockAt },
    });
  }
  for (const l of logs) {
    const row = rows.get(lc(l.args.claimId));
    if (!row) continue;
    if (l.eventName === "ClaimDisproved") row.status = { kind: "disproved", batchIndex: BigInt(l.args.batchIndex as bigint), by: qorOf(String(l.args.by)), tx: l.transactionHash };
    if (l.eventName === "ClaimExecuted") row.status = { kind: "executed", paidWei: BigInt(l.args.paidWei as bigint), shortfallWei: BigInt(l.args.shortfallWei as bigint), tx: l.transactionHash };
  }
  return [...rows.values()].sort((x, y) => y.openedAt - x.openedAt);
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

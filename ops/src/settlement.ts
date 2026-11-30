// How every net payment was settled, read from the chain with no key (`npm run judge`, docs:numbers).
//
// A net payment is settled one of three ways: on the ledger (qledger-v1 applied a transfer for it, late or not:
// src/payments.ts), or, when no transfer was applied, by a ClearingCourt: a creditor's claim on the statement and the
// payment's index (`ClaimOpened`), then either executed after the dispute window, paid from the debtor's margin
// (`ClaimExecuted`), cancelled by watchtower attestations (`ClaimDisproved`), or still open. Every court of the
// deployments file is read, so each claim is matched to the very statement hash and index it names. A claim in a
// retired court is one of the early court drills (courts v2 to v4: defaults left on purpose to exercise the court); a
// claim in the live court is the court settling a default.
import { parseAbiItem, type Hex, type PublicClient } from "viem";
import { bytesToHex, type EpochView } from "@setoff/core";
import type { PaymentOutcome, StatementOf } from "./payments.ts";

export interface CourtStep {
  court: string;
  /** "v3", "v10"…, from the deployments key. */
  version: string;
  claimTx: string;
  outcome: "executed" | "disproved" | "open";
  /** The executing or disproving transaction, and what the execution paid from margin. */
  tx?: string;
  paidQor?: number;
  shortfallQor?: number;
}

export interface Settled {
  payment: string; // "epoch#index"
  qor: number;
  path: "court" | "drill" | "none";
  steps: CourtStep[];
}

export interface Settlement {
  payments: number;
  ledger: number;
  late: number;
  court: Settled[];
  drills: Settled[];
  /** Neither applied on the ledger nor claimed in any court. */
  unaccounted: Settled[];
  /** Highest epoch with a net payment: its payments may still be waiting for the next rollup batch. */
  newestEpoch?: number;
}

const OPENED = parseAbiItem("event ClaimOpened(bytes32 indexed claimId, bytes32 indexed statementHash, uint8 index, uint64 epoch, address indexed debtor, address creditor, uint256 amountWei, uint64 unlockAt)");
const DISPROVED = parseAbiItem("event ClaimDisproved(bytes32 indexed claimId, uint64 batchIndex, address by)");
const EXECUTED = parseAbiItem("event ClaimExecuted(bytes32 indexed claimId, address indexed creditor, uint256 paidWei, uint256 shortfallWei)");

/** Every court of the deployments file, with its version and the block to read its events from. */
export function courtsOf(dep: Record<string, unknown>): { address: string; version: string; block?: number }[] {
  const out = new Map<string, { address: string; version: string; block?: number }>();
  for (const [k, v] of Object.entries(dep)) {
    const m = /^clearingCourtV(\d+)$/.exec(k);
    const c = v as { address?: string; block?: number };
    if (m && c?.address) out.set(c.address.toLowerCase(), { address: c.address.toLowerCase(), version: `v${m[1]}`, block: c.block });
  }
  return [...out.values()];
}

/** Every claim of every court (≤10,000 blocks per query, all courts in one query per range). */
export async function courtClaims(evm: PublicClient, dep: Record<string, unknown>, fromBlock: bigint) {
  const courts = courtsOf(dep);
  const tip = await evm.getBlockNumber();
  const opened: { court: string; claimId: string; statementHash: string; index: number; tx: string }[] = [];
  const closed = new Map<string, { outcome: "executed" | "disproved"; tx: string; paidWei?: bigint; shortfallWei?: bigint }>();
  for (let a = fromBlock; a <= tip; a += 10_000n) {
    const b = a + 9_999n > tip ? tip : a + 9_999n;
    const logs = await evm.getLogs({ address: courts.map((c) => c.address as Hex), events: [OPENED, DISPROVED, EXECUTED], fromBlock: a, toBlock: b });
    for (const l of logs) {
      const court = l.address.toLowerCase();
      const args = l.args as { claimId: string; statementHash?: string; index?: number; paidWei?: bigint; shortfallWei?: bigint };
      const key = `${court}/${args.claimId}`;
      if (l.eventName === "ClaimOpened") opened.push({ court, claimId: args.claimId, statementHash: String(args.statementHash).toLowerCase(), index: Number(args.index), tx: l.transactionHash });
      else if (l.eventName === "ClaimExecuted") closed.set(key, { outcome: "executed", tx: l.transactionHash, paidWei: args.paidWei, shortfallWei: args.shortfallWei });
      else closed.set(key, { outcome: "disproved", tx: l.transactionHash });
    }
  }
  return { courts, opened, closed };
}

/** Every payment's settlement path: the ledger, or what each court did with the claims on it. */
export function settlement(
  list: PaymentOutcome[],
  epochs: Iterable<EpochView>,
  statementOf: StatementOf,
  claims: Awaited<ReturnType<typeof courtClaims>>,
  live: string,
  lateCount: number,
): Settlement {
  const hashOf = new Map<bigint, string>();
  for (const v of epochs) {
    const s = statementOf(v);
    if (s) hashOf.set(v.epoch, `0x${bytesToHex(s.hash)}`);
  }
  const version = new Map(claims.courts.map((c) => [c.address, c.version]));
  const out: Settlement = { payments: list.length, ledger: 0, late: lateCount, court: [], drills: [], unaccounted: [] };
  out.newestEpoch = list.reduce((m, p) => Math.max(m, Number(p.epoch)), 0);
  for (const p of list) {
    if (p.applied) {
      out.ledger++;
      continue;
    }
    const h = hashOf.get(p.epoch);
    const steps: CourtStep[] = claims.opened
      .filter((c) => c.statementHash === h && c.index === p.index)
      .map((c) => {
        const end = claims.closed.get(`${c.court}/${c.claimId}`);
        return {
          court: c.court, version: version.get(c.court) ?? "?", claimTx: c.tx, outcome: end?.outcome ?? "open",
          ...(end ? { tx: end.tx } : {}),
          ...(end?.paidWei !== undefined ? { paidQor: Number(end.paidWei / 10n ** 12n) / 1e6, shortfallQor: Number((end.shortfallWei ?? 0n) / 10n ** 12n) / 1e6 } : {}),
        };
      });
    const executed = steps.filter((s) => s.outcome === "executed");
    const row: Settled = { payment: `${p.epoch}#${p.index}`, qor: Number(p.amount) / 1e6, path: "none", steps };
    if (!executed.length) out.unaccounted.push(row);
    else if (executed.some((s) => s.court === live.toLowerCase())) out.court.push({ ...row, path: "court" });
    else out.drills.push({ ...row, path: "drill" });
  }
  return out;
}

const short = (h: string) => `${h.slice(0, 10)}…`;
const stepText = (s: CourtStep) => `court ${s.version} ${s.outcome}${s.paidQor !== undefined ? ` ${s.paidQor} QOR from the debtor's margin${s.shortfallQor ? ` (shortfall ${s.shortfallQor})` : ""}` : ""}${s.tx ? ` ${short(s.tx)}` : ""}`;

/** "106 of 106 net payments accounted for: …", with each court step. */
export function settlementLine(s: Settlement): string {
  const accounted = s.ledger + s.court.length + s.drills.length;
  const each = (rows: Settled[]) => rows.map((r) => `${r.payment} (${r.qor} QOR: ${r.steps.length ? r.steps.map(stepText).join(", ") : "no claim in any court"})`).join("; ");
  const parts = [
    `${s.ledger} on the ledger${s.late ? ` (${s.late} of them late)` : ""}`,
    `${s.court.length} by the live court from margin${s.court.length ? `: ${each(s.court)}` : ""}`,
    `${s.drills.length} drill default${s.drills.length === 1 ? "" : "s"} settled by the court of its drill${s.drills.length ? `: ${each(s.drills)}` : ""}`,
  ];
  return `${accounted} of ${s.payments} net payments accounted for: ${parts.join("; ")}${pendingOrMissing(s, each)}`;
}

/** Payments of the newest epoch may still be in flight (its cycle running, or the next rollup batch not yet built). */
function pendingOrMissing(s: Settlement, each: (rows: Settled[]) => string): string {
  const epochOf = (r: Settled) => Number(r.payment.split("#")[0]);
  const pending = s.unaccounted.filter((r) => epochOf(r) === s.newestEpoch);
  const missing = s.unaccounted.filter((r) => epochOf(r) !== s.newestEpoch);
  return (pending.length ? `; ${pending.length} of the newest epoch still in flight (its cycle or the next rollup batch): ${pending.map((r) => r.payment).join(", ")}` : "") +
    (missing.length ? `; NOT accounted for: ${each(missing)}` : "");
}

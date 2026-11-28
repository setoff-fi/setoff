// Batches and settlement receipts that stay verifiable after the chain prunes finalized batch records.
//
// QoreChain deletes a finalized batch's record after `finalized_batch_retention_blocks` (432,000 blocks, about 7 days on
// testnet); the RDK's `buildSettlementReceipt` / `verifySettlementReceipt` then stop at "batch N not found". What proves
// a batch is still on chain: the rollup's layer, the ML-DSA-87 anchor for that batch (layer height = batch index) with
// its state root, and the creator's registered key. So:
//
//  - `npm run batches` archives every batch record (evidence/batches/<rollup>.json) and a settlement receipt for each
//    finalized batch (evidence/receipts/) while the chain still serves them;
//  - `allBatches` merges the chain's records with the archive, marking the ones the chain no longer has;
//  - `verifyReceiptPruneSafe` runs the RDK verifier unchanged, and only when the chain shows the record was pruned (404,
//    and the batch's anchor is older than the retention window) does it read the batch's state root from the chain's
//    own anchor for that height. Nothing is ever taken from the receipt or the archive on trust: the anchor's ML-DSA-87
//    signature, the creator key and the chain binding are all still checked.
// (Wicketgate hit the same pruning and handles it the same way, see qorechain-rdk PR #3.)
//
//   tsx src/batches.ts          archive batch records and receipts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { buildSettlementReceipt, verifySettlementReceipt, type SettlementReceipt } from "@qorechain/rdk";
import { REST, rdk } from "./chain.ts";

export interface BatchRecord {
  batchIndex: number;
  status: string;
  inboxStart: number;
  inboxEnd: number;
  dataHash: string;
  stateRoot: string;
  withdrawalsRoot: string;
  submitter?: string;
  /** False when the chain no longer serves this record (pruned) and it comes from the archive. */
  onChain?: boolean;
}

const root = new URL("../../evidence/", import.meta.url).pathname;
export const BATCH_ARCHIVE = (rollupId: string) => `${root}batches/${rollupId}.json`;
export const RECEIPT_FILE = (rollupId: string, i: number) => `${root}receipts/${rollupId}-batch-${i}.json`;

async function json<T>(path: string): Promise<{ status: number; body?: T }> {
  const r = await fetch(`${REST}${path}`);
  return { status: r.status, body: r.ok ? ((await r.json()) as T) : undefined };
}

type RawBatch = { batch_index: string; status: string; inbox_start: string; inbox_end: string; data_hash: string; state_root: string; withdrawals_root: string; submitter?: string };
const fromRaw = (b: RawBatch): BatchRecord => ({
  batchIndex: Number(b.batch_index), status: b.status, inboxStart: Number(b.inbox_start), inboxEnd: Number(b.inbox_end),
  dataHash: b.data_hash, stateRoot: b.state_root, withdrawalsRoot: b.withdrawals_root, submitter: b.submitter,
});

/** Every batch record the chain still serves. */
export async function chainBatchRecords(rollupId: string): Promise<BatchRecord[]> {
  const out: BatchRecord[] = [];
  let start = 0;
  for (;;) {
    const { status, body } = await json<{ batches: RawBatch[]; next_index: string }>(`/qorechain/rdk/v1/batches/${rollupId}?start_index=${start}`);
    if (status !== 200) throw new Error(`batches: HTTP ${status}`);
    if (!body?.batches?.length) break;
    out.push(...body.batches.map(fromRaw));
    const next = Number(body.next_index);
    if (!next || next <= start) break;
    start = next;
  }
  return out;
}

export function loadBatchArchive(rollupId: string): BatchRecord[] {
  const f = BATCH_ARCHIVE(rollupId);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).batches as BatchRecord[]) : [];
}

/** The chain's batch records, plus the archived ones the chain no longer serves (`onChain: false`). */
export async function allBatches(rollupId: string): Promise<BatchRecord[]> {
  const chain = await chainBatchRecords(rollupId);
  const have = new Set(chain.map((b) => b.batchIndex));
  const pruned = loadBatchArchive(rollupId).filter((b) => !have.has(b.batchIndex)).map((b) => ({ ...b, onChain: false }));
  return [...pruned, ...chain.map((b) => ({ ...b, onChain: true }))].sort((a, b) => a.batchIndex - b.batchIndex);
}

/** The state root the chain's ML-DSA-87 anchor holds for `index`, and the anchor's height. */
export async function anchorFor(layerId: string, index: number): Promise<{ stateRoot: string; height: number } | undefined> {
  const { body } = await json<{ anchors: { layer_height: string; state_root: string; main_chain_height: string }[] }>(`/qorechain/multilayer/v1/anchors/${layerId}`);
  const a = body?.anchors.find((x) => Number(x.layer_height) === index);
  return a ? { stateRoot: Buffer.from(a.state_root, "base64").toString("hex"), height: Number(a.main_chain_height) } : undefined;
}

/** Why the chain no longer serves batch `index`, or undefined if it has not pruned it (a 404 on a young batch is refused). */
export async function prunedReason(rollupId: string, layerId: string, index: number, opts: { assumePruned?: boolean } = {}) {
  if (!opts.assumePruned && (await json(`/qorechain/rdk/v1/batch/${rollupId}/${index}`)).status !== 404) return undefined;
  const params = (await json<{ params: Record<string, string> }>(`/qorechain/rdk/v1/params`)).body!.params;
  const retention = Number(params.finalized_batch_retention_blocks);
  const height = Number((await json<{ block: { header: { height: string } } }>(`/cosmos/base/tendermint/v1beta1/blocks/latest`)).body!.block.header.height);
  const a = await anchorFor(layerId, index);
  if (!a) return undefined;
  const age = height - a.height;
  if (age < retention && !opts.assumePruned) return undefined;
  return { anchorRoot: a.stateRoot, reason: `batch ${index} record pruned (anchor ${age} blocks old, retention ${retention}); state root read from the chain's anchor` };
}

export type PruneSafe = Awaited<ReturnType<typeof verifySettlementReceipt>> & { pruned: boolean; prunedReason?: string };

/**
 * `verifySettlementReceipt`, still able to verify a receipt whose batch record the chain has pruned. `assumePruned`
 * exercises the pruned path on a batch the chain still has (for tests and `verify --simulate-pruning`).
 */
export async function verifyReceiptPruneSafe(receipt: SettlementReceipt, opts: { assumePruned?: boolean } = {}): Promise<PruneSafe> {
  if (!opts.assumePruned) {
    const v = await verifySettlementReceipt(receipt, { client: rdk });
    if (v.valid || !/not found/i.test(v.reason ?? "")) return { ...v, pruned: false };
  }
  const p = await prunedReason(receipt.rollupId, receipt.layerId, receipt.batchIndex, opts);
  if (!p) return { ...(await verifySettlementReceipt(receipt, { client: rdk })), pruned: false };
  const rest = rdk.rest as unknown as Record<string | symbol, unknown>;
  const shim = new Proxy(rest, {
    get(target, prop, recv) {
      if (prop === "getBatch") {
        return async (rollupId: string, index: number | bigint) =>
          rollupId === receipt.rollupId && Number(index) === receipt.batchIndex
            ? { rollupId, batchIndex: Number(index), stateRoot: p.anchorRoot }
            : (target.getBatch as (r: string, i: number | bigint) => unknown)(rollupId, index);
      }
      const val = Reflect.get(target, prop, recv);
      return typeof val === "function" ? (val as (...a: unknown[]) => unknown).bind(target) : val;
    },
  });
  const v = await verifySettlementReceipt(receipt, { client: { ...rdk, rest: shim } as unknown as typeof rdk });
  return { ...v, pruned: true, prunedReason: p.reason };
}

/** Archive every batch record and a receipt for every finalized batch (idempotent; never drops archived batches). */
export async function archiveBatches(rollupId: string) {
  const chain = await chainBatchRecords(rollupId);
  const merged = new Map(loadBatchArchive(rollupId).map((b) => [b.batchIndex, b]));
  for (const b of chain) merged.set(b.batchIndex, b);
  mkdirSync(`${root}batches`, { recursive: true });
  const list = [...merged.values()].sort((a, b) => a.batchIndex - b.batchIndex).map(({ onChain: _, ...b }) => b);
  writeFileSync(BATCH_ARCHIVE(rollupId), JSON.stringify({ rollupId, archivedAt: new Date().toISOString(), batches: list }, null, 1) + "\n");
  let receipts = 0;
  for (const b of chain.filter((x) => x.status === "finalized")) {
    if (existsSync(RECEIPT_FILE(rollupId, b.batchIndex))) continue;
    if (!(await anchorFor(rollupId, b.batchIndex))) continue; // a standby's batch has no anchor, so no receipt (rdk#4)
    const r = await buildSettlementReceipt(rdk, rollupId, b.batchIndex);
    writeFileSync(RECEIPT_FILE(rollupId, b.batchIndex), JSON.stringify(r, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
    receipts++;
  }
  return { batches: list.length, newReceipts: receipts };
}

export function loadReceipt(rollupId: string, i: number): SettlementReceipt | undefined {
  const f = RECEIPT_FILE(rollupId, i);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as SettlementReceipt) : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const id = process.env.ROLLUP_ID ?? "setoff-1";
  const r = await archiveBatches(id);
  console.log(`archived ${r.batches} batch records of ${id}; ${r.newReceipts} new settlement receipts in evidence/receipts/`);
}

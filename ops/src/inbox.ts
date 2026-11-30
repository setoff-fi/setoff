// Read a rollup's inbox and ledger from the chain.
import { EMPTY_INBOX_ACC, QledgerLedger, executeQledger, fetchQledgerEntries, type QledgerEntry } from "@qorechain/rdk";
import { base64ToBytesSafe } from "./util.ts";
import type { InboxEntry } from "@setoff/core";
import { CHAIN_ID, REST, rdk } from "./chain.ts";

/** Every inbox entry from sequence 1 to `to` (default: the head), verified against the chain's accumulator. */
export async function readInbox(rollupId: string, to?: number): Promise<InboxEntry[]> {
  const inbox = await rdk.rest.getInbox(rollupId);
  const end = to ?? inbox.headSequence;
  if (end === 0) return [];
  const entries = await fetchQledgerEntries(rdk.rest, { chainId: CHAIN_ID, rollupId, from: 0, to: end, accFrom: EMPTY_INBOX_ACC });
  return entries.map((e: QledgerEntry, i: number) => ({ seq: BigInt(i + 1), height: BigInt(e.height), poster: e.poster, payload: e.payload }));
}

/** Every batch of a rollup with its inbox range and data hash (the range commitment the chain stores). */
export async function chainBatches(rollupId: string): Promise<import("./archive.ts").BatchRange[]> {
  const out: import("./archive.ts").BatchRange[] = [];
  let start = 0;
  for (;;) {
    const res = await fetch(`${REST}/qorechain/rdk/v1/batches/${rollupId}?start_index=${start}`);
    if (!res.ok) throw new Error(`batches: HTTP ${res.status}`);
    const page = (await res.json()) as { batches: { batch_index: string; inbox_start: string; inbox_end: string; data_hash: string }[]; next_index: string };
    if (!page.batches?.length) break;
    for (const b of page.batches) out.push({ batchIndex: Number(b.batch_index), inboxStart: Number(b.inbox_start), inboxEnd: Number(b.inbox_end), dataHash: b.data_hash });
    const next = Number(page.next_index);
    if (!next || next <= start) break;
    start = next;
  }
  return out;
}

/**
 * The inbox from the chain, or, when the chain can no longer serve the posts (pruned or unavailable), from the archive
 * in evidence/inbox/ after checking it against every batch's data hash and the head accumulator. Says which was used.
 */
export async function readInboxOrArchive(rollupId: string): Promise<{ entries: InboxEntry[]; source: string }> {
  try {
    return { entries: await readInbox(rollupId), source: "chain (posts re-read and checked against the inbox accumulator)" };
  } catch (e) {
    const { loadArchive, verifyArchive } = await import("./archive.ts");
    const archived = loadArchive(rollupId);
    if (!archived) throw e;
    const inbox = await rdk.rest.getInbox(rollupId);
    const r = verifyArchive({ chainId: CHAIN_ID, rollupId }, archived, await chainBatches(rollupId), { sequence: inbox.headSequence, acc: inbox.headAcc });
    return {
      entries: archived,
      source: `archive evidence/inbox/${rollupId}.jsonl (${archived.length} entries; chain posts unavailable: ${(e as Error).message.slice(0, 60)}; checked against ${r.batches} batch data hashes${r.head ? " and the head accumulator" : ""})`,
    };
  }
}

/** The qledger-v1 state after the first `consumed` inbox entries (the parent state of the next batch). */
export async function ledgerAt(rollupId: string, consumed: number): Promise<QledgerLedger> {
  const ledger = new QledgerLedger();
  if (consumed === 0) return ledger;
  const entries = await fetchQledgerEntries(rdk.rest, { chainId: CHAIN_ID, rollupId, from: 0, to: consumed, accFrom: EMPTY_INBOX_ACC });
  executeQledger({ chainId: CHAIN_ID, rollupId }, ledger, entries);
  return ledger;
}

const pqcCache = new Map<string, Uint8Array | undefined>();
/**
 * An account's registered ML-DSA-87 public key (only if its possession was proven). A definite answer is cached; a
 * transport or rate-limit failure throws instead, so a replay never mistakes "could not ask" for "no key" (L13).
 */
// `height`: the key registered at that block (a historical query), for signatures made before a key rotation
// (MsgRotatePQCKey): the registry then returns the new key, and the old signature is judged against the old one.
export async function pqcKey(address: string, height?: number): Promise<Uint8Array | undefined> {
  const id = height === undefined ? address : `${address}@${height}`;
  if (pqcCache.has(id)) return pqcCache.get(id);
  const res = await fetch(`${REST}/qorechain/pqc/v1/account/${address}`, height === undefined ? undefined : { headers: { "x-cosmos-block-height": String(height) } });
  if (res.status === 404) {
    pqcCache.set(id, undefined);
    return undefined;
  }
  if (!res.ok) throw new Error(`PQC key lookup for ${address}${height === undefined ? "" : ` at height ${height}`} failed: HTTP ${res.status}`);
  const j = (await res.json()) as { found?: boolean; account?: { public_key?: string; algorithm_id?: string | number; possession_proven?: string | boolean } };
  const a = j.account;
  const key = a?.public_key && String(a.algorithm_id) === "1" && String(a.possession_proven).toLowerCase() === "true" ? base64ToBytesSafe(a.public_key) : undefined;
  pqcCache.set(id, key);
  return key;
}

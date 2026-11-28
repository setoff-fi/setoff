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
export async function pqcKey(address: string): Promise<Uint8Array | undefined> {
  if (pqcCache.has(address)) return pqcCache.get(address);
  const res = await fetch(`${REST}/qorechain/pqc/v1/account/${address}`);
  if (res.status === 404) {
    pqcCache.set(address, undefined);
    return undefined;
  }
  if (!res.ok) throw new Error(`PQC key lookup for ${address} failed: HTTP ${res.status}`);
  const j = (await res.json()) as { found?: boolean; account?: { public_key?: string; algorithm_id?: string | number; possession_proven?: string | boolean } };
  const a = j.account;
  const key = a?.public_key && String(a.algorithm_id) === "1" && String(a.possession_proven).toLowerCase() === "true" ? base64ToBytesSafe(a.public_key) : undefined;
  pqcCache.set(address, key);
  return key;
}

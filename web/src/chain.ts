// Reads setoff-1 from the public testnet REST. The inbox reader keeps each post's transaction hash and time, and
// checks the entries against the chain's own inbox accumulator before anything is shown.
import {
  EMPTY_INBOX_ACC, QLEDGER_DEPOSIT_POSTER_PREFIX, buildSettlementReceipt, createRdkClient, encodeQledgerDeposit,
  postedDataHash, qledgerAccumulate, verifySettlementReceipt, type AnchorView, type BatchView, type InboxView,
  type ReceiptVerification, type RollupView, type SettlementReceipt,
} from "@qorechain/rdk";
import type { InboxEntry } from "@setoff/core";
import { CHAIN_ID, ROLLUP_ID } from "./config.ts";
import { UPSTREAM, fetchFrom, getJsonFrom, netFetch, type Source } from "./net.ts";
import { hex } from "./format.ts";

export const rdk = createRdkClient({ endpoints: { rest: UPSTREAM }, fetch: netFetch });
/** The rdk client answered from the recording shipped with the page only (a recorded pass). */
const rdkRecorded = createRdkClient({ endpoints: { rest: UPSTREAM }, fetch: fetchFrom("recorded") });
// @qorechain/rdk 0.9.0's searchTxs stops after 50 pages of 100 transactions unless told otherwise; setoff-1's inbox
// passed 5,000 posts on 5 Dec, so every search here lifts the cap.
for (const c of [rdk, rdkRecorded]) {
  const searchTxs = c.rest.searchTxs.bind(c.rest);
  c.rest.searchTxs = (query, opts = {}) => searchTxs(query, { maxPages: 100_000, ...opts });
}
const rdkFor = (source: Source) => (source === "recorded" ? rdkRecorded : rdk);

export interface ChainEntry extends InboxEntry {
  txHash: string;
  time?: string;
  size: number;
}

type Raw = Record<string, unknown> & {
  txhash?: string; height?: string; timestamp?: string;
  events?: { type: string; attributes?: { key: string; value: string }[] }[];
  tx?: { body?: { messages?: Record<string, unknown>[] } };
};

const attrs = (ev: { attributes?: { key: string; value: string }[] }) =>
  Object.fromEntries((ev.attributes ?? []).map((a) => [a.key, a.value]));

function b64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function hexBytes(h: string): Uint8Array {
  const s = h.replace(/^0x/, "");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

let inboxCache: { head: number; entries: ChainEntry[] } | undefined;

/** Every inbox entry of the rollup up to the current head, verified against the chain's accumulator. */
export async function readInbox(inbox?: InboxView, source: Source = "auto"): Promise<ChainEntry[]> {
  const rdk = rdkFor(source);
  const view = inbox ?? (await rdk.rest.getInbox(ROLLUP_ID));
  const head = view.headSequence;
  if (inboxCache && inboxCache.head === head) return inboxCache.entries;
  if (head === 0) return [];
  const bySeq = new Map<number, ChainEntry>();
  const q = (t: string) => `${t}.rollup_id='${ROLLUP_ID}'`;
  for (const tx of (await rdk.rest.searchTxs(q("rdk_data_posted"))) as Raw[]) {
    const msgs = (tx.tx?.body?.messages ?? []).filter((m) => m["@type"] === "/qorechain.rdk.v1.MsgPostRollupData");
    for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_data_posted") continue;
      const a = attrs(ev);
      if (a.rollup_id !== ROLLUP_ID) continue;
      const seq = Number(a.sequence ?? 0);
      if (seq < 1 || seq > head) continue;
      const m = msgs.find((x) => hex(postedDataHash(b64(String(x.data ?? "")))) === a.data_hash && String(x.poster) === a.poster);
      if (!m) throw new Error(`Post ${seq} is in transaction ${tx.txhash} but its bytes do not match the chain's hash.`);
      const payload = b64(String(m.data));
      bySeq.set(seq, { seq: BigInt(seq), height: BigInt(String(tx.height ?? 0)), poster: a.poster, payload, txHash: String(tx.txhash), time: tx.timestamp, size: payload.length });
    }
  }
  for (const tx of (await rdk.rest.searchTxs(q("rdk_rollup_deposit"))) as Raw[]) {
    for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_rollup_deposit") continue;
      const a = attrs(ev);
      if (a.rollup_id !== ROLLUP_ID) continue;
      const seq = Number(a.sequence ?? 0);
      if (seq < 1 || seq > head) continue;
      const payload = encodeQledgerDeposit(hexBytes(a.account), BigInt((a.amount ?? "0").replace(/uqor$/, "")));
      bySeq.set(seq, { seq: BigInt(seq), height: BigInt(String(tx.height ?? 0)), poster: QLEDGER_DEPOSIT_POSTER_PREFIX + a.depositor, payload, txHash: String(tx.txhash), time: tx.timestamp, size: payload.length });
    }
  }
  const entries: ChainEntry[] = [];
  for (let s = 1; s <= head; s++) {
    const e = bySeq.get(s);
    if (!e) throw new Error(`Inbox entry ${s} was not found in the node's transaction index yet. Retrying on the next refresh.`);
    entries.push(e);
  }
  const acc = hex(qledgerAccumulate({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, from: 0, accFrom: EMPTY_INBOX_ACC, entries }));
  if (view.headAcc.replace(/^0x/, "").toLowerCase() !== acc) throw new Error("The entries read back do not match the chain's inbox accumulator.");
  inboxCache = { head, entries };
  return entries;
}

const keyCache = new Map<string, Promise<Uint8Array | undefined>>();
/** An account's registered ML-DSA-87 key, only when its possession was proven. */
export function pqcKey(address: string): Promise<Uint8Array | undefined> {
  return pqcKeyFrom("auto")(address);
}

/** pqcKey for a source: a recorded pass reads the keys the recording holds (a key can rotate, so each source caches apart). */
export function pqcKeyFrom(source: Source): (address: string) => Promise<Uint8Array | undefined> {
  return (address) => {
  const k = `${source}:${address}`;
  if (!keyCache.has(k)) {
    keyCache.set(k, (async () => {
      const res = await getJsonFrom<{ account?: { public_key?: string; algorithm_id?: string | number; possession_proven?: boolean | string } }>(source, `/qorechain/pqc/v1/account/${address}`);
      if (!res.ok) return undefined;
      const a = res.body.account;
      if (!a?.public_key || String(a.algorithm_id) !== "1" || String(a.possession_proven).toLowerCase() !== "true") return undefined;
      return b64(a.public_key);
    })());
    keyCache.get(k)!.catch(() => keyCache.delete(k));
  }
  return keyCache.get(k)!;
  };
}

export interface Snapshot {
  rollup: RollupView;
  inbox: InboxView;
  batches: BatchView[];
  anchors: AnchorView[];
  height: number;
}

export async function readSnapshot(source: Source = "auto"): Promise<Snapshot> {
  const rdk = rdkFor(source);
  const getJson = <T,>(path: string) => getJsonFrom<T>(source, path);
  const [rollup, inbox, batches, anchors, block] = await Promise.all([
    rdk.rest.getRollup(ROLLUP_ID),
    rdk.rest.getInbox(ROLLUP_ID),
    rdk.rest.listBatches(ROLLUP_ID).catch(() => [] as BatchView[]),
    rdk.rest.getAnchors(ROLLUP_ID).catch(() => [] as AnchorView[]),
    getJson<{ block?: { header?: { height?: string } } }>("/cosmos/base/tendermint/v1beta1/blocks/latest").then((r) => r.body),
  ]);
  return { rollup, inbox, batches: [...batches].sort((a, b) => a.batchIndex - b.batchIndex), anchors, height: Number(block.block?.header?.height ?? 0) };
}

export async function receiptFor(batchIndex: number): Promise<SettlementReceipt> {
  return buildSettlementReceipt(rdk, ROLLUP_ID, batchIndex);
}

export async function verifyReceipt(receipt: SettlementReceipt): Promise<ReceiptVerification> {
  return verifySettlementReceipt(receipt, { client: rdk });
}

/** A copy of the receipt with one byte of its ML-DSA-87 signature flipped. */
export function tamper(receipt: SettlementReceipt): SettlementReceipt {
  const sig = receipt.pqcSignature;
  const i = 40;
  const flipped = ((parseInt(sig.slice(i, i + 2), 16) ^ 0x01) & 0xff).toString(16).padStart(2, "0");
  return { ...receipt, pqcSignature: sig.slice(0, i) + flipped + sig.slice(i + 2) };
}

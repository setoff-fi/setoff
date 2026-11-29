// A second inbox reader for any qledger-v1 rollup, independent of the RDK's fetchQledgerEntries:
//
//  - one pass over the node's transaction index (rdk_data_posted and rdk_rollup_deposit events, paged), instead of one
//    full search per 64 entries, so inboxes of thousands of entries can be read;
//  - a post's payload is found ANYWHERE in its transaction, including messages wrapped in authz MsgExec (the RDK reader
//    only looks at top-level MsgPostRollupData, so a wrapped post blinds it): every object with a base64 `data` field is
//    a candidate, and the one whose SHA-256 is the event's data_hash is the payload;
//  - the result is only returned if the inbox accumulator recomputed from it equals the chain's (at the head, or at the
//    last posted-data commitment it still holds).
import { EMPTY_INBOX_ACC, qledgerAccumulate, type QledgerEntry } from "@qorechain/rdk";
import { createHash } from "node:crypto";
import { CHAIN_ID, REST, rdk } from "./chain.ts";
import { sleep } from "./util.ts";

type Attr = { key: string; value: string };
type TxResponse = { txhash: string; height: string; events?: { type: string; attributes: Attr[] }[]; tx?: unknown };

async function search(query: string): Promise<TxResponse[]> {
  const out: TxResponse[] = [];
  for (let page = 1; ; page++) {
    let body: { tx_responses?: TxResponse[] } | undefined;
    for (let attempt = 0; attempt < 12 && !body; attempt++) {
      const r = await fetch(`${REST}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(query)}&page=${page}&limit=100&order_by=ORDER_BY_ASC`).catch(() => undefined);
      if (r?.ok) body = (await r.json()) as { tx_responses?: TxResponse[] };
      else await sleep(Math.min(30_000, 2000 * (attempt + 1))); // the public node rate-limits: back off
    }
    if (!body) throw new Error(`tx search failed for ${query} page ${page}`);
    const txs = body.tx_responses ?? [];
    out.push(...txs);
    if (txs.length < 100) return out;
    await sleep(550); // at most 2 requests a second to the public REST node
  }
}

/** Every base64 `data` string anywhere in a decoded transaction (top-level or nested, e.g. inside MsgExec.msgs). */
function dataFields(x: unknown, out: string[] = []): string[] {
  if (Array.isArray(x)) for (const v of x) dataFields(v, out);
  else if (x && typeof x === "object") {
    for (const [k, v] of Object.entries(x)) {
      if (k === "data" && typeof v === "string") out.push(v);
      else dataFields(v, out);
    }
  }
  return out;
}

const attrs = (a: Attr[]) => Object.fromEntries(a.map((x) => [x.key, x.value]));

/** The whole inbox of `rollupId` up to its head, read in one pass and checked against the chain's accumulator. */
export async function readInboxAnyWrapping(rollupId: string): Promise<{ entries: QledgerEntry[]; wrapped: number }> {
  return readInboxFrom(rollupId, [], EMPTY_INBOX_ACC);
}

/**
 * The entries after `have` (already checked), up to the head: only transactions from the last known height on are
 * searched, and the extended accumulator must equal the chain's head accumulator.
 */
export async function readInboxFrom(rollupId: string, have: QledgerEntry[], accHave: Uint8Array | string): Promise<{ entries: QledgerEntry[]; wrapped: number }> {
  const minHeight = have.length ? Number(have[have.length - 1].height) : 0;
  const since = minHeight ? ` AND tx.height>=${minHeight}` : "";
  // The head first: an active rollup keeps posting while we read, so entries past this head are ignored.
  const inbox = await rdk.rest.getInbox(rollupId);
  const head = Number(inbox.headSequence);
  const bySeq = new Map<number, QledgerEntry>();
  let wrapped = 0;
  for (const tx of await search(`rdk_data_posted.rollup_id='${rollupId}'${since}`)) {
    const topLevel = new Set(
      (((tx.tx as { body?: { messages?: { "@type": string; data?: string }[] } })?.body?.messages) ?? [])
        .filter((m) => m["@type"] === "/qorechain.rdk.v1.MsgPostRollupData" && m.data)
        .map((m) => m.data!),
    );
    const candidates = dataFields(tx.tx);
    for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_data_posted") continue;
      const a = attrs(ev.attributes);
      if (a.rollup_id !== rollupId) continue;
      const hit = candidates.find((d) => createHash("sha256").update(Buffer.from(d, "base64")).digest("hex") === a.data_hash);
      if (!hit) throw new Error(`post ${a.sequence} of ${rollupId}: no payload in ${tx.txhash} hashes to ${a.data_hash}`);
      if (!topLevel.has(hit)) wrapped++;
      bySeq.set(Number(a.sequence), { height: BigInt(tx.height), poster: a.poster, payload: Uint8Array.from(Buffer.from(hit, "base64")) });
    }
  }
  for (const tx of await search(`rdk_rollup_deposit.rollup_id='${rollupId}'${since}`)) {
    for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_rollup_deposit") continue;
      const a = attrs(ev.attributes);
      if (a.rollup_id !== rollupId) continue;
      const amount = BigInt(a.amount.replace(/uqor$/, ""));
      const payload = Buffer.concat([Buffer.from("QLDP"), Buffer.from(a.account, "hex"), Buffer.from(amount.toString(16).padStart(16, "0"), "hex")]);
      bySeq.set(Number(a.sequence), { height: BigInt(tx.height), poster: `deposit:${a.depositor}`, payload: Uint8Array.from(payload) });
    }
  }
  const fresh: QledgerEntry[] = [];
  for (let s = have.length + 1; s <= head; s++) {
    const e = bySeq.get(s);
    if (!e) throw new Error(`entry ${s} of ${rollupId} is not in the node's transaction index`);
    fresh.push(e);
  }
  const entries = have.concat(fresh);
  const env = { chainId: CHAIN_ID, rollupId };
  const acc = Buffer.from(qledgerAccumulate({ ...env, from: have.length, accFrom: accHave, entries: fresh })).toString("hex");
  if (acc !== inbox.headAcc.replace(/^0x/, "").toLowerCase()) throw new Error(`${rollupId}: entries do not match the chain's inbox accumulator`);
  return { entries, wrapped };
}

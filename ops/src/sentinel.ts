// The watchtower's fast path for the money layer. It subscribes to MsgSubmitBatch over the consensus websocket, keeps
// the inbox in memory, re-executes a new batch the moment its block commits, and if the batch is wrong sends the fraud
// proof with a fixed fee (no simulation round-trip), aiming for the very next block.
//
//   tsx src/sentinel.ts
import {
  EMPTY_INBOX_ACC, QledgerLedger, buildQledgerFraudProof, checkQledgerFraud, executeQledger, fetchQledgerEntries,
  qledgerAccumulate, type QledgerEntry,
} from "@qorechain/rdk";
import { createSubscriptionClient } from "@qorechain/sdk";
import { createRdkRegistry } from "@qorechain/rdk";
import { TxRaw, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { bytesToHex } from "@setoff/core";
import { CHAIN_ID, client, connectRole, getJson, rdk } from "./chain.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { log } from "./util.ts";

const env = { chainId: CHAIN_ID, rollupId: ROLLUP_ID };
const wt = await connectRole((process.env.WATCHTOWER_ROLE ?? "watchtower") as "watchtower" | "watchtower-2");
let entries: QledgerEntry[] = [];
let acc: Uint8Array = typeof EMPTY_INBOX_ACC === "string" ? Buffer.from(EMPTY_INBOX_ACC, "hex") : (EMPTY_INBOX_ACC as Uint8Array);

async function extendTo(end: number) {
  if (entries.length >= end) return;
  const more = await fetchQledgerEntries(rdk.rest, { ...env, from: entries.length, to: end, accFrom: acc });
  acc = qledgerAccumulate({ ...env, from: entries.length, accFrom: acc, entries: more });
  entries = entries.concat(more);
}

interface RawBatch { batch_index: string; status: string; inbox_start: string; inbox_end: string; data_hash: string; prev_state_root: string; state_root: string; withdrawals_root: string }

const seen = new Set<string>();
async function check(index: string, t0: number) {
  const raw = (await getJson<{ batch: RawBatch }>(`/qorechain/rdk/v1/batch/${ROLLUP_ID}/${index}`))?.batch;
  if (!raw || raw.status !== "submitted") return;
  const key = `${index}/${raw.state_root}`;
  if (seen.has(key)) return;
  seen.add(key);
  const start = Number(raw.inbox_start), end = Number(raw.inbox_end);
  await extendTo(end);
  const parent = new QledgerLedger();
  executeQledger(env, parent, entries.slice(0, start));
  const accFrom = qledgerAccumulate({ ...env, from: 0, accFrom: EMPTY_INBOX_ACC, entries: entries.slice(0, start) });
  const { proof, honest } = buildQledgerFraudProof(env, parent, accFrom, entries.slice(start, end));
  const claim = { inboxStart: start, inboxEnd: end, dataHash: raw.data_hash, prevStateRoot: raw.prev_state_root, stateRoot: raw.state_root, withdrawalsRoot: raw.withdrawals_root };
  let fraud: boolean;
  try {
    fraud = checkQledgerFraud(env, claim, proof);
  } catch (e) {
    return log(`batch ${index}: undecidable (${(e as Error).message})`);
  }
  if (!fraud) return log(`batch ${index} honest (${Date.now() - t0} ms)`);
  log(`batch ${index} WRONG (${raw.state_root.slice(0, 12)}… vs ${bytesToHex(honest.stateRoot).slice(0, 12)}…), challenging after ${Date.now() - t0} ms`);
  try {
    const res = await wt.rollup.challengeBatch(
      { rollupId: ROLLUP_ID, batchIndex: index, proof },
      { fee: { amount: [{ denom: "uqor", amount: "300000" }], gas: "1500000" } },
    );
    log(`challenge ${res.transactionHash} code ${res.code} at height ${res.height} (${Date.now() - t0} ms after the batch event)`);
  } catch (e) {
    log(`challenge not accepted: ${(e as Error).message.slice(0, 200)}`);
  }
}


// ---- Mempool path: judge a batch before its block commits, so the challenge can land in the same block. ----
// CheckTx does not execute messages, so a challenge for a batch still in the mempool is admitted and, ordered after
// the batch, executes against it in the same block.
const registry = createRdkRegistry();
const SUBMIT = "/qorechain.rdk.v1.MsgSubmitBatch";
const seenMempool = new Set<string>();
const hexOf = (b: Uint8Array) => Buffer.from(b).toString("hex");

async function judgePending(msg: { rollupId: string; batchIndex: bigint | number | string; stateRoot: Uint8Array; prevStateRoot: Uint8Array; dataHash: Uint8Array; withdrawalsRoot: Uint8Array; inboxEnd: bigint | number | string }, t0: number) {
  // The batch starts where the latest batch on chain ends (L17): re-read it rather than trusting a cached position,
  // and let checkQledgerFraud (which recomputes the range commitment) refuse anything inconsistent.
  const latest = await getJson<{ batch?: { inbox_end?: string; status?: string; batch_index?: string } }>(`/qorechain/rdk/v1/latest_batch/${ROLLUP_ID}`);
  const start = latest?.batch && BigInt(latest.batch.batch_index ?? "-1") === BigInt(msg.batchIndex) - 1n ? Number(latest.batch.inbox_end) : Number((await rdk.rest.getInbox(ROLLUP_ID)).consumedSequence);
  const end = Number(msg.inboxEnd);
  await extendTo(end);
  const parent = new QledgerLedger();
  executeQledger(env, parent, entries.slice(0, start));
  const accFrom = qledgerAccumulate({ ...env, from: 0, accFrom: EMPTY_INBOX_ACC, entries: entries.slice(0, start) });
  const { proof, honest } = buildQledgerFraudProof(env, parent, accFrom, entries.slice(start, end));
  const claim = { inboxStart: start, inboxEnd: end, dataHash: msg.dataHash, prevStateRoot: msg.prevStateRoot, stateRoot: msg.stateRoot, withdrawalsRoot: msg.withdrawalsRoot };
  let fraud = false;
  try {
    fraud = checkQledgerFraud(env, claim, proof);
  } catch (e) {
    return log(`mempool batch ${msg.batchIndex}: undecidable (${(e as Error).message})`);
  }
  if (!fraud) return log(`mempool batch ${msg.batchIndex} honest (${Date.now() - t0} ms)`);
  log(`MEMPOOL batch ${msg.batchIndex} WRONG (${hexOf(msg.stateRoot).slice(0, 12)}… vs ${bytesToHex(honest.stateRoot).slice(0, 12)}…): challenging before its block commits (${Date.now() - t0} ms)`);
  try {
    const res = await wt.rollup.challengeBatch(
      { rollupId: ROLLUP_ID, batchIndex: String(msg.batchIndex), proof },
      { fee: { amount: [{ denom: "uqor", amount: "300000" }], gas: "1500000" } },
    );
    log(`challenge ${res.transactionHash} code ${res.code} at height ${res.height}`);
  } catch (e) {
    log(`challenge not accepted: ${(e as Error).message.slice(0, 200)}`);
  }
}

async function pollMempool() {
  for (;;) {
    try {
      const j = (await (await fetch(`${client.network.endpoints.rpc}/unconfirmed_txs?limit=100`)).json()) as { result?: { txs?: string[] | null } };
      for (const b64 of j.result?.txs ?? []) {
        if (seenMempool.has(b64)) continue;
        seenMempool.add(b64);
        const t0 = Date.now();
        const body = TxBody.decode(TxRaw.decode(Buffer.from(b64, "base64")).bodyBytes);
        for (const any of body.messages) {
          if (any.typeUrl !== SUBMIT) continue;
          const msg = registry.decode(any) as Parameters<typeof judgePending>[0];
          if (msg.rollupId !== ROLLUP_ID) continue;
          log(`mempool: MsgSubmitBatch for ${ROLLUP_ID} batch ${msg.batchIndex}`);
          void judgePending(msg, t0).catch((e) => log(`mempool check failed: ${e.message}`));
        }
      }
    } catch {
      // transient RPC error
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

const inbox = await rdk.rest.getInbox(ROLLUP_ID);
await extendTo(inbox.headSequence);
log(`sentinel on ${ROLLUP_ID}: ${entries.length} inbox entries cached; watching the mempool and MsgSubmitBatch`);
void pollMempool();
const sub = await createSubscriptionClient(client.network.endpoints.rpc.replace(/^http/, "ws"));
const str = (x: unknown) => (x instanceof Uint8Array ? new TextDecoder().decode(x) : String(x));
sub.subscribeTx("tm.event='Tx' AND message.action='/qorechain.rdk.v1.MsgSubmitBatch'").subscribe({
  next: (ev) => {
    const t0 = Date.now();
    const events = ((ev.result as { events?: { type: string; attributes: { key: unknown; value: unknown }[] }[] })?.events ?? []);
    for (const e of events) {
      const a = Object.fromEntries(e.attributes.map((x) => [str(x.key), str(x.value)]));
      if (a.rollup_id === ROLLUP_ID && a.batch_index !== undefined) {
        log(`MsgSubmitBatch for ${ROLLUP_ID} batch ${a.batch_index} at height ${ev.height}`);
        void check(a.batch_index, t0).catch((err) => log(`check failed: ${err.message}`));
        break;
      }
    }
  },
  error: (err) => log(`subscription error: ${String(err)}`),
  complete: () => log("subscription closed"),
});

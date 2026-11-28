// The Setoff watchtower as a public good: every qledger-v1 rollup on qorechain-diana, not only setoff-1.
//
//   tsx src/fleet.ts audit     re-execute every batch of every active qledger-v1 rollup from its public inbox and
//                              compare the published state roots; writes evidence/fleet-audit.md
//   tsx src/fleet.ts watch     judge every MsgSubmitBatch of any qledger-v1 rollup from the mempool and challenge a
//                              wrong one before its block commits (same path that won drill 3 on setoff-1)
import { writeFileSync } from "node:fs";
import {
  EMPTY_INBOX_ACC, QledgerLedger, buildQledgerFraudProof, checkQledgerFraud, createRdkRegistry, executeQledger,
  fetchQledgerEntries, qledgerAccumulate, type QledgerEntry,
} from "@qorechain/rdk";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { bytesToHex } from "@setoff/core";
import { readInboxAnyWrapping, readInboxFrom } from "./inbox2.ts";
import { createSubscriptionClient } from "@qorechain/sdk";
import { CHAIN_ID, client, connectRole, getJson, rdk } from "./chain.ts";
import { log, sleep } from "./util.ts";

const MAX_INBOX = Number(process.env.FLEET_MAX_INBOX ?? 100_000); // skip rollups whose public inbox is too long to fetch
interface RawRollup { rollup_id: string; status: string; execution_vm: string; creator: string }
interface RawBatch { batch_index: string; status: string; inbox_start: string; inbox_end: string; data_hash: string; prev_state_root: string; state_root: string; withdrawals_root: string }

async function qledgerRollups(): Promise<RawRollup[]> {
  const j = await getJson<{ rollups: RawRollup[] }>(`/qorechain/rdk/v1/rollups?pagination.limit=200`);
  return (j?.rollups ?? []).filter((r) => r.execution_vm === "qledger-v1" && r.status === "active");
}

export class RollupCache {
  entries: QledgerEntry[] = [];
  /** The inbox position the chain has consumed (the next batch starts here), kept current from block events. */
  consumed?: number;
  acc: Uint8Array | string = EMPTY_INBOX_ACC;
  constructor(readonly id: string) {}
  get env() {
    return { chainId: CHAIN_ID, rollupId: this.id };
  }
  private queue: Promise<void> = Promise.resolve();
  /** Serialized per rollup: the preload and mempool-triggered reads must not interleave on the same cache. */
  extendTo(end: number): Promise<void> {
    const run = this.queue.then(() => this.extendNow(end));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async extendNow(end: number) {
    if (this.entries.length >= end) return;
    // The second reader, incremental: only transactions since the last known height, posts found even when wrapped in
    // another message, the whole range checked against the chain's head accumulator (ops/src/inbox2.ts).
    const { entries } = await readInboxFrom(this.id, this.entries, this.acc);
    this.acc = qledgerAccumulate({ ...this.env, from: this.entries.length, accFrom: this.acc, entries: entries.slice(this.entries.length) });
    this.entries = entries;
  }
  /** true = fraud (with the proof), false = honest. Throws when undecidable. */
  /** The ledger and accumulator after the first `at` entries, kept so judging the next batch replays only new entries. */
  private prefix = { at: 0, ledger: new QledgerLedger(), acc: EMPTY_INBOX_ACC as Uint8Array | string };
  private stateAt(at: number) {
    if (at < this.prefix.at) this.prefix = { at: 0, ledger: new QledgerLedger(), acc: EMPTY_INBOX_ACC };
    const more = this.entries.slice(this.prefix.at, at);
    if (more.length) {
      executeQledger(this.env, this.prefix.ledger, more);
      this.prefix.acc = qledgerAccumulate({ ...this.env, from: this.prefix.at, accFrom: this.prefix.acc, entries: more });
      this.prefix.at = at;
    }
    return { ledger: this.prefix.ledger.clone(), acc: this.prefix.acc };
  }
  judge(claim: { inboxStart: number; inboxEnd: number; dataHash: string | Uint8Array; prevStateRoot: string | Uint8Array; stateRoot: string | Uint8Array; withdrawalsRoot: string | Uint8Array }) {
    const { ledger: parent, acc: accFrom } = this.stateAt(claim.inboxStart);
    const { proof, honest } = buildQledgerFraudProof(this.env, parent, accFrom, this.entries.slice(claim.inboxStart, claim.inboxEnd));
    return { fraud: checkQledgerFraud(this.env, claim, proof), proof, honest };
  }
}

async function audit() {
  const rows: string[] = [];
  const incomplete: string[] = [];
  let total = 0, matched = 0;
  for (const r of await qledgerRollups()) {
    let inbox: Awaited<ReturnType<typeof rdk.rest.getInbox>> | undefined;
    for (let attempt = 0; attempt < 8 && !inbox; attempt++) {
      inbox = await rdk.rest.getInbox(r.rollup_id).catch(() => undefined);
      if (!inbox) await sleep(3000 * (attempt + 1));
    }
    if (!inbox) {
      incomplete.push(r.rollup_id);
      rows.push(`| \`${r.rollup_id}\` | ? | ? | not read (the node did not answer) |`);
      continue;
    }
    if (inbox.headSequence > MAX_INBOX) {
      rows.push(`| \`${r.rollup_id}\` | ${inbox.headSequence} | — | skipped (inbox longer than ${MAX_INBOX}) |`);
      continue;
    }
    const batches: RawBatch[] = [];
    for (let start = 0; ; ) {
      const page = await getJson<{ batches: RawBatch[]; next_index: string }>(`/qorechain/rdk/v1/batches/${r.rollup_id}?start_index=${start}`);
      if (!page?.batches.length) break;
      batches.push(...page.batches);
      const next = Number(page.next_index);
      if (!next || next <= start) break;
      start = next;
    }
    let ok = 0, bad = 0, skipped = 0, why = "", wrappedNote = "";
    try {
      // One pass, payloads found even inside authz MsgExec, checked against the chain's accumulator (ops/src/inbox2.ts).
      const { entries, wrapped } = await readInboxAnyWrapping(r.rollup_id);
      if (wrapped) wrappedNote = ` (${wrapped} posts wrapped in other messages, read by the second reader)`;
      const env = { chainId: CHAIN_ID, rollupId: r.rollup_id };
      // Re-execute incrementally: the ledger after each batch is the parent of the next.
      const sorted = [...batches].sort((x, y) => Number(x.inbox_start) - Number(y.inbox_start));
      const ledger = new QledgerLedger();
      let done = 0;
      for (const b of sorted) {
        if (Number(b.inbox_start) !== done) {
          executeQledger(env, ledger, entries.slice(done, Number(b.inbox_start)));
          done = Number(b.inbox_start);
        }
        const res = executeQledger(env, ledger, entries.slice(done, Number(b.inbox_end)));
        done = Number(b.inbox_end);
        if (bytesToHex(res.stateRoot) === b.state_root) ok++;
        else bad++;
      }
    } catch (e) {
      skipped = batches.length - ok - bad;
      if (/tx search failed|HTTP|fetch failed/.test((e as Error).message)) incomplete.push(r.rollup_id);
      why = (e as Error).message.replace(/ in transaction [0-9A-F]+/, "").slice(0, 90);
      log(`${r.rollup_id}: ${(e as Error).message.slice(0, 120)}`);
    }
    total += ok + bad;
    matched += ok;
    rows.push(`| \`${r.rollup_id}\` | ${inbox.headSequence} | ${batches.length} | ${ok} reproduced${bad ? `, **${bad} differ**` : ""}${skipped ? `, ${skipped} not checked (${why})` : ""}${wrappedNote} |`);
    log(`${r.rollup_id}: ${ok}/${batches.length} batches reproduced`);
    await sleep(500);
  }
  const md = `# Every qledger-v1 rollup on qorechain-diana, re-executed by the Setoff watchtower\n\n` +
    `\`npm run fleet -- audit\` (${new Date().toISOString().slice(0, 16)} UTC): the public inbox of each active qledger-v1 rollup is fetched, checked against the chain's inbox accumulator, and every batch the chain still holds is re-executed from it; the state root must equal the one the batch published. Read-only: nothing is sent.\n\n` +
    `**${matched} of ${total} batches reproduced** across the rollups below.\n\n| Rollup | Inbox entries | Batches | Result |\n|---|---|---|---|\n${rows.join("\n")}\n`;
  // A partial run (the node refused some reads) never replaces the evidence file.
  const out = incomplete.length ? "/tmp/fleet-audit.partial.md" : new URL("../../evidence/fleet-audit.md", import.meta.url);
  writeFileSync(out, md);
  if (incomplete.length) log(`incomplete (${incomplete.join(", ")}): written to /tmp/fleet-audit.partial.md, evidence untouched`);
  console.log(md);
}

async function watch() {
  const wt = await connectRole("watchtower");
  const caches = new Map<string, RollupCache>();
  const registry = createRdkRegistry();
  const seen = new Set<string>();
  for (const r of await qledgerRollups()) caches.set(r.rollup_id, new RollupCache(r.rollup_id));
  log(`fleet: watching the mempool for ${caches.size} qledger-v1 rollups`);
  // Keep every cache current as posts land (consensus websocket), so a batch seen in the mempool is judged at once
  // instead of waiting for a transaction-index read.
  {
    const sub = await createSubscriptionClient(client.network.endpoints.rpc.replace(/^http/, "ws"));
    const str = (x: unknown) => (x instanceof Uint8Array ? new TextDecoder().decode(x) : String(x));
    for (const q of ["tm.event='Tx' AND rdk_data_posted.rollup_id EXISTS", "tm.event='Tx' AND rdk_rollup_deposit.rollup_id EXISTS", "tm.event='Tx' AND rdk_inbox_consumed.rollup_id EXISTS", "tm.event='Tx' AND rdk_inbox_rolled_back.rollup_id EXISTS"]) {
      sub.subscribeTx(q).subscribe({
        next: (ev) => {
          const events = ((ev.result as { events?: { type: string; attributes: { key: unknown; value: unknown }[] }[] })?.events ?? []);
          for (const e of events) {
            const a = Object.fromEntries(e.attributes.map((x) => [str(x.key), str(x.value)]));
            const c = caches.get(a.rollup_id);
            if (c && e.type === "rdk_inbox_consumed" && a.inbox_end) c.consumed = Number(a.inbox_end);
            if (c && e.type === "rdk_inbox_rolled_back") c.consumed = undefined; // re-read from the chain next time
            if (e.type !== "rdk_data_posted" && e.type !== "rdk_rollup_deposit") continue;
            if (c && a.sequence) void c.extendTo(Number(a.sequence)).catch(() => undefined);
          }
        },
        error: (err) => log(`fleet subscription error: ${String(err)}`),
      });
    }
  }
  // Preload every inbox (the largest takes minutes to read once), so the first forged batch is judged in milliseconds.
  void (async () => {
    for (const c of caches.values()) {
      const head = Number((await rdk.rest.getInbox(c.id).catch(() => undefined))?.headSequence ?? 0);
      await c.extendTo(head).catch((e) => log(`${c.id}: preload failed (${(e as Error).message.slice(0, 80)})`));
      log(`${c.id}: ${c.entries.length} inbox entries preloaded`);
      c.consumed = Number((await rdk.rest.getInbox(c.id).catch(() => undefined))?.consumedSequence ?? NaN) || undefined;
    }
  })();
  for (;;) {
    try {
      const j = (await (await fetch(`${client.network.endpoints.rpc}/unconfirmed_txs?limit=100`)).json()) as { result?: { txs?: string[] | null } };
      for (const b64 of j.result?.txs ?? []) {
        if (seen.has(b64)) continue;
        seen.add(b64);
        const body = TxBody.decode(TxRaw.decode(Buffer.from(b64, "base64")).bodyBytes);
        for (const any of body.messages) {
          if (any.typeUrl !== "/qorechain.rdk.v1.MsgSubmitBatch") continue;
          const m = registry.decode(any) as { rollupId: string; batchIndex: bigint; stateRoot: Uint8Array; prevStateRoot: Uint8Array; dataHash: Uint8Array; withdrawalsRoot: Uint8Array; inboxEnd: bigint };
          const cache = caches.get(m.rollupId);
          if (!cache) continue;
          void (async () => {
            const t0 = Date.now();
            // The batch starts where the chain's inbox was consumed: from block events when known, else one REST read.
            const inboxStart = cache.consumed ?? Number((await rdk.rest.getInbox(m.rollupId)).consumedSequence);
            if (Number(m.inboxEnd) > MAX_INBOX) return log(`${m.rollupId} batch ${m.batchIndex}: inbox too long, not judged`);
            const warm = cache.entries.length >= Number(m.inboxEnd);
            await cache.extendTo(Number(m.inboxEnd));
            const claim = { inboxStart, inboxEnd: Number(m.inboxEnd), dataHash: m.dataHash, prevStateRoot: m.prevStateRoot, stateRoot: m.stateRoot, withdrawalsRoot: m.withdrawalsRoot };
            const { fraud, proof } = cache.judge(claim);
            if (!fraud) return log(`${m.rollupId} batch ${m.batchIndex}: honest (${Date.now() - t0} ms${warm ? ", cache already current" : ""})`);
            log(`${m.rollupId} batch ${m.batchIndex}: WRONG, challenging from the mempool (${Date.now() - t0} ms)`);
            const res = await wt.rollup.challengeBatch({ rollupId: m.rollupId, batchIndex: String(m.batchIndex), proof }, { fee: { amount: [{ denom: "uqor", amount: "300000" }], gas: "1500000" } });
            log(`${m.rollupId}: challenge ${res.transactionHash} code ${res.code} height ${res.height}`);
          })().catch((e) => log(`${m.rollupId} batch ${m.batchIndex}: ${(e as Error).message.slice(0, 160)}`));
        }
      }
    } catch {
      // transient RPC error
    }
    await sleep(250);
  }
}

const cmd = process.argv[2];
if (cmd === "audit") await audit();
else if (cmd === "watch") await watch();
else console.error("usage: fleet.ts audit | watch");

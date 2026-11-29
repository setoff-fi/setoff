// The Setoff watchtower as a public good: every qledger-v1 rollup on qorechain-diana, not only setoff-1.
//
//   tsx src/fleet.ts audit     re-execute every batch of every active qledger-v1 rollup from its public inbox and
//                              compare the published state roots; writes evidence/fleet-audit.md
//   tsx src/fleet.ts watch     judge every MsgSubmitBatch of every optimistic rollup from the mempool and race to
//                              challenge a wrong one (ops/src/race.ts: a same-block challenge priced just below the
//                              batch, and a next-block one signed in advance and sent the instant the batch commits);
//                              every 10 minutes, re-execute each rollup's batches still in their challenge window and
//                              compare the anchors on chain with the ones seen committed (equivocation)
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import {
  EMPTY_INBOX_ACC, QledgerLedger, anchorSignBytesForBatch, batchTransitionRoot, buildQledgerFraudProof, challengeBatchMsg,
  checkQledgerFraud, createRdkRegistry, executeQledger, fraudProof, qledgerAccumulate, type QledgerEntry,
} from "@qorechain/rdk";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { bytesToHex } from "@setoff/core";
import { readInboxAnyWrapping, readInboxFrom } from "./inbox2.ts";
import { createSubscriptionClient, pqcVerify } from "@qorechain/sdk";
import { CHAIN_ID, client, getJson, rdk } from "./chain.ts";
import { pqcKey } from "./inbox.ts";
import { mnemonicFile } from "./keys.ts";
import { Challenger, HIGH_GAS_PRICE, RPCS, feeOf, priceBelow, warmBroadcast, blockFeed, challengeGas, txHash, type CommittedBlock, type Signed } from "./race.ts";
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
  const all = (await getJson<{ rollups: (RawRollup & { settlement_mode?: string })[] }>(`/qorechain/rdk/v1/rollups?pagination.limit=200`))?.rollups ?? [];
  const others = all.filter((r) => !(r.execution_vm === "qledger-v1" && r.status === "active"));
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
      await sleep(500);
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
    `**${matched} of ${total} batches reproduced** across the rollups below.\n\n| Rollup | Inbox entries | Batches | Result |\n|---|---|---|---|\n${rows.join("\n")}\n` +
    (others.length ? `\nNot re-executed: ${others.map((r) => `\`${r.rollup_id}\` (${r.status}, ${r.settlement_mode}${r.execution_vm ? `, ${r.execution_vm}` : ", no chain-executed VM"})`).join(", ")}. A zk rollup's batches are verified by their proof when submitted, so there is nothing to challenge; an optimistic rollup without a chain-executed VM is judged by the chain's canonical transition root rule in \`fleet.ts watch\`.\n` : "") +
    `\nThis audit is a one-off replay. The live watcher (\`npm run fleet -- watch\`) judges every new batch from the mempool, re-executes every batch still in its challenge window every 10 minutes and checks anchors for equivocation; its races are in [fleet-races.md](fleet-races.md).\n`;
  // A partial run (the node refused some reads) never replaces the evidence file.
  const out = incomplete.length ? "/tmp/fleet-audit.partial.md" : new URL("../../evidence/fleet-audit.md", import.meta.url);
  writeFileSync(out, md);
  if (incomplete.length) log(`incomplete (${incomplete.join(", ")}): written to /tmp/fleet-audit.partial.md, evidence untouched`);
  console.log(md);
}

// ---- watch: judge every batch from the mempool and race to challenge a wrong one (ops/src/race.ts) ----

const ms = () => new Date().toISOString().slice(11, 23);
const say = (s: string) => console.log(ms(), s);
const STATE = `${homedir()}/.config/setoff`;
const RACES = process.env.FLEET_RACES ?? "/tmp/setoff-fleet-races.jsonl";
const ANCHORS = `${STATE}/fleet-anchors.json`;
const EQUIVOCATIONS = `${STATE}/fleet-equivocations.jsonl`;

type SubmitMsg = { sequencer?: string; rollupId: string; batchIndex: bigint; stateRoot: Uint8Array; prevStateRoot: Uint8Array; dataHash: Uint8Array; withdrawalsRoot: Uint8Array; inboxEnd: bigint; txCount?: bigint; anchorSignature?: Uint8Array; validatorSetHash?: Uint8Array };
type ChallengeMsg = { challenger: string; rollupId: string; batchIndex: bigint };

/** The challengers: two keys of our own (src/keys.ts), the shared-seed watchtowers only if those seeds are missing. */
async function openChallengers(): Promise<[Challenger, Challenger]> {
  const own = existsSync(mnemonicFile("watchtower-fleet")) && existsSync(mnemonicFile("watchtower-fleet-2"));
  const [a, b] = own ? (["watchtower-fleet", "watchtower-fleet-2"] as const) : (["watchtower", "watchtower-2"] as const);
  return [await Challenger.open(a), await Challenger.open(b)];
}

interface Race {
  rollupId: string;
  batchIndex: string;
  batchTx: string;
  seenAt: number;
  judgedMs: number;
  proof: Uint8Array;
  same?: { tx: string; price: number; code: number; log: string };
  held: Signed;
  next?: { tx: string; price: number; code: number; log: string; sentAfterCommitMs: number };
  batchHeight?: number;
  batchCommittedAt?: number;
  done?: boolean;
}

async function watch() {
  const [keyA, keyB] = await openChallengers();
  warmBroadcast();
  say(`fleet: challengers ${keyA.role} ${keyA.address} (seq ${keyA.sequence}), ${keyB.role} ${keyB.address} (seq ${keyB.sequence}); gas price ${HIGH_GAS_PRICE} uqor for the next-block challenge; RPC ${RPCS.join(", ")}`);
  const caches = new Map<string, RollupCache>();
  const vms = new Map<string, string>();
  const registry = createRdkRegistry();
  const seen = new Set<string>();
  const races = new Map<string, Race>(); // by the batch's tx hash
  const anchors = new AnchorBook();

  const preload = async (c: RollupCache) => {
    const head = Number((await rdk.rest.getInbox(c.id).catch(() => undefined))?.headSequence ?? 0);
    if (head > MAX_INBOX) return say(`${c.id}: inbox of ${head} entries, not preloaded`);
    await c.extendTo(head).catch((e) => say(`${c.id}: preload failed (${(e as Error).message.slice(0, 80)})`));
    c.consumed = Number((await rdk.rest.getInbox(c.id).catch(() => undefined))?.consumedSequence ?? NaN) || undefined;
    say(`${c.id}: ${c.entries.length} inbox entries preloaded`);
  };
  const refreshRollups = async () => {
    const added: RollupCache[] = [];
    for (const r of await watchedRollups()) {
      vms.set(r.rollup_id, r.execution_vm);
      if (!caches.has(r.rollup_id)) {
        const c = new RollupCache(r.rollup_id);
        caches.set(r.rollup_id, c);
        added.push(c);
      }
    }
    return added;
  };
  const first = await refreshRollups();
  say(`fleet: watching the mempool and every new block for ${caches.size} optimistic rollups (${[...new Set(vms.values())].map((v) => v || "custom").join(", ")})`);

  const record = (race: Race, extra: Record<string, unknown>) => {
    const row = { at: new Date().toISOString(), rollup: race.rollupId, batch: race.batchIndex, batchTx: race.batchTx, batchHeight: race.batchHeight, judgedMs: race.judgedMs, sameBlock: race.same, nextBlock: race.next ? { ...race.next } : undefined, ...extra };
    appendFileSync(RACES, JSON.stringify(row) + "\n");
  };

  /** A wrong batch seen in the mempool: the same-block challenge goes now, the next-block one is signed and held. */
  const startRace = async (rollupId: string, batchIndex: string, batchTx: string, batchBytes: Uint8Array, proof: Uint8Array, seenAt: number, judgedMs: number) => {
    // A drill meant for another watcher of ours (watchtower-ci): ~/.config/setoff/fleet-stand-down lists rollups whose
    // wrong batches are judged and logged here but left to it.
    const standDown = existsSync(`${STATE}/fleet-stand-down`) ? readFileSync(`${STATE}/fleet-stand-down`, "utf8").split(/\s+/) : [];
    if (standDown.includes(rollupId)) return say(`${rollupId} batch ${batchIndex}: wrong, but standing down for this rollup (fleet-stand-down)`);
    const { fee: bFee, gas: bGas } = await feeOf(batchBytes);
    const gas = challengeGas(proof.length);
    const below = bGas ? priceBelow(bFee, bGas, gas) : undefined;
    const held = await keyB.signChallenge(rollupId, batchIndex, proof, HIGH_GAS_PRICE);
    const race: Race = { rollupId, batchIndex, batchTx, seenAt, judgedMs, proof, held };
    races.set(batchTx, race);
    if (below !== undefined) {
      const t = await keyA.signChallenge(rollupId, batchIndex, proof, below);
      const r = await keyA.send(t);
      race.same = { tx: t.hash, price: below, code: r.code, log: r.log.slice(0, 120) };
      say(`${rollupId} batch ${batchIndex}: same-block challenge ${t.hash.slice(0, 16)} at ${below.toFixed(7)} uqor/gas (batch pays ${(bFee / bGas).toFixed(7)}), CheckTx ${r.code} in ${r.ms} ms; next-block challenge ${held.hash.slice(0, 16)} signed and held (${Date.now() - seenAt} ms after the mempool read)`);
    } else say(`${rollupId} batch ${batchIndex}: the batch pays the minimum price, no same-block challenge; next-block challenge signed and held`);
  };

  /** The block that commits a raced batch: if the same-block challenge did not win there, release the held one. */
  const onCommitted = async (race: Race, blk: CommittedBlock, batchCode: number) => {
    race.batchHeight = blk.height;
    race.batchCommittedAt = blk.seenAt;
    if (batchCode !== 0) {
      race.done = true;
      return say(`${race.rollupId} batch ${race.batchIndex}: the batch itself failed (code ${batchCode}), nothing to challenge`);
    }
    const sameWon = race.same && blk.txs.find((t) => t.hash === race.same!.tx)?.code === 0;
    if (sameWon) return; // the winner is recorded by the block scan below
    const t0 = Date.now();
    const { tx, res } = await keyB.sendFresh(race.held, () => [challengeBatchMsg({ challenger: keyB.address, rollupId: race.rollupId, batchIndex: race.batchIndex, proof: race.proof })]);
    race.next = { tx: tx.hash, price: tx.price, code: res.code, log: res.log.slice(0, 120), sentAfterCommitMs: Date.now() - blk.seenAt };
    say(`${race.rollupId} batch ${race.batchIndex}: committed at ${blk.height}; next-block challenge ${tx.hash.slice(0, 16)} sent ${t0 - blk.seenAt} ms after the NewBlock event, CheckTx ${res.code} (${res.ms} ms)`);
  };

  /** Judges one MsgSubmitBatch. Returns the fraud proof when the batch is wrong. */
  type Verdict = { wrong: boolean; proof?: Uint8Array; why: string };
  /** `committed`: the batch is already in a block, so the cached consumed position may already be past it. */
  const judgeMsg = async (m: SubmitMsg, committed = false): Promise<Verdict | undefined> => {
    const cache = caches.get(m.rollupId);
    if (!cache) return undefined;
    const vm = vms.get(m.rollupId) ?? "qledger-v1";
    if (vm !== "qledger-v1") {
      const v = await judgeCanonical(m);
      return v;
    }
    const inboxStart = committed
      ? Number((await getJson<{ batch?: RawBatch }>(`/qorechain/rdk/v1/batch/${m.rollupId}/${m.batchIndex}`))?.batch?.inbox_start ?? NaN)
      : cache.consumed ?? Number((await rdk.rest.getInbox(m.rollupId)).consumedSequence);
    if (!Number.isFinite(inboxStart)) return { wrong: false, why: "batch start unknown, not judged" };
    if (Number(m.inboxEnd) > MAX_INBOX) return { wrong: false, why: "inbox too long, not judged" };
    const warm = cache.entries.length >= Number(m.inboxEnd);
    await cache.extendTo(Number(m.inboxEnd));
    const claimFrom = (start: number) => ({ inboxStart: start, inboxEnd: Number(m.inboxEnd), dataHash: m.dataHash, prevStateRoot: m.prevStateRoot, stateRoot: m.stateRoot, withdrawalsRoot: m.withdrawalsRoot });
    let verdict;
    try {
      verdict = cache.judge(claimFrom(inboxStart));
    } catch (e) {
      // A stale start (events of one block arrive on separate subscriptions, in any order, so after a rollback the
      // cached position can be the rolled-back batch's end): re-read where the chain's inbox was consumed, once.
      if (committed) throw e;
      const fresh = Number((await rdk.rest.getInbox(m.rollupId)).consumedSequence);
      cache.consumed = fresh;
      if (fresh === inboxStart) throw e;
      verdict = cache.judge(claimFrom(fresh));
    }
    const { fraud, proof } = verdict;
    return { wrong: fraud, proof: fraud ? proof : undefined, why: warm ? "cache already current" : "inbox read" };
  };

  // Committed blocks: release held challenges, judge batches the mempool read missed, record winners and anchors.
  const tail: CommittedBlock[] = [];
  blockFeed((blk) => {
    tail.push(blk);
    if (tail.length > 20) tail.shift();
    for (const t of blk.txs) {
      const race = races.get(t.hash);
      if (race && race.batchHeight === undefined) void onCommitted(race, blk, t.code).catch((e) => say(`race ${race.rollupId}/${race.batchIndex}: ${(e as Error).message.slice(0, 160)}`));
    }
    void (async () => {
      for (const t of blk.txs) {
        let body;
        try {
          body = TxBody.decode(TxRaw.decode(t.bytes).bodyBytes);
        } catch {
          continue;
        }
        for (const any of body.messages) {
          if (any.typeUrl === "/qorechain.rdk.v1.MsgSubmitBatch" && t.code === 0) {
            const m = registry.decode(any) as SubmitMsg;
            anchors.observe(m, t.hash, blk.height);
            // Missed by the mempool read (included within one poll): judge now and send the next-block challenge.
            if (!races.has(t.hash) && !seen.has(Buffer.from(t.bytes).toString("base64")) && caches.has(m.rollupId)) {
              seen.add(Buffer.from(t.bytes).toString("base64"));
              const t0 = Date.now();
              const v: Verdict | undefined = await judgeMsg(m, true).catch((e) => ({ wrong: false, why: `undecidable: ${(e as Error).message.slice(0, 80)}` }));
              if (!v) continue;
              if (!v.wrong) {
                say(`${m.rollupId} batch ${m.batchIndex}: honest (${Date.now() - t0} ms, judged from block ${blk.height}, ${v.why})`);
                continue;
              }
              say(`${m.rollupId} batch ${m.batchIndex}: WRONG, seen first in block ${blk.height}`);
              await startRace(m.rollupId, String(m.batchIndex), t.hash, t.bytes, v.proof!, t0, Date.now() - t0);
              const race = races.get(t.hash);
              if (!race) continue;
              race.same = undefined;
              await onCommitted(race, blk, 0);
            }
          }
          if (any.typeUrl === "/qorechain.rdk.v1.MsgChallengeBatch") {
            const c = registry.decode(any) as ChallengeMsg;
            for (const race of races.values()) {
              if (race.done || race.rollupId !== c.rollupId || race.batchIndex !== String(c.batchIndex) || race.batchHeight === undefined) continue;
              const ours = [race.same?.tx, race.next?.tx].includes(t.hash);
              if (ours) say(`${race.rollupId} batch ${race.batchIndex}: our challenge ${t.hash.slice(0, 16)} in block ${blk.height} (index ${blk.txs.indexOf(t)}), code ${t.code}${t.code ? `: ${t.log.slice(0, 100)}` : ""}`);
              if (t.code !== 0) continue;
              race.done = true;
              const latency = blk.seenAt - (race.batchCommittedAt ?? blk.seenAt);
              say(`${race.rollupId} batch ${race.batchIndex}: WON by ${ours ? `us (${c.challenger})` : `another watcher (${c.challenger})`} in block ${blk.height}, ${blk.height - race.batchHeight} block(s) after the batch, ${latency} ms after its commit`);
              record(race, { winner: c.challenger, ours, winnerTx: t.hash, winnerHeight: blk.height, winnerIndex: blk.txs.indexOf(t), blocksAfterBatch: blk.height - race.batchHeight, msAfterBatchCommit: latency });
            }
          }
        }
      }
    })().catch((e) => say(`block ${blk.height}: ${(e as Error).message.slice(0, 120)}`));
  });

  // Keep every cache current as posts land (consensus websocket), so a batch seen in the mempool is judged at once.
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
            if (e.type === "rdk_inbox_rolled_back") {
              if (c) c.consumed = a.consumed_sequence ? Number(a.consumed_sequence) : undefined;
              anchors.rolledBack(a.rollup_id, Number(ev.height));
            }
            if (e.type !== "rdk_data_posted" && e.type !== "rdk_rollup_deposit") continue;
            if (c && a.sequence) void c.extendTo(Number(a.sequence)).catch(() => undefined);
          }
        },
        error: (err) => say(`fleet subscription error: ${String(err)}`),
      });
    }
  }

  // Preload every inbox, then scan each rollup's batches still in their challenge window, then repeat the scan and
  // pick up new rollups every 10 minutes.
  void (async () => {
    // Smallest inboxes first: a rollup of a few hundred entries is ready in a second, the 26,000-entry one last.
    const heads = new Map<string, number>();
    for (const c of first) {
      heads.set(c.id, Number((await rdk.rest.getInbox(c.id).catch(() => undefined))?.headSequence ?? 0));
      await sleep(500);
    }
    for (const c of [...first].sort((x, y) => heads.get(x.id)! - heads.get(y.id)!)) await preload(c);
    for (;;) {
      await scanWindows(caches, vms, async (rollupId, index, proof) => {
        const t = await keyB.signChallenge(rollupId, index, proof, HIGH_GAS_PRICE);
        const r = await keyB.send(t);
        say(`${rollupId} batch ${index}: history scan challenge ${t.hash} CheckTx ${r.code} ${r.log.slice(0, 100)}`);
        appendFileSync(RACES, JSON.stringify({ at: new Date().toISOString(), rollup: rollupId, batch: index, kind: "history-scan", tx: t.hash, code: r.code }) + "\n");
      }).catch((e) => say(`scan: ${(e as Error).message.slice(0, 120)}`));
      await anchors.checkChain([...caches.keys()]).catch((e) => say(`anchor check: ${(e as Error).message.slice(0, 120)}`));
      await sleep(10 * 60_000);
      for (const c of await refreshRollups().catch(() => [] as RollupCache[])) {
        say(`fleet: new rollup ${c.id}`);
        await preload(c);
      }
    }
  })();

  // The mempool, every 200 ms (RPC, not REST).
  for (;;) {
    try {
      const j = (await (await fetch(`${RPCS[0]}/unconfirmed_txs?limit=100`)).json()) as { result?: { txs?: string[] | null } };
      for (const b64 of j.result?.txs ?? []) {
        if (seen.has(b64)) continue;
        seen.add(b64);
        const seenAt = Date.now();
        const bytes = Buffer.from(b64, "base64");
        const body = TxBody.decode(TxRaw.decode(bytes).bodyBytes);
        for (const any of body.messages) {
          if (any.typeUrl !== "/qorechain.rdk.v1.MsgSubmitBatch") continue;
          const m = registry.decode(any) as SubmitMsg;
          if (!caches.has(m.rollupId)) continue;
          void (async () => {
            const v = await judgeMsg(m);
            if (!v) return;
            if (!v.wrong) return say(`${m.rollupId} batch ${m.batchIndex}: honest (${Date.now() - seenAt} ms, ${v.why})`);
            say(`${m.rollupId} batch ${m.batchIndex}: WRONG in the mempool (${Date.now() - seenAt} ms)`);
            await startRace(m.rollupId, String(m.batchIndex), txHash(bytes), bytes, v.proof!, seenAt, Date.now() - seenAt);
            // The block may have committed while we were signing.
            const blk = tail.find((b) => b.txs.some((t) => t.hash === txHash(bytes)));
            const race = races.get(txHash(bytes));
            if (blk && race && race.batchHeight === undefined) await onCommitted(race, blk, blk.txs.find((t) => t.hash === txHash(bytes))!.code);
          })().catch((e) => say(`${m.rollupId} batch ${m.batchIndex}: ${(e as Error).message.slice(0, 160)}`));
        }
      }
      if (seen.size > 50_000) seen.clear();
    } catch {
      // transient RPC error
    }
    await sleep(200);
  }
}

/** Active optimistic rollups (zk batches are proven at submission and cannot be challenged). */
export async function watchedRollups(): Promise<RawRollup[]> {
  const j = await getJson<{ rollups: (RawRollup & { settlement_mode?: string })[] }>(`/qorechain/rdk/v1/rollups?pagination.limit=200`);
  const only = process.env.FLEET_ONLY?.split(",");
  return (j?.rollups ?? []).filter((r) => r.status === "active" && r.settlement_mode === "optimistic" && (r.execution_vm === "qledger-v1" || r.execution_vm === "") && (!only || only.includes(r.rollup_id)));
}

/**
 * A rollup without a chain-executed VM: the chain's rule is that the published state root equals the canonical
 * transition root (ops/node_modules/@qorechain/rdk, `transitionRootValidator`). Its operator may publish roots of its
 * own VM instead, which the rule calls wrong but which are not a fault of theirs, so such a batch is only challenged
 * when that rollup's recent batches all followed the rule (it evidently uses it) and this one does not.
 */
const canonicalHabit = new Map<string, boolean>();
async function judgeCanonical(m: SubmitMsg): Promise<{ wrong: boolean; proof?: Uint8Array; why: string }> {
  const expected = batchTransitionRoot({ prevStateRoot: m.prevStateRoot, dataHash: m.dataHash, txCount: m.txCount ?? 0n, chainId: CHAIN_ID, rollupId: m.rollupId, withdrawalsRoot: m.withdrawalsRoot }, "v2");
  if (bytesToHex(expected) === bytesToHex(m.stateRoot)) return { wrong: false, why: "canonical transition root" };
  if (!canonicalHabit.has(m.rollupId)) {
    const page = await getJson<{ batches: RawBatch[] }>(`/qorechain/rdk/v1/batches/${m.rollupId}?start_index=${Math.max(0, Number(m.batchIndex) - 10)}`);
    const recent = (page?.batches ?? []).filter((b) => b.status === "finalized");
    const tx = (b: RawBatch & { tx_count?: string }) => batchTransitionRoot({ prevStateRoot: b.prev_state_root, dataHash: b.data_hash, txCount: BigInt(b.tx_count ?? 0), chainId: CHAIN_ID, rollupId: m.rollupId, withdrawalsRoot: b.withdrawals_root }, "v2");
    canonicalHabit.set(m.rollupId, recent.length >= 3 && recent.every((b) => bytesToHex(tx(b)) === b.state_root));
  }
  if (!canonicalHabit.get(m.rollupId)) return { wrong: false, why: "not the canonical root, but this rollup publishes its own VM's roots: not judged" };
  return { wrong: true, proof: fraudProof(m.prevStateRoot, expected), why: "differs from the canonical transition root its earlier batches all followed" };
}

/** Batches still inside their challenge window, judged from the caches (ascending, so each cache replays forward). */
export async function scanWindows(caches: Map<string, RollupCache>, vms: Map<string, string>, challenge: (rollupId: string, index: string, proof: Uint8Array) => Promise<void>) {
  let judged = 0, wrong = 0;
  for (const c of caches.values()) {
    if (vms.get(c.id) !== "qledger-v1") continue;
    const latest = await getJson<{ batch?: RawBatch }>(`/qorechain/rdk/v1/latest_batch/${c.id}`);
    await sleep(500);
    if (!latest?.batch) continue;
    const open: RawBatch[] = [];
    for (let start = Math.max(0, Number(latest.batch.batch_index) - 49); ; start = Math.max(0, start - 50)) {
      const page = await getJson<{ batches: RawBatch[] }>(`/qorechain/rdk/v1/batches/${c.id}?start_index=${start}`);
      await sleep(500);
      const inWindow = (page?.batches ?? []).filter((b) => b.status === "submitted");
      open.push(...inWindow);
      if (!start || !page?.batches.length || page.batches[0].status !== "submitted") break;
    }
    open.sort((x, y) => Number(x.inbox_start) - Number(y.inbox_start));
    for (const b of open) {
      if (Number(b.inbox_end) > c.entries.length) await c.extendTo(Number(b.inbox_end)).catch(() => undefined);
      if (Number(b.inbox_end) > c.entries.length) continue;
      const v = c.judge({ inboxStart: Number(b.inbox_start), inboxEnd: Number(b.inbox_end), dataHash: b.data_hash, prevStateRoot: b.prev_state_root, stateRoot: b.state_root, withdrawalsRoot: b.withdrawals_root });
      judged++;
      if (!v.fraud) continue;
      wrong++;
      say(`${c.id} batch ${b.batch_index}: WRONG and still in its challenge window (history scan)`);
      await challenge(c.id, b.batch_index, v.proof);
    }
  }
  say(`scan: ${judged} batches in their challenge window re-executed, ${wrong} wrong`);
}

/**
 * Anchor equivocation: the rollup creator's ML-DSA-87 anchor signs (rollup, batch index, state root). Two valid
 * signatures over two different roots for the same index, with no fraud rollback of that rollup in between, are an
 * equivocation by the creator. Every anchored batch seen in a committed block is kept (~/.config/setoff/
 * fleet-anchors.json), and each rollup's anchors on chain are compared with it on every scan.
 */
const creators = new Map<string, string | undefined>();
class AnchorBook {
  private seen: Record<string, { root: string; sig: string; tx: string; height: number }> = existsSync(ANCHORS) ? JSON.parse(readFileSync(ANCHORS, "utf8")) : {};
  private rollbacks = new Map<string, number>();
  private save() {
    writeFileSync(ANCHORS, JSON.stringify(this.seen));
  }
  rolledBack(rollupId: string, height: number) {
    this.rollbacks.set(rollupId, Math.max(height, this.rollbacks.get(rollupId) ?? 0));
  }
  private conflict(rollupId: string, index: string, prev: { root: string; height: number; tx: string; sig: string }, now: { root: string; height: number; tx: string; sig: string }) {
    const rb = this.rollbacks.get(rollupId) ?? 0;
    const kind = rb >= prev.height && rb <= now.height ? "re-anchored after a fraud rollback" : "EQUIVOCATION";
    say(`${rollupId} anchor ${index}: ${kind}: ${prev.root.slice(0, 16)}… (${prev.tx.slice(0, 16)}, height ${prev.height}) vs ${now.root.slice(0, 16)}… (${now.tx.slice(0, 16)}, height ${now.height})`);
    appendFileSync(EQUIVOCATIONS, JSON.stringify({ at: new Date().toISOString(), rollup: rollupId, index, kind, first: prev, second: now }) + "\n");
  }
  observe(m: SubmitMsg, tx: string, height: number) {
    if (!m.anchorSignature?.length) return;
    void (async () => {
      if (!creators.has(m.rollupId)) creators.set(m.rollupId, (await getJson<{ rollup: { creator: string } }>(`/qorechain/rdk/v1/rollup/${m.rollupId}`))?.rollup.creator);
      const creator = creators.get(m.rollupId);
      const key = creator ? await pqcKey(creator) : undefined;
      const bytes = anchorSignBytesForBatch({ chainId: CHAIN_ID, layerId: m.rollupId, batchIndex: m.batchIndex, stateRoot: m.stateRoot, txCount: m.txCount ?? 0n, validatorSetHash: m.validatorSetHash });
      if (!key || !pqcVerify(key, bytes, m.anchorSignature!)) return; // only valid creator signatures count
      const id = `${m.rollupId}/${m.batchIndex}`;
      const now = { root: bytesToHex(m.stateRoot), sig: createHash("sha256").update(m.anchorSignature!).digest("hex"), tx, height };
      const prev = this.seen[id];
      if (prev && prev.root !== now.root) this.conflict(m.rollupId, String(m.batchIndex), prev, now);
      if (!prev || prev.root !== now.root) {
        this.seen[id] = now;
        this.save();
      }
    })().catch(() => undefined);
  }
  /** The chain keeps one anchor per height: one that differs from the anchor we saw committed is reported. */
  async checkChain(rollups: string[]) {
    for (const id of rollups) {
      const j = await getJson<{ anchors: { layer_height: string; state_root: string; main_chain_height: string; pqc_aggregate_signature: string }[] }>(`/qorechain/multilayer/v1/anchors/${id}`);
      await sleep(500);
      for (const a of j?.anchors ?? []) {
        const key = `${id}/${a.layer_height}`;
        const root = Buffer.from(a.state_root, "base64").toString("hex");
        const now = { root, sig: createHash("sha256").update(Buffer.from(a.pqc_aggregate_signature, "base64")).digest("hex"), tx: "(anchor store)", height: Number(a.main_chain_height) };
        const prev = this.seen[key];
        if (!prev) this.seen[key] = now;
        else if (prev.root !== root) {
          this.conflict(id, a.layer_height, prev, now);
          this.seen[key] = now;
        }
      }
    }
    this.save();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cmd = process.argv[2];
  if (cmd === "audit") await audit();
  else if (cmd === "watch") await watch();
  else console.error("usage: fleet.ts audit | watch");
}

// public/summary.json: the few figures the masthead, the home page and the network page show first, written from the
// recordings the steps before it made (public/snapshot.json, public/replay.json), so the hosted app paints without
// fetching the ≈ 50 MB recording. Its stamp (recordedAt, block) is the recording's: the last of the recorded reads
// (`npm run snapshot` records the proofs, then the network, then snapshot.json), so no page shows a later time.
// It also re-executes every batch of setoff-1 the recording holds (qledger-v1, from the recorded inbox) and compares
// each state root with the chain's. Reads only the recordings: no network.
// Run: npm run snapshot:summary (from web/; `npm run snapshot` runs it last).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QledgerLedger, executeQledger } from "@qorechain/rdk";
import { bytesToHex } from "@setoff/core";
import { setTransport, type Snapshot } from "../src/net.ts";
import { readInbox, readSnapshot } from "../src/chain.ts";
import { CHAIN_ID, ROLLUP_ID } from "../src/config.ts";
import { readStarkStrip } from "../src/landing.ts";
import { readRegistry } from "../src/registry.ts";
import { decodeReplay, type RecordedReplay } from "../src/replayCodec.ts";
import type { Reexecution, Summary } from "../src/summary.ts";

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const recorded = JSON.parse(readFileSync(join(pub, "snapshot.json"), "utf8")) as Snapshot;
globalThis.fetch = (async () => new Response(JSON.stringify(recorded))) as typeof fetch;
setTransport({ kind: "snapshot", url: "snapshot.json" });

const snap = await readSnapshot();
const entries = await readInbox(snap.inbox);

// setoff-1 re-executed: the ledger after each batch is the parent of the next.
const env = { chainId: CHAIN_ID, rollupId: ROLLUP_ID };
const qe = entries.map((e) => ({ height: e.height, poster: e.poster, payload: e.payload }));
const ledger = new QledgerLedger();
let done = 0;
const setoff1: Reexecution = { inbox: entries.length, batches: 0, reproduced: 0, differ: [] };
for (const b of [...snap.batches].sort((x, y) => x.inboxStart - y.inboxStart)) {
  if (b.inboxStart < done) throw new Error(`batch ${b.batchIndex}: inbox ${b.inboxStart} is before the end of the previous batch (${done})`);
  if (b.inboxEnd > entries.length) throw new Error(`batch ${b.batchIndex}: inbox ${b.inboxEnd} is past the recorded inbox (${entries.length})`);
  if (b.inboxStart > done) executeQledger(env, ledger, qe.slice(done, b.inboxStart));
  const root = bytesToHex(executeQledger(env, ledger, qe.slice(b.inboxStart, b.inboxEnd)).stateRoot);
  done = b.inboxEnd;
  setoff1.batches++;
  if (root === b.stateRoot.replace(/^0x/, "").toLowerCase()) setoff1.reproduced++;
  else setoff1.differ.push(b.batchIndex);
}

const replay = JSON.parse(readFileSync(join(pub, "replay.json"), "utf8")) as RecordedReplay;
if (replay.entries !== entries.length) throw new Error(`public/replay.json is of ${replay.entries} entries, the recording has ${entries.length}: run npm run snapshot:replay first`);
const epochs = [...decodeReplay(replay.outsider).epochs.values()].filter((v) => v.opening).length;

const strip = await readStarkStrip("auto");
const reg = await readRegistry();
const summary: Summary = {
  recordedAt: recorded.recordedAt,
  block: snap.height,
  rollup: ROLLUP_ID,
  inbox: snap.inbox.headSequence,
  batches: { total: snap.batches.length, finalized: snap.batches.filter((b) => b.status === "finalized").length },
  anchors: snap.anchors.length,
  strip: {
    latest: { ...strip.latest, gas: String(strip.latest.gas), block: String(strip.latest.block) },
    epochsProven: strip.epochsProven, proven: strip.proven, source: strip.source,
  },
  epochs,
  registry: { recorded: reg.recorded, final: reg.final, conflicts: reg.conflicts, rollups: reg.rollups.map((r) => ({ ...r, latest: String(r.latest) })) },
  setoff1,
};
const body = JSON.stringify(summary);
writeFileSync(join(pub, "summary.json"), body);
console.log(
  `summary: recorded at ${summary.recordedAt}, block ${summary.block}; inbox ${summary.inbox}, ${summary.batches.total} batches, ` +
    `${setoff1.reproduced}/${setoff1.batches} re-executed and reproduced${setoff1.differ.length ? ` (differ: ${setoff1.differ.join(", ")})` : ""}; ` +
    `${strip.epochsProven} epochs proven of ${epochs}; registry ${reg.recorded} anchors → public/summary.json (${(body.length / 1e3).toFixed(1)} kB)`,
);
if (setoff1.differ.length) process.exitCode = 1;

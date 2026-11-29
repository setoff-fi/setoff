// The outsider's replay of the recorded inbox (public/snapshot.json) into public/replay.json, so a live page renders
// at once and re-checks every signature in the background. Reads only the snapshot: no network.
// Run: npm run snapshot:replay (from web/; `npm run snapshot` runs it last).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTransport, type Snapshot } from "../src/net.ts";
import { pqcKey, readInbox, readSnapshot } from "../src/chain.ts";
import { replayWith } from "../src/replayCtx.ts";
import { encodeReplay, type RecordedReplay } from "../src/replayCodec.ts";

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const recorded = JSON.parse(readFileSync(join(pub, "snapshot.json"), "utf8")) as Snapshot;
globalThis.fetch = (async () => new Response(JSON.stringify(recorded))) as typeof fetch;
setTransport({ kind: "snapshot", url: "snapshot.json" });

const snap = await readSnapshot();
const entries = await readInbox(snap.inbox);
const outsider = await replayWith(entries, snap.rollup.creator, undefined, pqcKey);
const out: RecordedReplay = {
  recordedAt: recorded.recordedAt, entries: entries.length, lastTx: entries.at(-1)?.txHash ?? "", operator: snap.rollup.creator, outsider: encodeReplay(outsider),
};
writeFileSync(join(pub, "replay.json"), JSON.stringify(out));
console.log(`replay: ${entries.length} entries, ${outsider.epochs.size} epochs → public/replay.json (${(JSON.stringify(out).length / 1e6).toFixed(1)} MB)`);

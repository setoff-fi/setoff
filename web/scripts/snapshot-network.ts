// Record the Network page's view of the whole testnet into web/public/network.json, for the static build: every rollup,
// its latest batch, its anchors (the newest three checked with an eth_call of AnchorProbe against the real pqcVerify
// precompile), and every challenge ever sent, upheld or refused. A live read starts from this file: it keeps its
// refused challenges and scans only later blocks, and reuses its anchor verdicts.
// Run: npm run snapshot:network (from web/; also part of npm run snapshot).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadNetwork, networkHealth, type NetworkView } from "../src/network.ts";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "network.json");
// A full re-scan unless asked to build on the last recording (SETOFF_NETWORK_INCREMENTAL=1).
const baseline = process.env.SETOFF_NETWORK_INCREMENTAL && existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as NetworkView) : undefined;
let last = 0;
const view = await loadNetwork({
  baseline,
  onUpdate: (v) => {
    const done = v.rollups.filter((r) => r.anchors || r.error).length;
    const checked = v.rollups.flatMap((r) => r.anchors?.checks ?? []).filter((c) => c.verdict).length;
    if (Date.now() - last > 5000) {
      last = Date.now();
      console.log(`network: ${done}/${v.rollups.length} rollups read, ${v.challenges.length} challenges, ${v.scanned.length} accounts scanned, ${checked} anchors checked`);
    }
  },
});
const h = networkHealth(view);
for (const r of view.rollups)
  console.log(
    `${r.id.padEnd(24)} ${r.vm.padEnd(11)} batches ${String(r.batches ?? "?").padStart(5)} ${r.latest?.status ?? "-"} anchors ${r.anchors?.count ?? "n/a"} ` +
      (r.anchors?.checks.map((c) => `${c.height}:${c.verdict ?? "?"}`).join(" ") ?? "") + (r.error ? ` ERROR ${r.error}` : ""),
  );
writeFileSync(out, JSON.stringify(view));
console.log(
  `network: ${h.rollups} rollups, ${h.batches} batches, ${h.anchorsValid}/${h.anchorsChecked} anchors valid on chain, ${h.upheld} challenges upheld and ${h.refused} refused (${h.oursUpheld} upheld from our watchers) → ${out}`,
);

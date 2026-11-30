import { closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fraudSplit, fraudSplitLine, type Challenge } from "../src/network.ts";
import { reexecuted, withRow, type FleetAudit } from "../src/fleetEvidence.ts";
import { stampLine, summaryRegistry, summaryStrip, type Summary } from "../src/summary.ts";

const pub = (f: string) => new URL(`../public/${f}`, import.meta.url);
/** The `recordedAt` a recording starts with, without parsing the whole (≈ 50 MB) file. */
function headStamp(f: string): string | undefined {
  const fd = openSync(pub(f), "r");
  const buf = Buffer.alloc(200);
  readSync(fd, buf, 0, 200, 0);
  closeSync(fd);
  return buf.toString("utf8").match(/^\{"recordedAt":"([^"]+)"/)?.[1];
}

describe("the recording's one stamp (public/summary.json)", () => {
  const has = existsSync(pub("summary.json"));
  it.runIf(has)("is snapshot.json's, and no recording the pages show is later than it", () => {
    const s = JSON.parse(readFileSync(pub("summary.json"), "utf8")) as Summary;
    expect(s.recordedAt).toBe(headStamp("snapshot.json"));
    expect(s.block).toBeGreaterThan(0);
    for (const f of ["network.json", "stark/chain/index.json"]) expect(Date.parse(headStamp(f)!)).toBeLessThanOrEqual(Date.parse(s.recordedAt));
  });

  it.runIf(has)("re-executed every setoff-1 batch the recording holds, each reproduced", () => {
    const s = JSON.parse(readFileSync(pub("summary.json"), "utf8")) as Summary;
    expect(s.setoff1.batches).toBe(s.batches.total);
    expect(s.setoff1.differ).toEqual([]);
    expect(s.setoff1.reproduced).toBe(s.setoff1.batches);
    expect(s.inbox).toBe(s.setoff1.inbox);
  });

  it("revives the strip's and the registry's bigints, and prints the stamp", () => {
    const s = {
      recordedAt: "2026-11-30T08:12:45.000Z", block: 11002345,
      strip: { latest: { epoch: 53, tx: "0xab", gas: "123", block: "456", verifier: 5, count: 6 }, epochsProven: 1, proven: [53], source: "chain" },
      registry: { recorded: 1, final: 1, conflicts: 0, rollups: [{ layerId: "setoff-1", creator: "0x1", anchors: 1, final: 1, conflicted: 0, latest: "7" }] },
    } as unknown as Summary;
    const strip = summaryStrip(s);
    expect(strip.latest.gas).toBe(123n);
    expect(strip.latest.block).toBe(456n);
    expect(strip.recordedAt).toBe(s.recordedAt);
    expect(summaryRegistry(s).rollups[0].latest).toBe(7n);
    expect(stampLine(s)).toBe("recorded at 2026-11-30 08:12 UTC, block 11,002,345");
  });
});

describe("the network page's figures", () => {
  const ROGUE = "qor1rogue";
  const ch = (ours: boolean, submitter: string, outcome: Challenge["outcome"] = "upheld"): Challenge => ({
    rollup: "r", batch: 1, challenger: ours ? "qor1ours" : "qor1other", outcome, height: 1, tx: "T", ours, submitter,
  });

  it("splits the frauds caught by who caught them and whether they were our drills", () => {
    const s = fraudSplit([ch(true, ROGUE), ch(true, ROGUE), ch(false, ROGUE), ch(false, "qor1x"), ch(false, "qor1y"), ch(false, ROGUE, "refused")], ROGUE);
    expect(s).toEqual({ ours: 2, oursOnDrills: 2, others: 3, othersOnDrills: 1 });
    expect(fraudSplitLine(s)).toBe("2 by our watchers, all on our own drills; 3 by other watchers (1 of them on our drills)");
    expect(fraudSplitLine({ ours: 2, oursOnDrills: 1, others: 0, othersOnDrills: 0 })).toBe("2 by our watchers, 1 of them on our own drills; 0 by other watchers");
  });

  it("replaces setoff-1's audit row with the snapshot step's re-execution, totals and races adjusted", () => {
    const audit: FleetAudit = {
      at: "2026-11-29T15:56:00Z", reproduced: 80, total: 80,
      rows: [{ rollup: "setoff-1", batches: 71, reproduced: 71, result: "71 reproduced" }, { rollup: "other", batches: 9, reproduced: 9, result: "9 reproduced" }],
    };
    const next = withRow(audit, { rollup: "setoff-1", inbox: 1728, batches: 96, reproduced: 96, result: "96 reproduced", at: "2026-11-30T08:00:00Z" });
    expect(next.reproduced).toBe(105);
    expect(next.total).toBe(105);
    expect(next.rows.find((r) => r.rollup === "setoff-1")?.reproduced).toBe(96);
    const races = [
      { rollup: "setoff-1", batch: 83, verdict: "wrong" as const, text: "" },
      { rollup: "other", batch: 10, verdict: "honest" as const, text: "" },
    ];
    expect(reexecuted(audit, races)).toBe(82);
    // setoff-1's full re-execution already counts its batches: only the other rollup's race adds one.
    expect(reexecuted(next, races)).toBe(106);
  });
});

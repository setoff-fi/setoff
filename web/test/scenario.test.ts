import { describe, expect, it } from "vitest";
import { curve, pairs, picture } from "../src/scenario.ts";
import { foldRegistry } from "../src/registry.ts";
import { fleetOthers, fleetTotals } from "../src/fleet.ts";

const A = "qor1a", B = "qor1b", C = "qor1c";

describe("netting picture", () => {
  it("measures what netting saves", () => {
    const gross = [
      { from: A, to: B, amount: 10_000_000n },
      { from: B, to: C, amount: 10_000_000n },
      { from: C, to: A, amount: 8_000_000n },
      { from: B, to: A, amount: 2_000_000n },
    ];
    const p = picture(4n, gross, []);
    expect(p.grossTotal).toBe(30_000_000n);
    expect(p.netTotal).toBe(0n);
    expect(p.reduction).toBe(100);
    expect(p.saved).toBe(4);
    expect(picture(1n, gross, [{ from: B, to: C, amount: 3_000_000n }]).reduction).toBe(90);
    expect(picture(1n, [], []).reduction).toBe(0);
  });
  it("sums flows per ordered pair", () => {
    const p = pairs([{ from: A, to: B, amount: 1n }, { from: A, to: B, amount: 2n }, { from: B, to: A, amount: 5n }]);
    expect(p).toEqual([{ from: A, to: B, amount: 3n }, { from: B, to: A, amount: 5n }]);
  });
  it("bends curves to the left of travel", () => {
    const c = curve({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(c.cx).toBe(50);
    expect(c.cy).toBe(10);
    expect(c.path).toBe("M 0.0 0.0 Q 50.0 10.0 100.0 0.0");
  });
});

describe("anchor registry", () => {
  const ev = (eventName: string, layerId: string, h: number, tx: string) => ({
    eventName, transactionHash: tx as `0x${string}`, args: { layerId, creator: "0xAbC", layerHeight: BigInt(h), stateRoot: "0x01" },
  });
  it("folds recorded, final and conflict events", () => {
    const { entries, rollups } = foldRegistry([
      ev("AnchorRecorded", "x-1", 1, "0x1"),
      ev("AnchorRecorded", "x-1", 2, "0x2"),
      ev("AnchorFinal", "x-1", 1, "0x3"),
      ev("AnchorRecorded", "y-1", 7, "0x4"),
      ev("AnchorFinal", "y-1", 7, "0x5"),
      ev("AnchorConflict", "y-1", 7, "0x6"),
      ev("AnchorFinal", "z-1", 9, "0x7"), // final without a record: ignored
    ]);
    expect(entries.map((e) => `${e.layerId}@${e.height}:${e.final ? "F" : ""}${e.conflicted ? "C" : ""}`)).toEqual(["x-1@2:", "x-1@1:F", "y-1@7:C"]);
    expect(entries[1].finalTx).toBe("0x3");
    expect(rollups).toEqual([
      { layerId: "x-1", creator: "0xAbC", anchors: 2, final: 1, conflicted: 0, latest: 2n },
      { layerId: "y-1", creator: "0xAbC", anchors: 1, final: 0, conflicted: 1, latest: 7n },
    ]);
  });
});

describe("fleet audit", () => {
  it("matches evidence/fleet-audit.md: 2,263 of 2,263 batches of 16 rollups, 2,235 of them of 15 other rollups", () => {
    expect(fleetTotals()).toEqual({ checked: 2263, reproduced: 2263, rollups: 16 });
    expect(fleetOthers()).toEqual({ checked: 2235, reproduced: 2235, rollups: 15, notCovered: 0 });
  });
});

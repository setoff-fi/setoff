import { describe, expect, it } from "vitest";
import { LOG_WINDOW, logWindows } from "../src/court.ts";

describe("eth_getLogs windows", () => {
  it("covers the range exactly, each window at most 10,000 blocks", () => {
    const w = logWindows(10_916_509n, 10_937_000n);
    expect(w[0][0]).toBe(10_916_509n);
    expect(w.at(-1)![1]).toBe(10_937_000n);
    for (const [a, b] of w) expect(b - a + 1n).toBeLessThanOrEqual(LOG_WINDOW);
    for (let i = 1; i < w.length; i++) expect(w[i][0]).toBe(w[i - 1][1] + 1n);
    expect(w).toHaveLength(3);
  });

  it("returns one window for a short range and none for an empty one", () => {
    expect(logWindows(5n, 5n)).toEqual([[5n, 5n]]);
    expect(logWindows(5n, 4n)).toEqual([]);
    expect(logWindows(0n, 9_999n)).toEqual([[0n, 9_999n]]);
    expect(logWindows(0n, 10_000n)).toEqual([[0n, 9_999n], [10_000n, 10_000n]]);
  });
});

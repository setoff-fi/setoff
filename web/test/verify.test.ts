import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ROWS } from "../src/pages/Verify.tsx";
import { REQUIREMENTS } from "../src/tour.ts";

const judges = readFileSync(new URL("../../JUDGES.md", import.meta.url), "utf8");
const judgeTs = readFileSync(new URL("../../ops/src/judge.ts", import.meta.url), "utf8");

describe("the Verify page: the same table as JUDGES.md", () => {
  it("has one row per requirement and the STARK", () => {
    expect(ROWS.map((r) => r.req).sort()).toEqual([...REQUIREMENTS].sort());
  });

  it("cites, for each row, the transaction JUDGES.md cites, and a line npm run judge prints", () => {
    for (const r of ROWS) {
      if (r.tx) expect(judges.toLowerCase()).toContain(r.tx.hash.toLowerCase());
      expect(judges).toContain(r.judge);
      expect(judgeTs).toContain(r.judge.replace(/^\d+\. /, ""));
    }
  });
});

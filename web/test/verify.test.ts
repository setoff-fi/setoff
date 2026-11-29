import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXTRA_ROWS, LIMIT_LINES, ROWS } from "../src/pages/Verify.tsx";
import { REQUIREMENTS } from "../src/tour.ts";

const judges = readFileSync(new URL("../../JUDGES.md", import.meta.url), "utf8");
const judgeTs = readFileSync(new URL("../../ops/src/judge.ts", import.meta.url), "utf8");

describe("the Verify page: the same table as JUDGES.md", () => {
  it("has one row per requirement and the STARK", () => {
    expect(ROWS.map((r) => r.req).sort()).toEqual([...REQUIREMENTS].sort());
  });

  it("cites, for each row, the transaction JUDGES.md cites, and a line npm run judge prints", () => {
    for (const r of [...ROWS, ...EXTRA_ROWS]) {
      if (r.tx) expect(judges.toLowerCase()).toContain(r.tx.hash.toLowerCase());
      expect(judges).toContain(r.judge);
      expect(judgeTs).toContain(r.judge.replace(/^\d+\. /, ""));
    }
  });

  it("states the limits in the words docs:numbers generated into JUDGES.md (payment settlement, who posts)", () => {
    const generated = (key: string) => judges.match(new RegExp(`<!-- n:${key.replace(".", "\\.")} -->([\\s\\S]*?)<!-- /n -->`))?.[1].replace(/`/g, "");
    const accounted = generated("payments.accounted");
    expect(accounted).toMatch(/^\d+ of \d+ net payments accounted for: /);
    expect(LIMIT_LINES.some((l) => l.includes(accounted!))).toBe(true);
    const posting = generated("posting.text");
    if (posting && !posting.startsWith("every proven obligation so far")) expect(LIMIT_LINES[0]).toContain(posting);
  });
});

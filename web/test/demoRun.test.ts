import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { demoRows, linesFromMarkdown, mmss, neverMoved, parseDemoLog, phaseAt, phaseStarts, runFacts, withNames, type DemoEvent } from "../src/demoRun.ts";

const md = readFileSync(new URL("../../evidence/epoch-4-demo.md", import.meta.url), "utf8");
const lines = linesFromMarkdown(md);
const events = parseDemoLog(lines);
const posts = events.filter((e): e is Extract<DemoEvent, { kind: "post" }> => e.kind === "post");

describe("the epoch 4 demo log", () => {
  it("reads every line of the recorded run", () => {
    expect(lines.length).toBe(33);
    expect(events.filter((e) => e.kind === "note")).toEqual([]);
  });

  it("finds the sixteen posts with their sizes and transactions", () => {
    expect(posts.map((p) => p.what.type)).toEqual([
      "open", "key", "key", "key", "key", "key",
      "sealed", "sealed", "sealed", "sealed", "sealed",
      "statement", "cosign", "cosign", "cosign", "transfer", "transfer",
    ]);
    expect(posts[0]).toMatchObject({ actor: "operator", bytes: 4948, txHash: "8CB4A8EC62040610E5FAAA05AA187A32109DCE38B328AFB9CE8F183A22EFA846" });
    expect(posts[6].what).toEqual({ type: "sealed", debtor: "member-a", creditor: "member-b" });
    expect(posts[5].what).toEqual({ type: "key", epoch: 4, to: "observer" });
    expect(posts[12].what).toEqual({ type: "cosign", epoch: 4, hashPrefix: "7e54f78ebac8" });
    expect(posts[15].what).toEqual({ type: "transfer", index: 0, qor: 6.5, to: "qor1rega5kee" });
  });

  it("reads the plan, the batch, the totals and the outsider's view", () => {
    const f = runFacts(events);
    expect(f).toMatchObject({ epoch: 4, batch: 7, duration: 90, complete: true });
    expect(f.summary).toMatchObject({ obligations: 5, grossQor: 48.75, payments: 2, settledQor: 6.75 });
    expect(f.outsider).toMatchObject({ sealed: 5, readable: 0 });
    expect(events.find((e) => e.kind === "plan")).toMatchObject({ epoch: 4, obligations: 5, payments: 2 });
    expect(neverMoved(48.75, 6.75)).toBe(86);
  });

  it("knows the phase at any time and where each phase starts", () => {
    expect(phaseAt(events, -1)).toBeUndefined();
    expect(phaseAt(events, 0)).toBe("open");
    expect(phaseAt(events, 10)).toBe("keys");
    expect(phaseAt(events, 30)).toBe("obligations");
    expect(phaseAt(events, 90)).toBe("done");
    const s = phaseStarts(events);
    expect(s.open).toBe(0);
    expect(s.obligations).toBe(21);
    expect(s.batch).toBe(83);
    expect(Object.keys(s)).toEqual(["open", "keys", "obligations", "statement", "cosign", "pay", "batch", "done"]);
  });
});

describe("the recorded run shipped with the app (epoch 12, keys from the KEM registry, co-signatures naming the court)", () => {
  const run = JSON.parse(readFileSync(new URL("../public/demo/last-run.json", import.meta.url), "utf8")) as { recordedAt: string; lines: string[] };
  const ev = parseDemoLog(run.lines);
  const p = ev.filter((e): e is Extract<DemoEvent, { kind: "post" }> => e.kind === "post");

  it("parses every line and completes", () => {
    expect(ev.filter((e) => e.kind === "note")).toEqual([]);
    expect(runFacts(ev)).toMatchObject({ complete: true });
    expect(Date.parse(run.recordedAt)).toBeGreaterThan(0);
  });

  it("reads the registry key each epoch key was sealed to, and the court each co-signature names", () => {
    const keys = p.filter((x) => x.what.type === "key");
    expect(keys.length).toBeGreaterThanOrEqual(5);
    for (const k of keys) expect(k.what).toMatchObject({ registryKey: expect.stringMatching(/^[0-9a-f]{12}$/) });
    const cos = p.filter((x) => x.what.type === "cosign");
    expect(cos).toHaveLength(3);
    for (const c of cos) expect(c.what).toMatchObject({ court: "0xCed7212d", hashPrefix: expect.stringMatching(/^[0-9a-f]{12}$/) });
  });
});

describe("the stage rows", () => {
  it("groups the keys and the co-signatures, one row per other post, then the batch", () => {
    const rows = demoRows(events);
    expect(rows.map((r) => (r.kind === "post" ? r.post.what.type : r.kind))).toEqual([
      "open", "keys", "sealed", "sealed", "sealed", "sealed", "sealed", "statement", "cosigns", "transfer", "transfer", "batch",
    ]);
    const keys = rows[1];
    expect(keys.kind === "keys" && keys.posts.map((p) => (p.what.type === "key" ? p.what.to : ""))).toEqual(["member-a", "member-b", "member-c", "watchtower", "observer"]);
    expect(rows.at(-1)).toMatchObject({ kind: "batch", t: 89 });
  });
});

describe("helpers", () => {
  it("formats a clock and names the roles", () => {
    expect(mmss(0)).toBe("0:00");
    expect(mmss(90.7)).toBe("1:30");
    expect(withNames("member-b signs an obligation to member-c")).toBe("Corvid Remit signs an obligation to Tessel Wallet");
  });

  it("ignores lines without a clock and survives midnight", () => {
    const e = parseDemoLog(["npm warn something", "23:59:58 ── operator opens the epoch", "00:00:03 something else"]);
    expect(e.map((x) => [x.kind, x.t])).toEqual([["step", 0], ["note", 5]]);
  });
});

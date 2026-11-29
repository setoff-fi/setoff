import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REQUIREMENTS, TOUR, routeParam, routePath } from "../src/tour.ts";

const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const routes = [...app.matchAll(/path: "([^"]+)"/g)].map((m) => m[1]);
/** The masthead's pages: the NAV list of App.tsx. */
const nav = [...(app.match(/const NAV = \[([\s\S]*?)\] as const;/)?.[1] ?? "").matchAll(/path: "([^"]+)"/g)].map((m) => m[1]);

describe("the judge tour", () => {
  it("covers the six requirements and the STARK once each, in the fest's terms, in at most four steps", () => {
    expect(TOUR.length).toBeLessThanOrEqual(4);
    const covered = TOUR.flatMap((s) => s.covers);
    expect([...covered].sort()).toEqual([...REQUIREMENTS].sort());
  });

  it("has at most five pages in the masthead, and every tour step is on one of them", () => {
    expect(nav.length).toBeGreaterThan(0);
    expect(nav.length).toBeLessThanOrEqual(5);
    for (const s of TOUR) expect(nav).toContain(routePath(s.route));
  });

  it("sends every step to a page the app has, with a proof link", () => {
    for (const s of TOUR) {
      expect(routes).toContain(routePath(s.route));
      expect(s.target).toMatch(/^[.#][a-z]/);
      expect(s.proof.href).toMatch(/^https:\/\//);
    }
  });

  it("points every explorer link at a full transaction hash", () => {
    for (const s of TOUR.filter((x) => x.proof.href.includes("/txs/"))) expect(s.proof.href).toMatch(/\/txs\/[0-9A-F]{64}$/);
  });

  it("reads the hash route's path and query", () => {
    expect(routePath("/demo?at=end")).toBe("/demo");
    expect(routePath("")).toBe("/");
    expect(routeParam("#/demo?at=end", "at")).toBe("end");
    expect(routeParam("#/demo", "at")).toBeUndefined();
  });
});

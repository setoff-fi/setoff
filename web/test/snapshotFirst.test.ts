import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotRecorded, evmKey, evmRpcFrom, getJsonFrom, setTransport } from "../src/net.ts";
import { recordedThenLive, type Freshness } from "../src/data.tsx";
import { decodeReplay, encodeReplay } from "../src/replayCodec.ts";
import type { Replay } from "@setoff/core";

// A live browser page (proxy transport) with the recording shipped next to it.
const g = globalThis as unknown as { window?: unknown; fetch: typeof fetch };
const realFetch = g.fetch;
const recording = {
  recordedAt: "2026-11-29T16:49:19.746Z",
  responses: {
    [evmKey("eth_blockNumber", [])]: { status: 200, body: "0xa76a00" },
    "/qorechain/rdk/v1/rollup/setoff-1": { status: 200, body: { rollup: { rollup_id: "setoff-1" } } },
  },
};

describe("snapshot first, then live", () => {
  let live: string[];
  beforeEach(() => {
    g.window = {};
    setTransport({ kind: "proxy", base: "/rest" });
    live = [];
    g.fetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("snapshot.json")) return new Response(JSON.stringify(recording));
      live.push(u);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0xa76aff" }));
    }) as typeof fetch;
  });
  afterEach(() => {
    delete g.window;
    g.fetch = realFetch;
    setTransport({ kind: "direct" });
  });

  it("answers a recorded read from the recording without touching the node, and refuses one it lacks", async () => {
    expect(await evmRpcFrom("recorded", "eth_blockNumber", [])).toBe("0xa76a00");
    expect((await getJsonFrom<{ rollup: { rollup_id: string } }>("recorded", "/qorechain/rdk/v1/rollup/setoff-1")).body.rollup.rollup_id).toBe("setoff-1");
    await expect(evmRpcFrom("recorded", "eth_chainId", [])).rejects.toBeInstanceOf(NotRecorded);
    expect(live).toEqual([]);
  });

  it("shows the recording first, marked as such, then the live read", async () => {
    const shown: [string, Freshness][] = [];
    const v = await recordedThenLive((source) => evmRpcFrom(source, "eth_blockNumber", []) as Promise<string>, (x, f) => shown.push([x, f]));
    expect(v).toBe("0xa76aff");
    expect(shown).toEqual([
      ["0xa76a00", { source: "recorded", recordedAt: recording.recordedAt, pending: true }],
      ["0xa76aff", { source: "live" }],
    ]);
  });

  it("skips the recorded pass when the recording lacks a read, and polls after the first read go live only", async () => {
    const shown: Freshness[] = [];
    await recordedThenLive((source) => evmRpcFrom(source, "eth_chainId", []), (_, f) => shown.push(f));
    await recordedThenLive((source) => evmRpcFrom(source, "eth_blockNumber", []), (_, f) => shown.push(f), false);
    expect(shown.map((f) => f.source)).toEqual(["live", "live"]);
  });
});

describe("the shipped replay (public/replay.json)", () => {
  it("round-trips Maps, bigints and bytes", () => {
    const r = {
      epochs: new Map([[7n, { epoch: 7n, cosigns: new Map([["qor1a", { sig: new Uint8Array([1, 2, 255]) }]]), members: ["qor1a"] }]]),
      cards: new Map(), epochKeys: [], other: [{ seq: 3n, payload: new Uint8Array(70_000).fill(9) }],
    } as unknown as Replay;
    const back = decodeReplay(encodeReplay(r)) as unknown as typeof r;
    expect(back).toEqual(r);
    expect(back.epochs.get(7n)).toBeDefined();
  });
});

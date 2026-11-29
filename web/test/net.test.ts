import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RATE, evmKey, evmRpc, fallbackActive, getJson, isHeadline, onFallback, setTransport } from "../src/net.ts";

// A live browser read (proxy transport): the node answers 429 a few times, or keeps refusing.
const g = globalThis as unknown as { window?: unknown; fetch: typeof fetch };
const realFetch = g.fetch;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const recording = {
  recordedAt: "2026-11-29T14:06:21.750Z",
  responses: {
    [evmKey("eth_blockNumber", [])]: { status: 200, body: "0xa76a00" },
    "/qorechain/rdk/v1/rollup/setoff-1": { status: 200, body: { rollup: { rollup_id: "setoff-1" } } },
  },
};

/** Runs `p` while advancing fake time, so the back-off sleeps pass instantly. */
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false;
  const out = p.finally(() => (done = true));
  out.catch(() => undefined); // handled by the caller, after the loop
  while (!done) await vi.advanceTimersByTimeAsync(1_000);
  return out;
}

describe("live reads: retries and the recorded fallback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    g.window = {};
    setTransport({ kind: "proxy", base: "/rest" });
  });
  afterEach(() => {
    vi.useRealTimers();
    delete g.window;
    g.fetch = realFetch;
    setTransport({ kind: "direct" });
  });

  it("retries an EVM read the node answers with 429, then returns the live answer", async () => {
    let calls = 0;
    g.fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("snapshot.json")) return json(200, recording);
      calls++;
      return calls < 3 ? json(429, { error: "Too Many Requests" }) : json(200, { jsonrpc: "2.0", id: 1, result: "0xbeef" });
    }) as typeof fetch;
    expect(await settle(evmRpc("eth_blockNumber", []))).toBe("0xbeef");
    expect(calls).toBe(3);
    expect(fallbackActive()).toBe(false);
  });

  it("retries a rate limit that comes back as a JSON-RPC error", async () => {
    let calls = 0;
    g.fetch = vi.fn(async () => {
      calls++;
      return calls < 2 ? json(200, { jsonrpc: "2.0", id: 1, error: { message: "rate limit exceeded" } }) : json(200, { jsonrpc: "2.0", id: 1, result: "0x1" });
    }) as typeof fetch;
    expect(await settle(evmRpc("eth_chainId", []))).toBe("0x1");
    expect(calls).toBe(2);
  });

  it("falls back to the recording when the node keeps answering 429, and says so", async () => {
    const seen: string[] = [];
    const off = onFallback((at) => seen.push(at));
    g.fetch = vi.fn(async (url: string | URL | Request) => (String(url).endsWith("snapshot.json") ? json(200, recording) : json(429, {}))) as typeof fetch;
    expect(await settle(evmRpc("eth_blockNumber", []))).toBe("0xa76a00");
    expect(fallbackActive()).toBe(true);
    expect(seen).toEqual([recording.recordedAt]);
    // REST reads fall back the same way.
    const r = await settle(getJson<{ rollup: { rollup_id: string } }>("/qorechain/rdk/v1/rollup/setoff-1"));
    expect(r.ok).toBe(true);
    expect(r.body.rollup.rollup_id).toBe("setoff-1");
    off();
  });

  it("throws the node's answer when the recording does not hold the call, and never retries a revert", async () => {
    let calls = 0;
    g.fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith("snapshot.json")) return json(200, recording);
      calls++;
      return json(200, { jsonrpc: "2.0", id: 1, error: { message: "execution reverted" } });
    }) as typeof fetch;
    await expect(settle(evmRpc("eth_call", [{ to: "0x00", data: "0x" }, "latest"]))).rejects.toThrow("execution reverted");
    expect(calls).toBe(1);
    g.fetch = vi.fn(async (url: string | URL | Request) => (String(url).endsWith("snapshot.json") ? json(200, recording) : json(429, {}))) as typeof fetch;
    await expect(settle(evmRpc("eth_getBalance", ["0x00", "latest"]))).rejects.toThrow("EVM RPC answered 429");
  });

  it("sends at most RATE requests in any second, the headline reads first", async () => {
    const order: { at: number; url: string }[] = [];
    g.fetch = vi.fn(async (url: string | URL | Request) => {
      order.push({ at: Date.now(), url: String(url) });
      return json(200, { ok: true });
    }) as typeof fetch;
    const t0 = Date.now();
    const reads = Array.from({ length: 10 }, (_, i) => getJson(`/qorechain/pqc/v1/account/a${i}`));
    reads.push(getJson("/qorechain/rdk/v1/inbox/setoff-1"));
    await settle(Promise.all(reads));
    expect(order).toHaveLength(11);
    // The headline read, asked for last in the same tick, jumps the queue: it leaves first.
    expect(order.findIndex((o) => o.url.endsWith("/inbox/setoff-1"))).toBe(0);
    // RATE a second: 11 requests take at least (11 / RATE - 1) seconds, and no one-second window holds more than RATE.
    expect(order.at(-1)!.at - t0).toBeGreaterThanOrEqual((11 / RATE - 1) * 1000);
    for (const o of order) expect(order.filter((x) => x.at > o.at - 1000 && x.at <= o.at).length).toBeLessThanOrEqual(RATE);
    expect(isHeadline("/rest/qorechain/rdk/v1/rollup/setoff-1")).toBe(true);
    expect(isHeadline("/rest/qorechain/rdk/v1/batches/other-rollup?limit=1")).toBe(false);
  });

  it("pauses the whole queue after a 429 and sends the request again, with no error", async () => {
    let first = true;
    const times: number[] = [];
    g.fetch = vi.fn(async () => {
      times.push(Date.now());
      if (first) {
        first = false;
        return new Response("{}", { status: 429, headers: { "retry-after": "2" } });
      }
      return json(200, { ok: true });
    }) as typeof fetch;
    const [a, b] = await settle(Promise.all([getJson("/a"), getJson("/b")]));
    expect(a.ok && b.ok).toBe(true);
    // The retry and the other request wait out Retry-After.
    expect(times.slice(2).every((t) => t - times[0] >= 2000)).toBe(true);
  });
});

// The public testnet endpoints rate-limit (429) and sometimes answer 502/503 under load. Every ops tool imports this
// through chain.ts: GET requests to the QoreChain REST, RPC and EVM hosts are retried with exponential backoff and
// jitter (up to ~1 minute), so a busy minute does not abort an epoch or a demo. Other requests are untouched.
const HOSTS = /(^|\.)qore\.host$/;
const RETRY = new Set([429, 502, 503, 504]);
const original = globalThis.fetch;
// SETOFF_MAX_RPS=2 spaces every request to these hosts at least 1/2 s apart (the CI watchtower runs on shared runners
// and stays well under the public endpoints' limits). Unset: no spacing.
const MIN_GAP = Number(process.env.SETOFF_MAX_RPS) > 0 ? 1000 / Number(process.env.SETOFF_MAX_RPS) : 0;
let nextSlot = 0;
async function slot() {
  if (!MIN_GAP) return;
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return original(input, init);
  }
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  // EVM JSON-RPC is POST but read-only calls are idempotent; broadcasts that hit 429 were not accepted, so retrying is safe.
  if (!HOSTS.test(host) || (method !== "GET" && method !== "POST")) return original(input, init);
  let delay = 500;
  for (let attempt = 0; ; attempt++) {
    try {
      await slot();
      const res = await original(input, init);
      if (!RETRY.has(res.status) || attempt >= 8) return res;
    } catch (e) {
      if (attempt >= 8) throw e;
    }
    await new Promise((r) => setTimeout(r, delay + Math.random() * delay));
    delay = Math.min(delay * 2, 15_000);
  }
};
/** The unspaced fetch, for the rare broadcast that must not queue behind polling (a challenge in a race). */
export const rawFetch = original;

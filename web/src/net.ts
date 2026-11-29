// Every chain read goes through here. The public testnet REST sends no CORS headers, so a browser cannot read it
// directly. Three transports:
// - "proxy": same-origin path forwarded to the REST (Vite dev and preview serve /rest; VITE_REST can point at any
//   CORS-enabled proxy for a live deployment);
// - "snapshot": a recording of the same responses, made by `npm run snapshot` and shipped with the static build;
// - "direct": the REST itself (Node: the snapshot recorder and tests).
import type { FetchLike, HttpResponse } from "@qorechain/rdk";

export const UPSTREAM = "https://api-testnet.qore.host";

export interface Snapshot {
  recordedAt: string;
  responses: Record<string, { status: number; body: unknown }>;
}

type Mode = { kind: "direct" } | { kind: "proxy"; base: string } | { kind: "snapshot"; url: string };

const env = ((import.meta as unknown as { env?: Record<string, string | boolean | undefined> }).env ?? {}) as Record<string, string | boolean | undefined>;

function defaultMode(): Mode {
  if (typeof window === "undefined") return { kind: "direct" };
  if (typeof env.VITE_REST === "string" && env.VITE_REST) return { kind: "proxy", base: env.VITE_REST.replace(/\/$/, "") };
  if (env.DEV) return { kind: "proxy", base: "/rest" };
  return { kind: "snapshot", url: `${String(env.BASE_URL ?? "./")}snapshot.json` };
}

let mode: Mode = defaultMode();

/**
 * fetch, retried with backoff when the public node answers 429. Only in direct mode (the snapshot recorder and
 * scripts), which reads hundreds of responses in a row; the browser keeps its polling rhythm instead.
 */
async function politeFetch(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init);
    if (res.status !== 429 || mode.kind !== "direct" || attempt >= 7) return res;
    // The node also answers 429 when a reply would pass its 10 MB gRPC cap (ResourceExhausted): final, not a rate limit.
    if (/larger than max/.test(await res.clone().text().catch(() => ""))) return res;
    const after = Number(res.headers.get("retry-after"));
    await new Promise((r) => setTimeout(r, Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt));
  }
}
let snapshot: Promise<Snapshot> | undefined;
let recorder: Snapshot["responses"] | undefined;

export function dataSource(): "live" | "snapshot" {
  return mode.kind === "snapshot" ? "snapshot" : "live";
}

export async function snapshotTime(): Promise<string | undefined> {
  return mode.kind === "snapshot" ? (await loadSnapshot()).recordedAt : undefined;
}

/** Record every response (used by the snapshot script). */
export function startRecording(): Snapshot["responses"] {
  recorder = {};
  return recorder;
}

function loadSnapshot(): Promise<Snapshot> {
  if (mode.kind !== "snapshot") throw new Error("not in snapshot mode");
  snapshot ??= fetch(mode.url).then((r) => {
    if (!r.ok) throw new Error("This build has no chain snapshot. Run `npm run snapshot` in web/ before building.");
    return r.json() as Promise<Snapshot>;
  });
  return snapshot;
}

/** The path and query of an upstream URL, the key used by snapshots. */
export function keyOf(url: string): string {
  return url.startsWith(UPSTREAM) ? url.slice(UPSTREAM.length) : url;
}

function jsonResponse(status: number, body: unknown): HttpResponse & { text(): Promise<string> } {
  return { ok: status >= 200 && status < 300, status, statusText: String(status), json: async () => body, text: async () => JSON.stringify(body) };
}

export const netFetch: FetchLike = async (url, init) => {
  const key = keyOf(url);
  if (mode.kind === "snapshot") {
    const snap = await loadSnapshot();
    const hit = snap.responses[key];
    return hit ? jsonResponse(hit.status, hit.body) : jsonResponse(404, { code: 5, message: `not in the snapshot: ${key}` });
  }
  const target = mode.kind === "proxy" && url.startsWith(UPSTREAM) ? mode.base + key : url;
  const res = await politeFetch(target, init as RequestInit);
  if (!recorder) return res;
  const body = await res.json().catch(() => null);
  recorder[key] = { status: res.status, body };
  return jsonResponse(res.status, body);
};

// ---------- EVM JSON-RPC (the ClearingCourt) ----------
// Same three transports: dev and preview forward /evm to the public EVM RPC (no CORS either); VITE_EVM can point at a
// CORS-enabled proxy; the static build answers from the snapshot, keyed by method and params.

export const EVM_UPSTREAM = "https://evm-testnet.qore.host";

export function evmKey(method: string, params: unknown): string {
  return `evm:${method}:${JSON.stringify(params ?? [])}`;
}

function evmEndpoint(): string {
  if (mode.kind === "direct") return EVM_UPSTREAM;
  if (typeof env.VITE_EVM === "string" && env.VITE_EVM) return env.VITE_EVM;
  return "/evm";
}

let rpcId = 0;
/** One JSON-RPC call to the EVM lane through the active transport. Throws the node's error message. */
export async function evmRpc(method: string, params: unknown): Promise<unknown> {
  const key = evmKey(method, params);
  if (mode.kind === "snapshot") {
    const snap = await loadSnapshot();
    const hit = snap.responses[key];
    if (!hit) throw new Error(`not in the snapshot: ${method}`);
    return hit.body;
  }
  const res = await politeFetch(evmEndpoint(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params: params ?? [] }),
  });
  if (!res.ok) throw new Error(`EVM RPC answered ${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  if (recorder) recorder[key] = { status: 200, body: body.result };
  return body.result;
}

/** GET JSON from the REST through the active transport. */
export async function getJson<T>(path: string): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await netFetch(UPSTREAM + path);
  return { ok: res.ok, status: res.status, body: (await res.json()) as T };
}

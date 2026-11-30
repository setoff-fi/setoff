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

export type Mode = { kind: "direct" } | { kind: "proxy"; base: string } | { kind: "snapshot"; url: string };

const env = ((import.meta as unknown as { env?: Record<string, string | boolean | undefined> }).env ?? {}) as Record<string, string | boolean | undefined>;

function defaultMode(): Mode {
  if (typeof window === "undefined") return { kind: "direct" };
  if (typeof env.VITE_REST === "string" && env.VITE_REST) return { kind: "proxy", base: env.VITE_REST.replace(/\/$/, "") };
  if (env.DEV) return { kind: "proxy", base: "/rest" };
  return { kind: "snapshot", url: `${String(env.BASE_URL ?? "./")}snapshot.json` };
}

let mode: Mode = defaultMode();

/** For tests: switch the transport (and forget the recorded copy and any fallback). */
export function setTransport(m: Mode): void {
  mode = m;
  snapshot = undefined;
  recordedCopy = undefined;
  summaryCopy = undefined;
  fallbackSince = undefined;
  resetQueue();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Retries after the first attempt: the recorder (direct) reads hundreds of responses in a row and waits longer. */
const retriesFor = () => (mode.kind === "direct" ? 7 : 4);
const backoffMs = (attempt: number) => (mode.kind === "direct" ? 1000 : 400) * 2 ** attempt + Math.floor(Math.random() * 200);
export const retryableStatus = (status: number) => status === 429 || status >= 500;

// ---------- one polite queue for every live browser read ----------
// The public node rate-limits by client. A live browser page (dev, preview, a proxy) sends at most RATE requests in any
// one second, overall: RATE leave together, the next ones as the second rolls on. The few headline reads (setoff-1's
// rollup, inbox, batches and anchors, the latest block) go to the front of the queue, so the masthead's numbers land
// first. A 429 pauses the whole queue (Retry-After, else an exponential back-off) and the request is sent again:
// nothing is shown to the reader, and the recorded figures stay, labelled as recorded, until the live answer lands.

export const RATE = 2;
/** The second RATE applies to, with a margin for timer and network jitter. */
const WINDOW_MS = 1100;
const HEADLINE = /\/rdk\/v1\/(?:rollup|inbox|batches)\/setoff-1(?:$|\?)|\/multilayer\/v1\/anchors\/setoff-1$|\/blocks\/latest$|"eth_blockNumber"/;
/** A headline read (setoff-1's rollup, inbox, batches and anchors, the latest block): it jumps the queue. */
export const isHeadline = (url: string, body?: unknown) => HEADLINE.test(url) || (typeof body === "string" && HEADLINE.test(body));

let pausedUntil = 0;
const waiting: { headline: boolean; go: () => void }[] = [];
let pumpTimer: ReturnType<typeof setTimeout> | undefined;
/** When the requests of the last second left the queue. */
let recent: number[] = [];

/** True when live reads go through the queue: a browser page with a live transport. */
const queued = () => typeof window !== "undefined" && mode.kind === "proxy";

function pump(): void {
  pumpTimer = undefined;
  const now = Date.now();
  recent = recent.filter((t) => t > now - WINDOW_MS);
  while (waiting.length && recent.length < RATE && now >= pausedUntil) {
    const i = waiting.findIndex((w) => w.headline);
    const next = waiting.splice(i >= 0 ? i : 0, 1)[0];
    recent.push(now);
    next.go();
  }
  if (!waiting.length) return;
  const slot = recent.length < RATE ? now : recent[0] + WINDOW_MS;
  pumpTimer = setTimeout(pump, Math.max(pausedUntil, slot) - now + 1);
}

/** Waits for this request's turn in the queue (at once outside a live browser page). */
function turn(headline: boolean): Promise<void> {
  if (!queued()) return Promise.resolve();
  return new Promise((go) => {
    waiting.push({ headline, go });
    // Every read asked for in the same tick is queued before the first leaves, so a headline read can go first.
    pumpTimer ??= setTimeout(pump, 0);
  });
}

/** After a 429: no request leaves the queue for `ms`. */
function pause(ms: number): void {
  if (queued()) pausedUntil = Math.max(pausedUntil, Date.now() + ms);
}

/** For tests: an empty queue. */
export function resetQueue(): void {
  pausedUntil = 0;
  waiting.length = 0;
  recent = [];
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpTimer = undefined;
}

/**
 * fetch, retried with exponential back-off when the public node answers 429 or a 5xx, or the connection drops. Every
 * live transport (browser and scripts); in a live browser page every attempt waits its turn in the queue above. A
 * reply that is still refused after the retries is returned as is.
 */
async function politeFetch(url: string, init?: RequestInit): Promise<Response> {
  const headline = isHeadline(url, init?.body);
  for (let attempt = 0; ; attempt++) {
    await turn(headline);
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (e) {
      if (attempt >= retriesFor()) throw e;
      await sleep(backoffMs(attempt));
      continue;
    }
    if (!retryableStatus(res.status) || attempt >= retriesFor()) return res;
    // The node also answers 429 when a reply would pass its 10 MB gRPC cap (ResourceExhausted): final, not a rate limit.
    if (res.status === 429 && /larger than max/.test(await res.clone().text().catch(() => ""))) return res;
    const after = Number(res.headers.get("retry-after"));
    const wait = Number.isFinite(after) && after > 0 ? after * 1000 : backoffMs(attempt);
    if (res.status === 429) pause(wait);
    await sleep(wait);
  }
}

// ---------- the recorded copy, when a live read fails ----------
// A browser reading live (dev, preview, a proxy) that still gets no answer after the retries reads the same response
// from the recording shipped with the page (public/snapshot.json, made by `npm run snapshot`), if it holds it. For a
// minute after such a fallback, EVM reads try the recording first, so the windows of one page read stay consistent
// (they are keyed by the latest block the recording saw). The masthead says when this happened.

let recordedCopy: Promise<Snapshot | undefined> | undefined;
let fallbackSince: number | undefined;
const FALLBACK_MS = 60_000;
const fallbackListeners = new Set<(recordedAt: string) => void>();

function recording(): Promise<Snapshot | undefined> {
  const url = mode.kind === "snapshot" ? mode.url : `${String(env.BASE_URL ?? "./")}snapshot.json`;
  recordedCopy ??= fetch(url)
    .then((r) => (r.ok ? (r.json() as Promise<Snapshot>) : undefined))
    .catch(() => undefined);
  return recordedCopy;
}

/** Called with the recording's time whenever live reads start falling back to it. */
export function onFallback(fn: (recordedAt: string) => void): () => void {
  fallbackListeners.add(fn);
  return () => fallbackListeners.delete(fn);
}

/** True for a minute after a live read fell back to the recording. */
export function fallbackActive(now = Date.now()): boolean {
  return fallbackSince !== undefined && now - fallbackSince < FALLBACK_MS;
}

/** The recorded response for `key`, only for a live browser read (never for the recorder or the static build). */
async function fromRecording(key: string): Promise<{ status: number; body: unknown } | undefined> {
  if (typeof window === "undefined" || mode.kind !== "proxy") return undefined;
  const snap = await recording();
  const hit = snap?.responses[key];
  if (!hit || !snap) return undefined;
  const fresh = !fallbackActive();
  fallbackSince = Date.now();
  if (fresh) for (const fn of fallbackListeners) fn(snap.recordedAt);
  return hit;
}
let snapshot: Promise<Snapshot> | undefined;
let recorder: Snapshot["responses"] | undefined;

export function dataSource(): "live" | "snapshot" {
  return mode.kind === "snapshot" ? "snapshot" : "live";
}

// ---------- the recording's stamp and summary ----------
// public/summary.json (scripts/snapshot-summary.ts, the last step of `npm run snapshot`): a few kB written from the
// recording (public/snapshot.json, ≈ 50 MB) right after it, with its one stamp (when it was written, the latest block
// it read). The masthead, the home page's strip and the network page read it; the full recording is fetched only when
// a page reads a response from it.

/** When the recording was made and the latest native block it read: one stamp for every page. */
export interface Stamp {
  recordedAt: string;
  block: number;
}

let summaryCopy: Promise<(Stamp & Record<string, unknown>) | undefined> | undefined;

function summaryUrl(): string {
  return mode.kind === "snapshot" ? mode.url.replace(/snapshot\.json$/, "summary.json") : `${String(env.BASE_URL ?? "./")}summary.json`;
}

/** public/summary.json, if this build ships one (undefined for the recorder, or when it is missing or malformed). */
export function loadSummary(): Promise<(Stamp & Record<string, unknown>) | undefined> {
  if (typeof window === "undefined" && mode.kind !== "snapshot") return Promise.resolve(undefined);
  summaryCopy ??= fetch(summaryUrl())
    .then((r) => (r.ok ? r.json() : undefined))
    .then((b: unknown) => {
      const s = b as Partial<Stamp> | undefined;
      return s && typeof s.recordedAt === "string" && typeof s.block === "number" ? (s as Stamp & Record<string, unknown>) : undefined;
    })
    .catch(() => undefined);
  return summaryCopy;
}

/** The recording's stamp: from the summary, else from the full recording. */
export async function recordingStamp(): Promise<Stamp | undefined> {
  const s = await loadSummary();
  if (s) return { recordedAt: s.recordedAt, block: s.block };
  const at = mode.kind === "snapshot" ? (await loadSnapshot()).recordedAt : (await recording())?.recordedAt;
  return at ? { recordedAt: at, block: 0 } : undefined;
}

/** When the static copy's recording was made (undefined on a live transport). */
export async function snapshotTime(): Promise<string | undefined> {
  return mode.kind === "snapshot" ? (await recordingStamp())?.recordedAt : undefined;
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
  let res: Response;
  try {
    res = await politeFetch(target, init as RequestInit);
  } catch (e) {
    const hit = await fromRecording(key);
    if (hit) return jsonResponse(hit.status, hit.body);
    throw e;
  }
  if (retryableStatus(res.status)) {
    const hit = await fromRecording(key);
    if (hit) return jsonResponse(hit.status, hit.body);
  }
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
const rateLimited = (m: string) => /\b429\b|rate.?limit|too many requests/i.test(m);

async function evmLive(method: string, params: unknown): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    // Spaced with every other live read by politeFetch's queue (at most RATE a second from a browser page).
    const res = await politeFetch(evmEndpoint(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params: params ?? [] }),
    });
    if (!res.ok) throw new Error(`EVM RPC answered ${res.status}`);
    const body = (await res.json()) as { result?: unknown; error?: { message: string } };
    // A rate limit can also come back as a JSON-RPC error inside a 200: retried like a 429.
    if (body.error && rateLimited(body.error.message) && attempt < retriesFor()) {
      const wait = backoffMs(attempt);
      pause(wait);
      await sleep(wait);
      continue;
    }
    if (body.error) throw new Error(body.error.message);
    return body.result;
  }
}

/**
 * One JSON-RPC call to the EVM lane through the active transport, retried with back-off on 429, 5xx and dropped
 * connections; in a live browser read, the recorded response if the node still does not answer. Throws the node's
 * error message (a revert is not retried and has no fallback).
 */
export async function evmRpc(method: string, params: unknown): Promise<unknown> {
  const key = evmKey(method, params);
  if (mode.kind === "snapshot") {
    const snap = await loadSnapshot();
    const hit = snap.responses[key];
    if (!hit) throw new Error(`not in the snapshot: ${method}`);
    return hit.body;
  }
  if (fallbackActive()) {
    const hit = await fromRecording(key);
    if (hit) return hit.body;
  }
  let result: unknown;
  try {
    result = await evmLive(method, params);
  } catch (e) {
    const m = (e as Error).message;
    const transient = /EVM RPC answered (429|5\d\d)/.test(m) || rateLimited(m) || /fetch|network|timed? ?out|ECONNRESET/i.test(m);
    const hit = transient ? await fromRecording(key) : undefined;
    if (hit) return hit.body;
    throw e;
  }
  if (recorder) recorder[key] = { status: 200, body: result };
  return result;
}

/** GET JSON from the REST through the active transport. */
export async function getJson<T>(path: string): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await netFetch(UPSTREAM + path);
  return { ok: res.ok, status: res.status, body: (await res.json()) as T };
}

// ---------- recorded first, then live ----------
// A page reads twice: once from the recording shipped with the page (instant: no network but one static file), then
// live through the transport in the background. The source is passed down explicitly, so one page's recorded pass and
// another's live poll never mix.

/** "auto": the active transport (with its fallbacks); "recorded": only the recording, a miss throws NotRecorded. */
export type Source = "auto" | "recorded";

export class NotRecorded extends Error {}

/**
 * True when a page should first render from the recording, then read again: live through a browser transport (dev,
 * a proxy), or, in the static build, the same recording with every signature re-checked in this browser.
 */
export function recordedFirst(): boolean {
  return typeof window !== "undefined" && mode.kind !== "direct";
}

/** When the recording shipped with the page was made. */
export async function recordingTime(): Promise<string | undefined> {
  return (await recordingStamp())?.recordedAt;
}

async function recordedHit(key: string): Promise<{ status: number; body: unknown }> {
  const snap = mode.kind === "snapshot" ? await loadSnapshot() : await recording();
  const hit = snap?.responses[key];
  if (!hit) throw new NotRecorded(`not in the recording: ${key}`);
  return hit;
}

/** netFetch for a source: "recorded" answers from the recording only. */
export function fetchFrom(source: Source): FetchLike {
  if (source === "auto") return netFetch;
  return async (url) => {
    const hit = await recordedHit(keyOf(url));
    return jsonResponse(hit.status, hit.body);
  };
}

/** evmRpc for a source: "recorded" answers from the recording only. */
export async function evmRpcFrom(source: Source, method: string, params: unknown): Promise<unknown> {
  if (source === "auto") return evmRpc(method, params);
  return (await recordedHit(evmKey(method, params))).body;
}

/** getJson for a source. */
export async function getJsonFrom<T>(source: Source, path: string): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await fetchFrom(source)(UPSTREAM + path);
  return { ok: res.ok, status: res.status, body: (await res.json()) as T };
}

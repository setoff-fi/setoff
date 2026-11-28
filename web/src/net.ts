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
  const res = await fetch(target, init as RequestInit);
  if (!recorder) return res;
  const body = await res.json().catch(() => null);
  recorder[key] = { status: res.status, body };
  return jsonResponse(res.status, body);
};

/** GET JSON from the REST through the active transport. */
export async function getJson<T>(path: string): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await netFetch(UPSTREAM + path);
  return { ok: res.ok, status: res.status, body: (await res.json()) as T };
}

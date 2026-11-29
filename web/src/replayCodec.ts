// JSON for a replay (Map, bigint and Uint8Array tagged), so the snapshot can ship the outsider's replay of its inbox
// and a page can render it at once, before re-checking every signature itself (public/replay.json).
import type { Replay } from "@setoff/core";

type Tagged = { $n: string } | { $b: string } | { $m: [unknown, unknown][] };

const toB64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function encodeReplay(r: Replay): string {
  return JSON.stringify(r, function (this: Record<string, unknown>, k: string) {
    const v = this[k]; // the raw value (a Map or a Uint8Array before any toJSON)
    if (typeof v === "bigint") return { $n: v.toString() } satisfies Tagged;
    if (v instanceof Uint8Array) return { $b: toB64(v) } satisfies Tagged;
    if (v instanceof Map) return { $m: [...v.entries()] } satisfies Tagged;
    return v;
  });
}

function revive(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(revive);
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1) {
    if (typeof o.$n === "string") return BigInt(o.$n);
    if (typeof o.$b === "string") return fromB64(o.$b);
    if (Array.isArray(o.$m)) return new Map((o.$m as [unknown, unknown][]).map(([a, b]) => [revive(a), revive(b)]));
  }
  for (const key of keys) o[key] = revive(o[key]);
  return o;
}

export function decodeReplay(json: string): Replay {
  return revive(JSON.parse(json)) as Replay;
}

/** public/replay.json: the outsider's replay of the snapshot's inbox, tied to that inbox. */
export interface RecordedReplay {
  recordedAt: string;
  /** The inbox the replay is of: its length and its last entry's transaction. */
  entries: number;
  lastTx: string;
  operator: string;
  outsider: string; // encodeReplay
}

// The log of `npm run demo` (ops/src/demo.ts), turned into a timeline the Demo page can play, scrub and stream.
// One run: open → epoch keys → sealed obligations → statement → co-signatures → net transfers → anchored batch.

import { PERSONAS } from "./config.ts";

export type Phase = "open" | "keys" | "obligations" | "statement" | "cosign" | "pay" | "batch" | "done";

export const PHASES: { id: Phase; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "keys", label: "Epoch keys" },
  { id: "obligations", label: "Sealed obligations" },
  { id: "statement", label: "Net plan" },
  { id: "cosign", label: "Co-signatures" },
  { id: "pay", label: "Net transfers" },
  { id: "batch", label: "Anchored batch" },
];

/** The roles demo.ts names, with their scenario names (config.ts PERSONAS, deployments/personas.json). */
export const ROLE_NAMES: Record<string, string> = {
  ...Object.fromEntries(PERSONAS.map((p) => [p.member, p.name])),
  operator: "Operator",
  watchtower: "Watchtower",
  "watchtower-2": "Watchtower 2",
  "watchtower-3": "Watchtower 3",
  observer: "Observer",
};

export const roleName = (r: string) => ROLE_NAMES[r] ?? r;
/** Replaces every role id in a sentence with its scenario name. */
export const withNames = (s: string) => s.replace(/\b(member-[a-h]|watchtower(?:-\d)?|observer)\b/g, (m) => roleName(m));

export interface RecordedRun {
  /** ISO date of the run (the log's clock is UTC, time of day only). */
  recordedAt: string;
  source?: string;
  lines: string[];
}

export type DemoEvent =
  | { kind: "step"; t: number; clock: string; title: string; phase: Phase }
  | { kind: "post"; t: number; clock: string; phase: Phase; actor: string; what: PostWhat; bytes: number; txHash: string; text: string }
  | { kind: "plan"; t: number; clock: string; epoch: number; obligations: number; payments: number }
  | { kind: "batch"; t: number; clock: string; batch: number; entries: number; txHash: string }
  | { kind: "summary"; t: number; clock: string; epoch: number; obligations: number; grossQor: number; payments: number; settledQor: number }
  | { kind: "outsider"; t: number; clock: string; sealed: number; readable: number }
  | { kind: "note"; t: number; clock: string; text: string };

export type PostWhat =
  | { type: "open"; epoch: number }
  | { type: "key"; epoch: number; to: string; registryKey?: string }
  | { type: "sealed"; debtor: string; creditor: string }
  | { type: "statement"; epoch: number }
  | { type: "cosign"; epoch: number; hashPrefix: string; court?: string }
  | { type: "transfer"; index: number; qor: number; to: string }
  | { type: "other"; label: string };

const CLOCK = /^(\d\d):(\d\d):(\d\d)\s+(.*)$/;

function seconds(h: string, m: string, s: string) {
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

function postWhat(label: string): PostWhat {
  let m: RegExpMatchArray | null;
  if ((m = label.match(/^EPOCH_OPEN (\d+)$/))) return { type: "open", epoch: Number(m[1]) };
  // "EPOCH_KEY 12 → member-a (registry key dd110ac1a274)": sealed to the member's key in the on-chain KEM registry.
  if ((m = label.match(/^EPOCH_KEY (\d+) → (\S+)(?: \(registry key ([0-9a-f]+)\))?$/))) {
    return { type: "key", epoch: Number(m[1]), to: m[2], ...(m[3] ? { registryKey: m[3] } : {}) };
  }
  if ((m = label.match(/^SEALED obligation \((\S+) owes (\S+)\)$/))) return { type: "sealed", debtor: m[1], creditor: m[2] };
  if ((m = label.match(/^STATEMENT (\d+)$/))) return { type: "statement", epoch: Number(m[1]) };
  // "COSIGN 12 for court 0xCed7212d… (921027540902…)": the co-signature names the ClearingCourt (court v4 form).
  if ((m = label.match(/^COSIGN (\d+)(?: for court (\S+?)…?)? \(([0-9a-f]+)…?\)$/))) {
    return { type: "cosign", epoch: Number(m[1]), hashPrefix: m[3], ...(m[2] ? { court: m[2] } : {}) };
  }
  if ((m = label.match(/^qledger transfer #(\d+): ([\d.]+) QOR to (\S+?)…?$/))) return { type: "transfer", index: Number(m[1]), qor: Number(m[2]), to: m[3] };
  return { type: "other", label };
}

const PHASE_OF: Record<PostWhat["type"], Phase> = {
  open: "open", key: "keys", sealed: "obligations", statement: "statement", cosign: "cosign", transfer: "pay", other: "open",
};

function stepPhase(title: string): Phase {
  if (/opens the epoch/.test(title)) return "open";
  if (/obligation/.test(title)) return "obligations";
  if (/net payment plan/.test(title)) return "statement";
  if (/co-signs/.test(title)) return "cosign";
  if (/pays its net/.test(title)) return "pay";
  if (/batch/.test(title)) return "batch";
  return "open";
}

/**
 * Parses demo.ts output. Lines without a clock (stack traces, npm noise) are ignored. `t` is seconds since the first
 * clocked line (wraps past midnight).
 */
export function parseDemoLog(lines: string[]): DemoEvent[] {
  const out: DemoEvent[] = [];
  let t0: number | undefined;
  let last = 0;
  for (const raw of lines) {
    const m = raw.trim().match(CLOCK);
    if (!m) continue;
    const clock = `${m[1]}:${m[2]}:${m[3]}`;
    let s = seconds(m[1], m[2], m[3]);
    t0 ??= s;
    let t = s - t0;
    if (t < last - 43_200) t += 86_400;
    last = t;
    const body = m[4];
    let x: RegExpMatchArray | null;
    if ((x = body.match(/^── (.*)$/))) {
      out.push({ kind: "step", t, clock, title: x[1], phase: stepPhase(x[1]) });
    } else if ((x = body.match(/^(\S+) posted (.+) \((\d+) B\) ([0-9A-Fa-f]{64})$/))) {
      const what = postWhat(x[2]);
      out.push({ kind: "post", t, clock, phase: PHASE_OF[what.type], actor: x[1], what, bytes: Number(x[3]), txHash: x[4].toUpperCase(), text: body });
    } else if ((x = body.match(/^batch (\d+) submitted \((\d+) entries[^)]*\) ([0-9A-Fa-f]{64})$/))) {
      out.push({ kind: "batch", t, clock, batch: Number(x[1]), entries: Number(x[2]), txHash: x[3].toUpperCase() });
    } else if ((x = body.match(/^epoch (\d+): (\d+) obligations, ([\d.]+) QOR gross → (\d+) payments?, ([\d.]+) QOR on the ledger$/))) {
      out.push({ kind: "summary", t, clock, epoch: Number(x[1]), obligations: Number(x[2]), grossQor: Number(x[3]), payments: Number(x[4]), settledQor: Number(x[5]) });
    } else if ((x = body.match(/^epoch (\d+): (\d+) obligations → (\d+) payments?/))) {
      out.push({ kind: "plan", t, clock, epoch: Number(x[1]), obligations: Number(x[2]), payments: Number(x[3]) });
    } else if ((x = body.match(/^an outsider replaying the same inbox sees (\d+) sealed posts? and (\d+) readable obligations?$/))) {
      out.push({ kind: "outsider", t, clock, sealed: Number(x[1]), readable: Number(x[2]) });
    } else {
      out.push({ kind: "note", t, clock, text: body });
    }
  }
  return out;
}

export interface RunFacts {
  epoch?: number;
  batch?: number;
  duration: number;
  summary?: Extract<DemoEvent, { kind: "summary" }>;
  outsider?: Extract<DemoEvent, { kind: "outsider" }>;
  complete: boolean;
}

export function runFacts(events: DemoEvent[]): RunFacts {
  const open = events.find((e) => e.kind === "post" && e.what.type === "open");
  const batch = events.find((e) => e.kind === "batch") as Extract<DemoEvent, { kind: "batch" }> | undefined;
  const summary = events.find((e) => e.kind === "summary") as RunFacts["summary"];
  const outsider = events.find((e) => e.kind === "outsider") as RunFacts["outsider"];
  return {
    epoch: open && open.kind === "post" && open.what.type === "open" ? open.what.epoch : summary?.epoch,
    batch: batch?.batch,
    duration: events.length ? events[events.length - 1].t : 0,
    summary,
    outsider,
    complete: !!summary && !!batch,
  };
}

/** The phase the run is in at time `t`: the phase of the last step or post at or before `t`; "done" once the batch landed. */
export function phaseAt(events: DemoEvent[], t: number): Phase | undefined {
  let p: Phase | undefined;
  for (const e of events) {
    if (e.t > t) break;
    if (e.kind === "step" || e.kind === "post") p = e.phase;
    if (e.kind === "batch") p = "batch";
    if (e.kind === "summary") p = "done";
  }
  return p;
}

/** The time each phase starts (its first step or post), to seek to it. */
export function phaseStarts(events: DemoEvent[]): Partial<Record<Phase, number>> {
  const out: Partial<Record<Phase, number>> = {};
  for (const e of events) {
    const p = e.kind === "step" || e.kind === "post" ? e.phase : e.kind === "batch" ? "batch" : e.kind === "summary" ? "done" : undefined;
    if (p && out[p] === undefined) out[p] = e.t;
  }
  return out;
}

/** "1:05" from 65 seconds. */
export function mmss(s: number): string {
  const v = Math.max(0, Math.floor(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
}

/** Share of the gross that never moved, in whole percent. */
export function neverMoved(grossQor: number, settledQor: number): number {
  return grossQor > 0 ? Math.round((1 - settledQor / grossQor) * 100) : 0;
}

export type PostEvent = Extract<DemoEvent, { kind: "post" }>;
export type BatchEvent = Extract<DemoEvent, { kind: "batch" }>;

/** One line of the stage: single posts, the epoch keys and the co-signatures grouped, and the batch. */
export type DemoRow =
  | { id: string; kind: "post"; t: number; post: PostEvent }
  | { id: string; kind: "keys"; t: number; posts: PostEvent[] }
  | { id: string; kind: "cosigns"; t: number; posts: PostEvent[] }
  | { id: string; kind: "batch"; t: number; batch: BatchEvent };

export function demoRows(events: DemoEvent[]): DemoRow[] {
  const rows: DemoRow[] = [];
  for (const e of events) {
    if (e.kind === "batch") rows.push({ id: `batch-${e.batch}`, kind: "batch", t: e.t, batch: e });
    if (e.kind !== "post") continue;
    const group = e.what.type === "key" ? "keys" : e.what.type === "cosign" ? "cosigns" : undefined;
    const prev = rows[rows.length - 1];
    if (group && prev?.kind === group) prev.posts.push(e);
    else if (group) rows.push({ id: `${group}-${e.txHash}`, kind: group, t: e.t, posts: [e] });
    else rows.push({ id: e.txHash, kind: "post", t: e.t, post: e });
  }
  return rows;
}

/** Extracts the fenced log of an evidence/epoch-N-demo.md file. */
export function linesFromMarkdown(md: string): string[] {
  const m = md.match(/```\n([\s\S]*?)```/);
  return m ? m[1].split("\n").filter((l) => l.trim()) : [];
}

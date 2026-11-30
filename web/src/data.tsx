// One shared, gently polled view of setoff-1: chain snapshot, verified inbox, outsider replay and (when a key is
// given) the member replay. Polling stops while the tab is hidden.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pqcKeyFrom, readInbox, readSnapshot, type ChainEntry, type Snapshot } from "./chain.ts";
import { dataSource, recordedFirst, recordingTime, type Source } from "./net.ts";
import { POLL_MS } from "./config.ts";
import type { Replay } from "@setoff/core";
import { replayWith, seedBytes } from "./replayCtx.ts";
import { decodeReplay, type RecordedReplay } from "./replayCodec.ts";
import type { FromWorker, ToWorker } from "./replay-worker.ts";

export interface Reader {
  address: string;
  sealSeedHex: string;
  label: string;
}

interface State {
  snapshot?: Snapshot;
  entries?: ChainEntry[];
  outsider?: Replay;
  member?: Replay;
  memberError?: string;
  error?: string;
  loading: boolean;
  updatedAt?: number;
  /** Where the data on screen came from: the recording shipped with the page (while the live read runs) or the chain. */
  freshness?: Freshness;
  reader?: Reader;
  setReader(r: Reader | undefined): void;
  refresh(): void;
  /** Start reading (the static copy reads its ≈ 50 MB recording only once a page asks: see useChain). */
  want(): void;
  /** The rollup, its inbox head and the latest block, read live (they land before the inbox and its replay). */
  headline?: Headline;
}

const Ctx = createContext<State | undefined>(undefined);

/** The chain's headline read live: the rollup, its inbox, batches and anchors, the latest block; `at` when it landed. */
export interface Headline {
  snapshot: Snapshot;
  at: number;
}

/** "recorded": the recording shipped with the page, `recordedAt`; "live": read from the chain. */
export interface Freshness {
  source: "recorded" | "live";
  recordedAt?: string;
  /** A live read is under way (the recording is shown meanwhile). */
  pending?: boolean;
}

/**
 * Read twice when the page can, at the same time: from the recording shipped with it (`show` gets it, labelled with
 * when it was recorded, unless the live answer is already there) and live. A recorded pass that cannot answer (the
 * recording lacks a read) is skipped silently. Returns the live result, or throws the live error.
 */
export async function recordedThenLive<T>(read: (source: Source) => Promise<T>, show: (value: T, f: Freshness) => void, firstPass = true): Promise<T> {
  let landed = false;
  const live = read("auto");
  if (firstPass && recordedFirst()) {
    const recorded = Promise.all([read("recorded"), recordingTime()]).then(
      ([v, recordedAt]) => {
        if (!landed) show(v, { source: "recorded", recordedAt, pending: true });
      },
      () => undefined, // not in the recording: the live read fills the page
    );
    // The recorded pass is shown first when both are ready together (a recorded answer never replaces a live one).
    await Promise.race([recorded, live.then(() => undefined, () => undefined)]);
  }
  const v = await live;
  landed = true;
  // The static build has no live transport: what it reads is the recording.
  show(v, dataSource() === "snapshot" ? { source: "recorded", recordedAt: await recordingTime().catch(() => undefined) } : { source: "live" });
  return v;
}

export { seedBytes };

// ---------- the replay, off the page's thread ----------

let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, { resolve(r: Replay): void; reject(e: Error): void; pqcKey(a: string): Promise<Uint8Array | undefined> }>();

function replayWorker(): Worker | undefined {
  if (worker || typeof window === "undefined" || typeof Worker === "undefined") return worker;
  try {
    worker = new Worker(new URL("./replay-worker.ts", import.meta.url), { type: "module" });
  } catch {
    return undefined;
  }
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    if (m.type === "key") {
      const job = pending.get(m.id);
      const answer = (key?: Uint8Array) => worker!.postMessage({ type: "key", req: m.req, key } satisfies ToWorker);
      if (!job) return answer(undefined);
      void job.pqcKey(m.address).then(answer, () => answer(undefined));
      return;
    }
    const job = pending.get(m.id);
    pending.delete(m.id);
    if (m.type === "done") job?.resolve(m.replay as Replay);
    else job?.reject(new Error(m.message));
  };
  return worker;
}

// One replay per (source, inbox head, operator, reader): a poll that finds no new entry does not re-check every signature.
const memo = new Map<string, Promise<Replay>>();

let shipped: Promise<RecordedReplay | undefined> | undefined;
/** public/replay.json (npm run snapshot:replay): the outsider's replay of the snapshot's inbox, if this build ships it. */
function shippedReplay(): Promise<RecordedReplay | undefined> {
  const base = String((import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "./");
  shipped ??= fetch(`${base}replay.json`).then((r) => (r.ok ? (r.json() as Promise<RecordedReplay>) : undefined)).catch(() => undefined);
  return shipped;
}

/**
 * The inbox replayed as an outsider or as `reader`, keys read through `source`; in a browser, in a Web Worker. A
 * recorded pass of the outsider uses the replay shipped with the page when it is of the same inbox (the live pass then
 * re-checks every signature in this browser).
 */
export function replayAs(entries: ChainEntry[], operator: string, reader?: Reader, source: Source = "auto"): Promise<Replay> {
  const last = entries.at(-1);
  const k = `${source}|${entries.length}|${last?.txHash ?? ""}|${operator}|${reader?.address ?? ""}|${reader?.sealSeedHex ?? ""}`;
  if (memo.has(k)) return memo.get(k)!;
  if (source === "recorded" && !reader) {
    const p = shippedReplay().then((s) =>
      s && s.entries === entries.length && s.lastTx === (last?.txHash ?? "") && s.operator === operator ? decodeReplay(s.outsider) : computeReplay(entries, operator, undefined, source),
    );
    memo.set(k, p);
    p.catch(() => memo.delete(k));
    return p;
  }
  const p = computeReplay(entries, operator, reader, source);
  memo.set(k, p);
  p.catch(() => memo.delete(k));
  if (memo.size > 12) memo.delete(memo.keys().next().value!);
  return p;
}

function computeReplay(entries: ChainEntry[], operator: string, reader: Reader | undefined, source: Source): Promise<Replay> {
  const pqcKey = pqcKeyFrom(source);
  const readerKey = reader ? { address: reader.address, sealSeedHex: reader.sealSeedHex } : undefined;
  const w = replayWorker();
  if (!w) return replayWith(entries, operator, readerKey, pqcKey);
  return new Promise<Replay>((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject, pqcKey });
    w.postMessage({ type: "replay", id, entries, operator, reader: readerKey } satisfies ToWorker);
  });
}

export function ChainProvider({ children }: { children: ReactNode }) {
  const [s, set] = useState<Omit<State, "setReader" | "refresh" | "want">>({ loading: true });
  const [reader, setReader] = useState<Reader | undefined>();
  const [headline, setHeadline] = useState<Headline>();
  const [tick, setTick] = useState(0);
  // The static copy reads nothing until a page needs the rollup's data (useChain): the masthead and the home page
  // read public/summary.json instead. A live page reads the chain from the start.
  const [wanted, setWanted] = useState(() => dataSource() !== "snapshot");
  const want = useCallback(() => setWanted(true), []);
  const busy = useRef(false);
  const shown = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const read = async (source: Source) => {
        const snapshot = await readSnapshot(source);
        // The headline numbers land as soon as these few reads do, before the inbox and its replay.
        if (source === "auto" && dataSource() === "live") setHeadline({ snapshot, at: Date.now() });
        const entries = await readInbox(snapshot.inbox, source);
        const outsider = await replayAs(entries, snapshot.rollup.creator, undefined, source);
        let member: Replay | undefined, memberError: string | undefined;
        if (reader) {
          try {
            member = await replayAs(entries, snapshot.rollup.creator, reader, source);
          } catch (e) {
            memberError = (e as Error).message;
          }
        }
        return { snapshot, entries, outsider, member, memberError };
      };
      // Only the first read of the page goes through the recording; the polls after it read live.
      await recordedThenLive(read, (v, freshness) => {
        shown.current = true;
        set({ ...v, loading: false, updatedAt: freshness.source === "live" ? Date.now() : undefined, freshness });
      }, !shown.current);
    } catch (e) {
      set((p) => ({ ...p, loading: false, error: (e as Error).message }));
    } finally {
      busy.current = false;
    }
  }, [reader]);

  useEffect(() => {
    if (!wanted) return;
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [load, tick, wanted]);

  const value = useMemo<State>(() => ({ ...s, headline, reader, setReader, want, refresh: () => setTick((t) => t + 1) }), [s, headline, reader, want]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The rollup's data; starts the read (on the static copy, the full recording) if no page has yet. */
export function useChain(): State {
  const v = usePassiveChain();
  const { want } = v;
  useEffect(want, [want]);
  return v;
}

/** The rollup's data if a page has read it, without starting the read (the masthead, the home page). */
export function usePassiveChain(): State {
  const v = useContext(Ctx);
  if (!v) throw new Error("useChain outside ChainProvider");
  return v;
}

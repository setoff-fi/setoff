// One shared, gently polled view of setoff-1: chain snapshot, verified inbox, outsider replay and (when a key is
// given) the member replay. Polling stops while the tab is hidden.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { sealKeysFromSeed } from "@qorechain/qoreseal";
import { replay, type Replay } from "@setoff/core";
import { pqcKey, readInbox, readSnapshot, type ChainEntry, type Snapshot } from "./chain.ts";
import { CHAIN_ID, COSIGN_COURT, EARLIER_COURTS, POLL_MS, ROLLUP_ID, WATCHTOWER, WATCHTOWERS } from "./config.ts";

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
  reader?: Reader;
  setReader(r: Reader | undefined): void;
  refresh(): void;
}

const Ctx = createContext<State | undefined>(undefined);

export function seedBytes(hexSeed: string): Uint8Array {
  const s = hexSeed.trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(s)) throw new Error("A QoreSeal seed is 32 bytes: 64 hexadecimal characters.");
  return Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));
}

export async function replayAs(entries: ChainEntry[], operator: string, reader?: Reader): Promise<Replay> {
  return replay(
    {
      chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator, watchtower: WATCHTOWER, watchtowers: WATCHTOWERS, court: COSIGN_COURT, courts: EARLIER_COURTS, pqcKey,
      reader: reader ? { address: reader.address, keys: sealKeysFromSeed(seedBytes(reader.sealSeedHex)) } : undefined,
    },
    entries,
  );
}

export function ChainProvider({ children }: { children: ReactNode }) {
  const [s, set] = useState<Omit<State, "setReader" | "refresh">>({ loading: true });
  const [reader, setReader] = useState<Reader | undefined>();
  const [tick, setTick] = useState(0);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const snapshot = await readSnapshot();
      const entries = await readInbox(snapshot.inbox);
      const outsider = await replayAs(entries, snapshot.rollup.creator);
      let member: Replay | undefined, memberError: string | undefined;
      if (reader) {
        try {
          member = await replayAs(entries, snapshot.rollup.creator, reader);
        } catch (e) {
          memberError = (e as Error).message;
        }
      }
      set({ snapshot, entries, outsider, member, memberError, loading: false, updatedAt: Date.now() });
    } catch (e) {
      set((p) => ({ ...p, loading: false, error: (e as Error).message }));
    } finally {
      busy.current = false;
    }
  }, [reader]);

  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [load, tick]);

  const value = useMemo<State>(() => ({ ...s, reader, setReader, refresh: () => setTick((t) => t + 1) }), [s, reader]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useChain(): State {
  const v = useContext(Ctx);
  if (!v) throw new Error("useChain outside ChainProvider");
  return v;
}

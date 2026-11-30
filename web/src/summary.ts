// public/summary.json: what the first screen of each page needs from the recording, written by
// scripts/snapshot-summary.ts (the last step of `npm run snapshot`) from public/snapshot.json, public/replay.json and
// public/stark/chain/index.json. One stamp (recordedAt, block) for the whole hosted app.
import { loadSummary, type Stamp } from "./net.ts";
import type { StarkStrip } from "./landing.ts";
import type { RegistryView } from "./registry.ts";

/** setoff-1's batches re-executed (qledger-v1) from the recorded inbox; each state root compared with the chain's. */
export interface Reexecution {
  inbox: number;
  batches: number;
  reproduced: number;
  /** Batch indices whose re-executed root differs from the one the chain holds. */
  differ: number[];
}

export interface Summary extends Stamp {
  rollup: string;
  inbox: number;
  batches: { total: number; finalized: number };
  anchors: number;
  /** The home page's strip, its bigints as decimal strings. */
  strip: Omit<StarkStrip, "latest" | "recordedAt" | "partial"> & { latest: Omit<StarkStrip["latest"], "gas" | "block"> & { gas: string; block: string } };
  /** Epochs opened in setoff-1's inbox (every opening, as docs:numbers counts them). */
  epochs: number;
  registry: Omit<RegistryView, "entries" | "rollups"> & { rollups: (Omit<RegistryView["rollups"][number], "latest"> & { latest: string })[] };
  setoff1: Reexecution;
}

export function summaryStrip(s: Summary): StarkStrip {
  return { ...s.strip, latest: { ...s.strip.latest, gas: BigInt(s.strip.latest.gas), block: BigInt(s.strip.latest.block) }, recordedAt: s.recordedAt };
}

export function summaryRegistry(s: Summary): RegistryView {
  return { ...s.registry, entries: [], rollups: s.registry.rollups.map((r) => ({ ...r, latest: BigInt(r.latest) })) };
}

/** The summary shipped with the page, if it has one. */
export async function readSummary(): Promise<Summary | undefined> {
  const s = await loadSummary();
  return s && typeof s.inbox === "number" && s.strip && s.registry && s.setoff1 ? (s as unknown as Summary) : undefined;
}

/** "2026-11-30 08:12 UTC". */
export function utc(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** "recorded at 2026-11-30 08:12 UTC, block 11,002,345": the one stamp every page shows for the recording. */
export function stampLine(s: Stamp): string {
  return `recorded at ${utc(s.recordedAt)}${s.block ? `, block ${s.block.toLocaleString("en-US")}` : ""}`;
}

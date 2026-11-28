// The AnchorRegistry on the EVM lane: the ML-DSA-87 anchors of every rollup on qorechain-diana, recorded after an
// on-chain pqcVerify, attested final by a quorum of watchtowers, or latched as conflicted.
import type { Address, Hex } from "viem";
import { evmClient, eventsSince } from "./court.ts";
import { anchorRegistryAbi } from "./registryAbi.ts";

export const ANCHOR_REGISTRY: Address = "0x77c0b7128fe92b450cb0a87e98560749f549589d";
/** A block just before the registry's deployment (tx 0xd495…e5fa). */
export const REGISTRY_FROM_BLOCK = 10_922_800n;

export interface RegistryEntry {
  layerId: string;
  creator: Address;
  height: bigint;
  stateRoot: Hex;
  recordTx: Hex;
  final: boolean;
  finalTx?: Hex;
  conflicted: boolean;
}

export interface RollupRow {
  layerId: string;
  creator: Address;
  anchors: number;
  final: number;
  conflicted: number;
  latest: bigint;
}

export interface RegistryView {
  recorded: number;
  final: number;
  conflicts: number;
  entries: RegistryEntry[];
  rollups: RollupRow[];
}

type Log = { eventName: string; args: Record<string, unknown>; transactionHash: Hex | null };

/** Fold the registry's events into one row per (rollup, creator, height) and one summary per rollup. */
export function foldRegistry(logs: Log[]): Pick<RegistryView, "entries" | "rollups"> {
  const byKey = new Map<string, RegistryEntry>();
  const key = (a: Record<string, unknown>) => `${a.layerId}|${String(a.creator).toLowerCase()}|${a.layerHeight}`;
  for (const l of logs) {
    const a = l.args;
    const k = key(a);
    if (l.eventName === "AnchorRecorded" && !byKey.has(k)) {
      byKey.set(k, {
        layerId: String(a.layerId), creator: a.creator as Address, height: BigInt(a.layerHeight as bigint),
        stateRoot: a.stateRoot as Hex, recordTx: (l.transactionHash ?? "0x") as Hex, final: false, conflicted: false,
      });
    } else if (l.eventName === "AnchorFinal" && byKey.has(k)) {
      const e = byKey.get(k)!;
      e.final = true;
      e.finalTx = (l.transactionHash ?? undefined) as Hex | undefined;
    } else if (l.eventName === "AnchorConflict" && byKey.has(k)) {
      const e = byKey.get(k)!;
      e.conflicted = true;
      e.final = false;
    }
  }
  const entries = [...byKey.values()].sort((x, y) => (x.layerId === y.layerId ? Number(y.height - x.height) : x.layerId.localeCompare(y.layerId)));
  const rows = new Map<string, RollupRow>();
  for (const e of entries) {
    const r = rows.get(e.layerId) ?? { layerId: e.layerId, creator: e.creator, anchors: 0, final: 0, conflicted: 0, latest: 0n };
    r.anchors++;
    if (e.final) r.final++;
    if (e.conflicted) r.conflicted++;
    if (e.height > r.latest) r.latest = e.height;
    rows.set(e.layerId, r);
  }
  return { entries, rollups: [...rows.values()] };
}

export async function readRegistry(): Promise<RegistryView> {
  const read = (functionName: "recordedCount" | "finalCount" | "conflictCount") =>
    evmClient.readContract({ address: ANCHOR_REGISTRY, abi: anchorRegistryAbi, functionName }) as Promise<bigint>;
  const [recorded, final, conflicts, logs] = await Promise.all([
    read("recordedCount"),
    read("finalCount"),
    read("conflictCount"),
    eventsSince(REGISTRY_FROM_BLOCK, (fromBlock, toBlock) => evmClient.getContractEvents({ address: ANCHOR_REGISTRY, abi: anchorRegistryAbi, fromBlock, toBlock })),
  ]);
  return { recorded: Number(recorded), final: Number(final), conflicts: Number(conflicts), ...foldRegistry(logs as unknown as Log[]) };
}

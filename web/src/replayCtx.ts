// The inbox replay with the app's chain constants, shared by the page (data.tsx) and its Web Worker (replay-worker.ts).
import { sealKeysFromSeed } from "@qorechain/qoreseal";
import { replay, type InboxEntry, type Replay } from "@setoff/core";
import { CHAIN_ID, COSIGN_COURT, EARLIER_COURTS, ROLLUP_ID, WATCHTOWER, WATCHTOWERS } from "./config.ts";

/** Who opens the sealed posts: an address and its QoreSeal seed. */
export interface ReaderKey {
  address: string;
  sealSeedHex: string;
}

export function seedBytes(hexSeed: string): Uint8Array {
  const s = hexSeed.trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(s)) throw new Error("A QoreSeal seed is 32 bytes: 64 hexadecimal characters.");
  return Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));
}

/** Replay the inbox as an outsider (no reader) or as a member, every signature checked against `pqcKey`. */
export function replayWith(
  entries: InboxEntry[], operator: string, reader: ReaderKey | undefined, pqcKey: (a: string) => Promise<Uint8Array | undefined>,
): Promise<Replay> {
  return replay(
    {
      chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator, watchtower: WATCHTOWER, watchtowers: WATCHTOWERS, court: COSIGN_COURT, courts: EARLIER_COURTS, pqcKey,
      reader: reader ? { address: reader.address, keys: sealKeysFromSeed(seedBytes(reader.sealSeedHex)) } : undefined,
    },
    entries,
  );
}

// The AnchorVerifier on the EVM lane: whether each setoff-1 anchor was recorded after an on-chain pqcVerify, and a live
// eth_call of verifyAnchor with the real anchor fields (and with one state-root byte changed).
import type { AnchorView } from "@qorechain/rdk";
import type { Address, Hex } from "viem";
import { anchorVerifierAbi } from "./anchorAbi.ts";
import { evmClient } from "./court.ts";

export const ANCHOR_VERIFIER: Address = "0x0fcb82042b2faa232cfe66c269dd62844cb44ded";

export interface RecordedAnchor {
  stateRoot: string; // hex, no 0x
  transactionCount: number;
  recordedAt: number; // unix seconds, 0 when not recorded
}

const hx = (s: string) => (`0x${s.replace(/^0x/, "")}`) as Hex;

/** The anchor's fields as verifyAnchor takes them. */
export function anchorArgs(a: Pick<AnchorView, "layerHeight" | "stateRoot" | "validatorSetHash" | "transactionCount" | "compressedStateProof" | "pqcSignature">) {
  return [BigInt(a.layerHeight), hx(a.stateRoot), hx(a.validatorSetHash), BigInt(a.transactionCount), hx(a.compressedStateProof), hx(a.pqcSignature)] as const;
}

/** A copy of the hex string with its last byte flipped (xor 0x01). */
export function flipLastByte(hexStr: string): string {
  const s = hexStr.replace(/^0x/, "");
  if (s.length < 2) throw new Error("nothing to flip");
  const last = (parseInt(s.slice(-2), 16) ^ 0x01).toString(16).padStart(2, "0");
  return s.slice(0, -2) + last;
}

export async function recordedAnchor(height: number): Promise<RecordedAnchor> {
  const a = (await evmClient.readContract({ address: ANCHOR_VERIFIER, abi: anchorVerifierAbi, functionName: "anchorAt", args: [BigInt(height)] })) as {
    stateRoot: Hex; transactionCount: bigint; recordedAt: bigint;
  };
  return { stateRoot: a.stateRoot.replace(/^0x/, ""), transactionCount: Number(a.transactionCount), recordedAt: Number(a.recordedAt) };
}

/** verifyAnchor as an eth_call against the real pqcKeyStatus / pqcVerify precompiles. A revert reads as false. */
export async function verifyOnChain(anchor: AnchorView, flipStateRoot = false): Promise<boolean> {
  const a = flipStateRoot ? { ...anchor, stateRoot: flipLastByte(anchor.stateRoot) } : anchor;
  try {
    return (await evmClient.readContract({ address: ANCHOR_VERIFIER, abi: anchorVerifierAbi, functionName: "verifyAnchor", args: anchorArgs(a) })) as boolean;
  } catch (e) {
    if (/not in the snapshot|EVM RPC answered/.test((e as Error).message)) throw e;
    return false;
  }
}

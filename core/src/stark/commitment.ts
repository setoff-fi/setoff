// The netting proof's commitment side (docs/PROTOCOL.md §3.13), without the prover: the salt, the member slots, the
// commitment C every member recomputes, and the operator's netproof message. Kept apart from stark.ts so that the
// replay (clearing.ts) and the browser can use it without the prover's Node dependencies.
import { sha256 } from "@noble/hashes/sha2";
import { concat, enc } from "../bytes.ts";
import type { Opening, SignedObligation } from "../messages.ts";
import { P, bytesToBig, feBytes } from "./field.ts";
import { AIR_V2, AIR_V3, SMALL_SLOTS, type SlotObligation } from "./air.ts";
import { saltedSponge } from "./poseidon.ts";

export const SALT_TAG = enc.encode("SETOFF/v1/stark-salt");
export const NETPROOF_TAG = enc.encode("SETOFF/v1/netproof");

/** The commitment salt: SHA-256("SETOFF/v1/stark-salt" ‖ epoch key) mod p. Every holder of the epoch key derives it. */
export function starkSalt(epochKey: Uint8Array): bigint {
  return bytesToBig(sha256(concat(SALT_TAG, epochKey))) % P;
}

/**
 * The member slots: the opening's trading members (with a qledger account), in opening order. At most `max` of them
 * (8, NettingVerifierV3's AIR, by default; 4 for v1 and v2).
 */
export function memberSlots(opening: Opening, max: number = AIR_V3.MEMBERS): string[] {
  const parties = opening.members.filter((m) => m.accountId.some((b) => b !== 0)).map((m) => m.member);
  if (parties.length > max) throw new RangeError(`the netting proof covers at most ${max} trading members`);
  return parties;
}

export function slotObligations(slots: string[], obligations: Pick<SignedObligation, "debtor" | "creditor" | "amount">[], max: number = AIR_V3.SLOTS, leafXs?: bigint[]): SlotObligation[] {
  if (obligations.length > max) throw new RangeError(`the netting proof covers at most ${max} obligations`);
  return obligations.map((o, i) => {
    const debtor = slots.indexOf(o.debtor), creditor = slots.indexOf(o.creditor);
    if (debtor < 0 || creditor < 0) throw new Error("obligation party is not a trading member");
    return { debtor, creditor, amount: o.amount, ...(leafXs ? { leafX: leafXs[i] } : {}) };
  });
}

/**
 * C = salted Poseidon sponge of the slot values (air.ts: v = 16·amount + 4·debtorSlot + creditorSlot for the first four
 * member slots, plus 2^54·(2·⌊debtor/4⌋ + ⌊creditor/4⌋) beyond them), the epoch's valid obligations in inbox order, then
 * zeros: over 16 slots when the epoch has at most 16 obligations (the C of v1 and v2, and of the RISC Zero guest of
 * §3.12, which computes it for at most 16 obligations and 4 trading members), over 64 slots (v3) otherwise. What a
 * member recomputes to check the operator's commitment. Throws past 64 obligations or 8 trading members.
 */
export function nettingCommitment(opening: Opening, obligations: Pick<SignedObligation, "debtor" | "creditor" | "amount">[], epochKey: Uint8Array): bigint {
  const slots = memberSlots(opening);
  const vals = slotObligations(slots, obligations).map((o) => AIR_V3.packed(o.amount, o.debtor, o.creditor));
  const length = vals.length <= SMALL_SLOTS ? SMALL_SLOTS : AIR_V3.SLOTS;
  while (vals.length < length) vals.push(0n);
  return saltedSponge(starkSalt(epochKey), vals);
}

/** Whether an epoch fits v1/v2's AIR (at most 16 obligations, 4 trading members), whose C nettingCommitment equals. */
export const fitsV2 = (opening: Opening, obligations: number): boolean =>
  obligations <= AIR_V2.SLOTS && memberSlots(opening).length <= AIR_V2.MEMBERS;

/**
 * "SETOFF/v1/netproof" | H(statement) | C (32 bytes) | imageId (32 bytes): what the operator signs to stand behind a
 * commitment. `imageId` is the RISC Zero guest (prover/IMAGE_ID, §3.12) whose receipt shows, off chain, that C commits
 * to the debtor-signed obligations behind `obligationsHash`; NettingVerifier pins it at deployment.
 */
export function netproofMessage(statementHash: Uint8Array, commitment: bigint, imageId: Uint8Array): Uint8Array {
  if (statementHash.length !== 32 || imageId.length !== 32) throw new RangeError("netproof: 32-byte hashes expected");
  return concat(NETPROOF_TAG, statementHash, feBytes(commitment), imageId);
}

/** Inverse of netproofMessage (strict: exact tag and length). */
export function decodeNetproof(m: Uint8Array): { statementHash: Uint8Array; commitment: bigint; imageId: Uint8Array } {
  const n = NETPROOF_TAG.length;
  if (m.length !== n + 96 || NETPROOF_TAG.some((b, i) => m[i] !== b)) throw new Error("not a netproof message");
  return { statementHash: m.slice(n, n + 32), commitment: bytesToBig(m.subarray(n + 32, n + 64)), imageId: m.slice(n + 64, n + 96) };
}


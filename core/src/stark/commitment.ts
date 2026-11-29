// The netting proof's commitment side (docs/PROTOCOL.md §3.13), without the prover: the salt, the member slots, the
// commitment C every member recomputes, and the operator's netproof message. Kept apart from stark.ts so that the
// replay (clearing.ts) and the browser can use it without the prover's Node dependencies.
import { sha256 } from "@noble/hashes/sha2";
import { concat, enc } from "../bytes.ts";
import type { Opening, SignedObligation } from "../messages.ts";
import { P, bytesToBig, feBytes } from "./field.ts";
import { MEMBERS, SLOTS, packed, type SlotObligation } from "./air.ts";
import { saltedSponge } from "./poseidon.ts";

export const SALT_TAG = enc.encode("SETOFF/v1/stark-salt");
export const NETPROOF_TAG = enc.encode("SETOFF/v1/netproof");

/** The commitment salt: SHA-256("SETOFF/v1/stark-salt" ‖ epoch key) mod p. Every holder of the epoch key derives it. */
export function starkSalt(epochKey: Uint8Array): bigint {
  return bytesToBig(sha256(concat(SALT_TAG, epochKey))) % P;
}

/** The member slots: the opening's trading members (with a qledger account), in opening order, padded to 4. */
export function memberSlots(opening: Opening): string[] {
  const parties = opening.members.filter((m) => m.accountId.some((b) => b !== 0)).map((m) => m.member);
  if (parties.length > MEMBERS) throw new RangeError(`the netting proof covers at most ${MEMBERS} trading members`);
  return parties;
}

export function slotObligations(slots: string[], obligations: Pick<SignedObligation, "debtor" | "creditor" | "amount">[]): SlotObligation[] {
  if (obligations.length > SLOTS) throw new RangeError(`the netting proof covers at most ${SLOTS} obligations`);
  return obligations.map((o) => {
    const debtor = slots.indexOf(o.debtor), creditor = slots.indexOf(o.creditor);
    if (debtor < 0 || creditor < 0) throw new Error("obligation party is not a trading member");
    return { debtor, creditor, amount: o.amount };
  });
}

/**
 * C = salted Poseidon sponge of the 16 slot values v = 16·amount + 4·debtorSlot + creditorSlot, the epoch's valid
 * obligations in inbox order, then zeros. What a member recomputes to check the operator's commitment.
 */
export function nettingCommitment(opening: Opening, obligations: Pick<SignedObligation, "debtor" | "creditor" | "amount">[], epochKey: Uint8Array): bigint {
  const slots = memberSlots(opening);
  const vals = slotObligations(slots, obligations).map((o) => packed(o.amount, o.debtor, o.creditor));
  while (vals.length < SLOTS) vals.push(0n);
  return saltedSponge(starkSalt(epochKey), vals);
}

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


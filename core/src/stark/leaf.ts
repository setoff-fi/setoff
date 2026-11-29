// The obligation leaf of NettingVerifierV5 (docs/PROTOCOL.md §3.2, §3.13): the one value per obligation that the netting
// STARK exposes and that the debtor's ML-DSA-87 signature covers, so the chain can check every debtor's signature on its
// obligation without seeing the obligation.
//
//   blind = SHA-256("SETOFF/v2/leaf-blind" ‖ epochKey ‖ body)
//   x     = SHA-256("SETOFF/v2/leaf-x" ‖ blind ‖ body) mod p
//   v     = 16·amount + packing of (debtorSlot, creditorSlot)         (air.ts, the slot value C absorbs)
//   L     = hades(v, x, 0)[0]                                         (Starknet Poseidon permutation, lane 0)
//
// `body` is the v2 obligation without its signature (it carries chain, rollup, epoch, seq, parties, amount and memo), so
// L binds every field; `blind` makes L hiding without the epoch key, and can be disclosed alone for one obligation
// (selective disclosure) without revealing the epoch key. Slots are the opening's trading members in opening order.
import { sha256 } from "@noble/hashes/sha2";
import { P, bytesToBig } from "./field.ts";
import { AIR_V3 } from "./air.ts";
import { hades } from "./poseidon.ts";

const enc = new TextEncoder();
const BLIND_TAG = enc.encode("SETOFF/v2/leaf-blind");
const X_TAG = enc.encode("SETOFF/v2/leaf-x");

const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

export function leafBlind(epochKey: Uint8Array, body: Uint8Array): Uint8Array {
  return sha256(cat(BLIND_TAG, epochKey, body));
}

export function leafX(blind: Uint8Array, body: Uint8Array): bigint {
  return bytesToBig(sha256(cat(X_TAG, blind, body))) % P;
}

/** L = hades(v, x, 0)[0] for the packed slot value v. */
export function leafOf(v: bigint, x: bigint): bigint {
  return hades([v, x, 0n])[0];
}

export interface LeafContext {
  /** The opening's trading members in opening order (memberSlots). */
  slots: string[];
  epochKey: Uint8Array;
}

/** The leaf of an obligation (debtor, creditor, amount and its unsigned body) in an epoch with these slots and key. */
export function obligationLeaf(o: { debtor: string; creditor: string; amount: bigint }, body: Uint8Array, ctx: LeafContext): { leaf: bigint; x: bigint; blind: Uint8Array } {
  const d = ctx.slots.indexOf(o.debtor), c = ctx.slots.indexOf(o.creditor);
  if (d < 0 || c < 0) throw new Error("obligation party is not a trading member");
  const blind = leafBlind(ctx.epochKey, body);
  const x = leafX(blind, body);
  return { leaf: leafOf(AIR_V3.packed(o.amount, d, c), x), x, blind };
}

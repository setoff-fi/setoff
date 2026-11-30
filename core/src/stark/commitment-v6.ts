// V6 (court v11, docs/V6-DESIGN.md). What a V6 member recomputes from the inbox and the epoch key, without the prover: the
// two-element commitment C, every member slot's debt-set root R_m and the cosign6 message each member signs over them.
//
//   C   = (s0, s1),  s = (0, 0, salt);            for every slot b (64, inactive = 0):  s ← hades(s + (v_b, 0, 0))
//   R_m = (a1, a2),  a = (0, σ_m1, σ_m2);         for every slot b whose debtor is m:   a ← hades(a + (v_b, 0, 0))
//
// salt = starkSalt(epochKey) (v1–v5's), σ_mj = SHA-256("SETOFF/v6/debt-salt" ‖ epochKey ‖ u8 m ‖ u8 j) mod p. v_b is the
// slot value of air.ts (16·amount + the packing of the debtor and creditor slots).
import { sha256 } from "@noble/hashes/sha2";
import { concat, enc } from "../bytes.ts";
import { P, add, bytesToBig, feBytes } from "./field.ts";
import { hades } from "./poseidon.ts";
import type { SlotObligation } from "./air.ts";
import { airV6Of } from "./air-v6.ts";

export const DEBT_SALT_TAG = enc.encode("SETOFF/v6/debt-salt");
export const COSIGN6_TAG = enc.encode("SETOFF/v6/cosign");

/** σ_m1, σ_m2 for member slots 0..members−1: the debt-set salts every holder of the epoch key derives. */
export function debtSetSalts(epochKey: Uint8Array, members = 8): bigint[][] {
  return Array.from({ length: members }, (_, m) =>
    [1, 2].map((j) => bytesToBig(sha256(concat(DEBT_SALT_TAG, epochKey, new Uint8Array([m, j])))) % P),
  );
}

/** C = (C0, C1) over `slots` slots (the obligations in inbox order, then empty slots). */
export function commitmentV6(obligations: SlotObligation[], salt: bigint, members = 8, slots = 64): [bigint, bigint] {
  const air = airV6Of(members, slots);
  let s = [0n, 0n, salt];
  for (let b = 0; b < slots; b++) {
    const o = obligations[b];
    const v = o ? air.packed(o.amount, o.debtor, o.creditor) : 0n;
    s = hades([add(s[0], v), s[1], s[2]]);
  }
  return [s[0], s[1]];
}

/** [R_0,1, R_0,2, R_1,1, …]: each member slot's debt-set root, its own obligations as debtor in slot order. */
export function debtSetRoots(obligations: SlotObligation[], memberSalts: bigint[][], members = 8, slots = 64): bigint[] {
  const air = airV6Of(members, slots);
  const acc = memberSalts.map(([x, y]) => [0n, x, y]);
  for (const o of obligations) acc[o.debtor] = hades([add(acc[o.debtor][0], air.packed(o.amount, o.debtor, o.creditor)), acc[o.debtor][1], acc[o.debtor][2]]);
  return acc.flatMap((a) => [a[1], a[2]]);
}

/** One member slot's root alone, from its own obligations (what that member checks before it co-signs). */
export function ownDebtSetRoot(own: SlotObligation[], salts: bigint[], members = 8, slots = 64): [bigint, bigint] {
  const air = airV6Of(members, slots);
  let a = [0n, salts[0], salts[1]];
  for (const o of own) a = hades([add(a[0], air.packed(o.amount, o.debtor, o.creditor)), a[1], a[2]]);
  return [a[1], a[2]];
}

/**
 * "SETOFF/v6/cosign" | court (20) | H(statement) | C0 | C1 | members[8] (8 × 20) | roots[16] (16 × 32) | imageId:
 * what every listed member signs in V6 (NettingVerifierV6.cosignMessage). It carries every member's debt-set root, so
 * one signature per member covers its own debt set (the members' check of the others' roots is optional).
 */
export function cosign6Message(court: Uint8Array, statementHash: Uint8Array, c: [bigint, bigint], members: Uint8Array[], roots: bigint[], imageId: Uint8Array): Uint8Array {
  if (court.length !== 20 || statementHash.length !== 32 || imageId.length !== 32) throw new RangeError("cosign6: sizes");
  if (members.length !== 8 || roots.length !== 16) throw new RangeError("cosign6: 8 members and 16 root elements");
  return concat(COSIGN6_TAG, court, statementHash, feBytes(c[0]), feBytes(c[1]), ...members, ...roots.map(feBytes), imageId);
}

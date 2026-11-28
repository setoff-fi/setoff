// Poseidon over the Stark252 field with Starknet's parameters (the "Hades" permutation, width 3): S-box x^3, 8 full
// rounds (4 + 4) around 83 partial rounds whose S-box touches only the last lane, MDS [[3,1,1],[1,-1,1],[1,1,-2]],
// round constant i = SHA-256("Hades" ‖ decimal i) read big-endian, mod p. The AIR in air.ts proves exactly this.
import { sha256 } from "@noble/hashes/sha2";
import { P, add, bytesToBig, mul, sub } from "./field.ts";

export const ROUNDS_FULL = 8;
export const ROUNDS_PARTIAL = 83;
export const ROUNDS = ROUNDS_FULL + ROUNDS_PARTIAL;

/** ROUND_CONSTANTS[r] = the three constants added before the S-box of round r. */
export const ROUND_CONSTANTS: bigint[][] = Array.from({ length: ROUNDS }, (_, r) =>
  [0, 1, 2].map((j) => bytesToBig(sha256(new TextEncoder().encode(`Hades${3 * r + j}`))) % P),
);

export const isFullRound = (r: number): boolean => r < ROUNDS_FULL / 2 || r >= ROUNDS_FULL / 2 + ROUNDS_PARTIAL;

export const cube = (x: bigint): bigint => mul(mul(x, x), x);

/** The MDS layer: (3a + b + c, a − b + c, a + b − 2c). */
export function mds([a, b, c]: bigint[]): bigint[] {
  return [add(add(mul(3n, a), b), c), add(sub(a, b), c), sub(add(a, b), mul(2n, c))];
}

export function round(s: bigint[], r: number): bigint[] {
  const k = ROUND_CONSTANTS[r];
  const y = s.map((v, j) => add(v, k[j]));
  const u = isFullRound(r) ? y.map(cube) : [y[0], y[1], cube(y[2])];
  return mds(u);
}

export function hades(state: bigint[]): bigint[] {
  let s = state.slice();
  for (let r = 0; r < ROUNDS; r++) s = round(s, r);
  return s;
}

/**
 * The obligation commitment: a Poseidon sponge (rate 2, capacity 1) whose capacity starts at the secret salt `r`,
 * absorbing `values` two at a time (an even number of them), output the first lane.
 *   s ← (0, 0, r); for each pair (x, y): s ← hades(s + (x, y, 0)); C = s[0].
 */
export function saltedSponge(salt: bigint, values: bigint[]): bigint {
  if (values.length % 2 !== 0 || values.length === 0) throw new RangeError("sponge input must be a non-empty even list");
  let s = [0n, 0n, salt];
  for (let i = 0; i < values.length; i += 2) s = hades([add(s[0], values[i]), add(s[1], values[i + 1]), s[2]]);
  return s[0];
}

// Keccak-256 Merkle trees and the Fiat–Shamir transcript, both exactly as contracts/src/NettingStark.sol recomputes them.
//   leaf = keccak256(e_0 ‖ e_1 ‖ …) over 32-byte big-endian field elements; node = keccak256(left ‖ right).
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToBig, feBytes } from "./field.ts";
import { grindParallel } from "./grind.ts";

export const keccak = (b: Uint8Array): Uint8Array => keccak_256(b);

export function leafHash(values: bigint[]): Uint8Array {
  const b = new Uint8Array(32 * values.length);
  values.forEach((v, i) => b.set(feBytes(v), 32 * i));
  return keccak(b);
}

const pair = (l: Uint8Array, r: Uint8Array): Uint8Array => {
  const b = new Uint8Array(64);
  b.set(l, 0);
  b.set(r, 32);
  return keccak(b);
};

export class MerkleTree {
  /** levels[0] = leaf hashes, levels[depth] = [root]. */
  readonly levels: Uint8Array[][];
  constructor(leaves: Uint8Array[]) {
    if (leaves.length === 0 || leaves.length & (leaves.length - 1)) throw new RangeError("leaf count must be a power of two");
    this.levels = [leaves];
    while (this.levels[this.levels.length - 1].length > 1) {
      const prev = this.levels[this.levels.length - 1];
      const next: Uint8Array[] = [];
      for (let i = 0; i < prev.length; i += 2) next.push(pair(prev[i], prev[i + 1]));
      this.levels.push(next);
    }
  }
  get root(): Uint8Array {
    return this.levels[this.levels.length - 1][0];
  }
  get depth(): number {
    return this.levels.length - 1;
  }
  /** Sibling hashes from the leaf up. */
  path(index: number): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (let l = 0, i = index; l < this.depth; l++, i >>= 1) out.push(this.levels[l][i ^ 1]);
    return out;
  }
}

export function verifyPath(root: Uint8Array, leaf: Uint8Array, index: number, path: Uint8Array[]): boolean {
  let h = leaf;
  for (let l = 0, i = index; l < path.length; l++, i >>= 1) h = i & 1 ? pair(path[l], h) : pair(h, path[l]);
  return equal(h, root);
}

export const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const MASK_251 = (1n << 251n) - 1n;

/**
 * The Fiat–Shamir transcript: a 32-byte state s.
 *   start: s = keccak256(seed); absorb(x): s = keccak256(s ‖ x); draw: s = keccak256(s), the challenge is s mod 2^251
 *   (uniform in [0, 2^251) ⊂ F_p). Proof of work: keccak256(s ‖ u64 nonce) must start with `bits` zero bits, then
 *   s = that hash. Query positions are draws mod the domain size.
 */
export class Transcript {
  private s: Uint8Array;
  constructor(seed: Uint8Array) {
    this.s = keccak(seed);
  }
  absorb(x: Uint8Array): void {
    const b = new Uint8Array(32 + x.length);
    b.set(this.s, 0);
    b.set(x, 32);
    this.s = keccak(b);
  }
  absorbElements(xs: bigint[]): void {
    const b = new Uint8Array(32 * xs.length);
    xs.forEach((v, i) => b.set(feBytes(v), 32 * i));
    this.absorb(b);
  }
  drawWord(): bigint {
    this.s = keccak(this.s);
    return bytesToBig(this.s);
  }
  drawElement(): bigint {
    return this.drawWord() & MASK_251;
  }
  private powHash(nonce: bigint): Uint8Array {
    const b = new Uint8Array(40);
    b.set(this.s, 0);
    for (let i = 0, v = nonce; i < 8; i++, v >>= 8n) b[39 - i] = Number(v & 0xffn);
    return keccak(b);
  }
  static leadingZeros(h: Uint8Array): number {
    let z = 0;
    for (const x of h) {
      if (x === 0) {
        z += 8;
        continue;
      }
      return z + Math.clz32(x) - 24;
    }
    return z;
  }
  /** A nonce whose proof-of-work hash has `bits` leading zero bits: on worker threads from 16 bits (grind.ts). */
  grind(bits: number): bigint {
    if (bits >= 16) {
      const n = grindParallel(this.s, bits);
      if (n !== undefined && Transcript.leadingZeros(this.powHash(n)) >= bits) return n;
    }
    for (let nonce = 0n; ; nonce++) if (Transcript.leadingZeros(this.powHash(nonce)) >= bits) return nonce;
  }
  acceptNonce(nonce: bigint, bits: number): boolean {
    const h = this.powHash(nonce);
    if (Transcript.leadingZeros(h) < bits) return false;
    this.s = h;
    return true;
  }
}

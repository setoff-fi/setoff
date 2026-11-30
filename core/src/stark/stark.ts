// A hash-based zero-knowledge STARK for the netting AIR (air.ts): DEEP-ALI + FRI over the Stark252 field, Keccak-256
// Merkle commitments and Fiat–Shamir. No elliptic curve, no pairing, no trusted setup. contracts/src/NettingStark.sol
// (v1), NettingStarkV2.sol and NettingStarkV3.sol verify exactly these proofs; `verify` below is their line-by-line
// TypeScript mirror. The AIR's shape follows the parameter version: v1 and v2 prove 4 member slots and 16 obligation
// slots (2048 × 40 trace), v3 8 member slots and 64 obligation slots (8192 × 60 trace).
//
// Protocol (all challenges from the transcript in merkle.ts, seeded with the public inputs; T = trace length, the FRI
// bound is 2T, the LDE 16T):
//   1. commit the trace LDE (W columns, degree < T, on 3·⟨ω_16T⟩)                                    → α
//   2. commit (H, R): H the composition Σ α^k C_k / Z_k (degree < 2T), R a random mask (degree < 2T)    → z
//   3. send T_k(z), T_k(ω_rows·z) for every column and H(z)                                         → γ
//   4. FRI on f = Σ_k γ^2k (T_k − T_k(z))/(x − z) + γ^(2k+1) (T_k − T_k(ωz))/(x − ωz) + γ^2W (H − H(z))/(x − z) + R,
//      degree < 2T: log2(2T) − 5 folding layers (factor 2, challenge β_i after each commitment), remainder of degree < 32
//   5. proof of work (params.grindingBits), then params.queries positions in [0, 16T)
// Zero knowledge: every odd trace row is uniformly random, so the 2·QUERIES + 2 trace evaluations the verifier learns
// (at the query points, their ω-shifts through H, z and ωz) are uniform; R is uniform of degree < 2T, so f and every
// FRI layer are uniform and independent of the witness.
import {
  P, add, batchInv, bytesToBig, evalPoly, evaluateOnCoset, fe, feBytes, interpolateOnCoset, inv, mul, pow, rootOfUnity, sub,
} from "./field.ts";
import { AIR_V2, AIR_V3, AIR_V5, AMOUNT_BITS, MAX_AMOUNT, SMALL_SLOTS, airOf, type Air, type AirPublic, type SlotObligation } from "./air.ts";
import { MerkleTree, Transcript, equal, keccak, leafHash, verifyPath } from "./merkle.ts";
import { ROUNDS } from "./poseidon.ts";
import { AIR_V6, airV6Of, isAirV6 } from "./air-v6.ts";

export const LOG_BLOWUP = 3;
export const LOG_REMAINDER = 5; // remainder degree < 32
export const SHIFT = 3n;
export const SEED_TAG = new TextEncoder().encode("SETOFF/v1/stark-netting");
/** The v2 seed tag; a v2 seed also carries the parameter digest (paramDigest), so no v1 transcript is a v2 one. */
export const SEED_TAG_V2 = new TextEncoder().encode("SETOFF/v2/stark-netting");
/** The v3 seed tag (8 member slots, 64 obligation slots, two-length commitment), followed by v3's parameter digest. */
export const SEED_TAG_V3 = new TextEncoder().encode("SETOFF/v3/stark-netting");
/**
 * The v4 seed tag (v3's AIR; salted trace and (H, R) leaves, distinct query positions, and the verifier's EVM chain id
 * and address in the seed), followed by v4's parameter digest.
 */
export const SEED_TAG_V4 = new TextEncoder().encode("SETOFF/v4/stark-netting");
/**
 * The v5 seed tag (v4's transcript on AIR_V5: a leaf permutation per obligation slot, every slot's leaf and debtor
 * public), followed by v5's parameter digest, the deployment, the v4 public inputs, then the 64 leaves and 64 debtors.
 */
export const SEED_TAG_V5 = new TextEncoder().encode("SETOFF/v5/stark-netting");
/**
 * PROTOTYPE. The v6 seed tag (v4's transcript on AIR_V6: one slot per block, C two elements, the members' debt-set
 * roots public and no per-slot input), followed by v6's parameter digest, the deployment, the statement hash, C0, C1,
 * count, nets, members, then the 16 root elements.
 */
export const SEED_TAG_V6 = new TextEncoder().encode("SETOFF/v6/stark-netting");

/** The two soundness knobs and the transcript version; the version also fixes the AIR's shape. */
export interface StarkParams {
  queries: number;
  grindingBits: number;
  /** 1: seed = SEED_TAG ‖ …; 2: seed = SEED_TAG_V2 ‖ paramDigest ‖ …; 3: SEED_TAG_V3 ‖ paramDigest ‖ … (v3 AIR) */
  version: 1 | 2 | 3 | 4 | 5 | 6;
  /**
   * BENCHMARKS ONLY: another AIR shape on the v3 transcript (e.g. 8 members and 128 obligations), to measure what a
   * larger verifier would cost. No deployed verifier takes such a proof (the shape is in the parameter digest).
   */
  benchShape?: { members: number; slots: number };
}
/** NettingVerifier v1 (0x49e3…d4b1, court v6, epochs 19–): 36 queries, 22 bits of proof of work. */
export const PARAMS_V1: StarkParams = Object.freeze({ queries: 36, grindingBits: 22, version: 1 });
/**
 * NettingVerifier v2 (court v7): 80 queries, 26 bits, sized for a quantum adversary; see securityOf for the figures
 * (FRI terms: 266 conjectured / ≈ 145 Johnson-bound classically, 133 / ≈ 73 halved as the quantum heuristic;
 * Keccak-256 and the binding of C cap them, see there).
 */
export const PARAMS_V2: StarkParams = Object.freeze({ queries: 80, grindingBits: 26, version: 2 });
/** NettingVerifierV3 (court v8): v2's soundness knobs (80 queries, 26 bits) on the 8-member, 64-obligation AIR. */
export const PARAMS_V3: StarkParams = Object.freeze({ queries: 80, grindingBits: 26, version: 3 });
/**
 * NettingVerifierV4 (court v9): v3's AIR (8 members, 64 obligations), 120 queries (v3: 80) so the halved Johnson-bound FRI
 * term passes 100 bits ((120 · 1.4928 + 26) / 2 ≈ 102.5; the caps of 85 (Keccak-256) and 83.6 (binding of C) stay), and three hardenings: every
 * trace and (H, R) leaf is keccak256(salt ‖ values) with a fresh 256-bit salt opened only at queried positions (the
 * commitments hide the unopened rows outside the random-oracle idealisation of unsalted leaves), the 120 query
 * positions are distinct (a repeated draw is redrawn from the transcript), and the seed carries the EVM chain id and
 * the verifier's address (a proof is for one deployment only).
 */
export const PARAMS_V4: StarkParams = Object.freeze({ queries: 120, grindingBits: 26, version: 4 });
/**
 * NettingVerifierV5 (court v10): v4's transcript (120 distinct queries, 26 bits, salted Merkle leaves, the deployment
 * in the seed) on AIR_V5, which also proves, for every obligation slot, its leaf L = hades(v, x, 0)[0] and its debtor
 * slot, both public, so the verifier checks each debtor's ML-DSA-87 signature over its obligation's L on chain.
 */
export const PARAMS_V5: StarkParams = Object.freeze({ queries: 120, grindingBits: 26, version: 5 });
/**
 * PROTOTYPE (docs/V6-DESIGN.md), not deployed: v5's soundness knobs (120 distinct queries, 26 bits, salted leaves, the
 * deployment in the seed) on AIR_V6: no per-slot public input (the debtors are hidden), C and the members' debt-set
 * roots two Stark252 elements each (rate-1, capacity-2 sponges). benchShape selects a smaller V6 shape for tests.
 */
export const PARAMS_V6: StarkParams = Object.freeze({ queries: 120, grindingBits: 26, version: 6 });
export const PARAMS = PARAMS_V4;
/** v4's hardenings (also v5's): salted leaves, distinct queries, the deployment in the seed. */
export const isV4 = (p: StarkParams): boolean => p.version >= 4;
export const isV5 = (p: StarkParams): boolean => p.version === 5;
export const isV6 = (p: StarkParams): boolean => p.version === 6;
export const QUERIES = PARAMS.queries;
export const GRINDING_BITS = PARAMS.grindingBits;

/** Everything the parameter version fixes: the AIR and the evaluation domains. */
export interface Domain {
  air: Air;
  LOG_FRI_BOUND: number;
  LOG_LDE: number;
  LDE: number;
  FRI_LAYERS: number;
  OMEGA_LDE: bigint;
  OMEGA_ROWS: bigint;
  LAST_ROW_POINT: bigint;
  NEXT_OFFSET: number;
  ALPHA_COUNT: number;
}
const domains = new Map<Air, Domain>();
export const airOfParams = (p: StarkParams): Air =>
  p.version === 6 ? (p.benchShape ? airV6Of(p.benchShape.members, p.benchShape.slots) : AIR_V6) : p.version === 5 ? AIR_V5 : p.version >= 3 ? (p.benchShape ? airOf(p.benchShape.members, p.benchShape.slots) : AIR_V3) : AIR_V2;
export function domainOf(p: StarkParams): Domain {
  const air = airOfParams(p);
  const hit = domains.get(air);
  if (hit) return hit;
  const LOG_FRI_BOUND = air.LOG_TRACE + 1;
  const LOG_LDE = LOG_FRI_BOUND + LOG_BLOWUP;
  const OMEGA_ROWS = rootOfUnity(air.LOG_ROWS); // the "next row" shift (real rows are every other trace row)
  const d: Domain = {
    air, LOG_FRI_BOUND, LOG_LDE, LDE: 1 << LOG_LDE, FRI_LAYERS: LOG_FRI_BOUND - LOG_REMAINDER,
    OMEGA_LDE: rootOfUnity(LOG_LDE), OMEGA_ROWS, LAST_ROW_POINT: pow(OMEGA_ROWS, BigInt(air.ROWS - 1)),
    NEXT_OFFSET: (1 << LOG_LDE) >> air.LOG_ROWS, ALPHA_COUNT: air.TRANSITION_COUNT + air.BOUNDARY_COUNT + air.LEAF_COUNT,
  };
  domains.set(air, d);
  return d;
}
// v2's domain, under the names that predate v3.
const D2 = domainOf(PARAMS_V2);
export const LOG_FRI_BOUND = D2.LOG_FRI_BOUND; // f has degree < 4096
export const LOG_LDE = D2.LOG_LDE; // 32768 points
export const LDE = D2.LDE;
export const FRI_LAYERS = D2.FRI_LAYERS;

/** Johnson-radius multiplicity used for the proven bound (BCIKS20: δ = 1 − √ρ·(1 + 1/2m)). */
export const JOHNSON_M = 100;
/** Keccak-256 collision resistance: 128 bits classically, ≈ 85 bits against BHT (which needs 2^85 quantum memory). */
export const HASH_BITS = { classical: 128, quantumBHT: 85 } as const;
/**
 * The binding of the commitment C: one Stark252 field element (p ≈ 2^251), the Poseidon (Hades) output. A generic
 * birthday search on it costs 2^(251/2) = 2^125.5 classically and ≈ 2^(251/3) ≈ 2^83.6 (BHT, rounded down) against a
 * quantum adversary; Poseidon's CICO design level (≈ 128) does not raise either. Docs: docs/SECURITY.md.
 */
export const COMMITMENT_BITS = { classical: 125.5, quantumBHT: 83.6 } as const;
/**
 * v6 (NettingVerifierV6): C and every debt-set root are two Stark252 elements out of rate-1, capacity-2 sponges. The
 * generic bounds are far above 128 (collision 2^251; with prover-chosen salts the relevant attack is a free-start
 * second preimage, ≈ 2^198 classically, ≈ 2^99 with Grover), but the Starknet Poseidon permutation is designed for
 * ≈ 128 bits, so the binding is stated as min(generic, Poseidon's design level) ≈ 128 classically, a tie with
 * Keccak-256, not a margin. No quantum figure is stated for the binding: the quantum heuristic is set by Keccak-256
 * under BHT (85), below every generic quantum bound above. Docs: docs/SECURITY.md, docs/V6-DESIGN.md §2.2.
 */
export const COMMITMENT_BITS_V6 = { classical: 128, quantumBHT: Number.POSITIVE_INFINITY } as const;
export const commitmentBitsOf = (p: StarkParams) => (p.version === 6 ? COMMITMENT_BITS_V6 : COMMITMENT_BITS);

/**
 * The soundness figures of a parameter set, in bits. FRI terms (t queries, rate ρ = 2^−LOG_BLOWUP, g grinding bits):
 *   conjectured  t·log2(1/ρ) + g                          (ethSTARK conjecture)
 *   proven       t·log2(1/(√ρ·(1 + 1/2m))) + g, m = 100  (BCIKS20 list decoding up to the Johnson radius; the
 *                commit-phase error ≈ (m + ½)^7·n²/(3ρ^1.5·|F|) stays below 2^−170 at n = 2^15 and below 2^−166 at
 *                n = 2^17 (v3), |F| ≈ 2^251)
 *   QROM         half of each (Fiat–Shamir in the quantum random-oracle model loses a square: Chiesa–Manohar–Spooner)
 * The Merkle commitments and the transcript rest on Keccak-256, so each figure is also capped by its collision bound
 * (128 classical; 85 against BHT), and the binding of C adds its own cap (COMMITMENT_BITS) in `overall`: the figure
 * we state. The quantum (QROM) figures are a heuristic, not a derived QROM bound. Query draws are with replacement (duplicates are possible and counted as draws:
 * each draw is an independent test). The figures do not depend on the AIR's size: the rate is the same.
 */
export function securityOf(p: StarkParams) {
  const perQueryProven = LOG_BLOWUP / 2 - Math.log2(1 + 1 / (2 * JOHNSON_M));
  const conjectured = p.queries * LOG_BLOWUP + p.grindingBits;
  const proven = Math.floor((p.queries * perQueryProven + p.grindingBits) * 10) / 10;
  const qromConjectured = conjectured / 2;
  const qromProven = Math.floor((proven / 2) * 10) / 10;
  const cb = commitmentBitsOf(p);
  return {
    conjectured, proven, qromConjectured, qromProven,
    capped: {
      conjectured: Math.min(conjectured, HASH_BITS.classical), proven: Math.min(proven, HASH_BITS.classical),
      qromConjectured: Math.min(qromConjectured, HASH_BITS.quantumBHT), qromProven: Math.min(qromProven, HASH_BITS.quantumBHT),
    },
    /** min(FRI term, Keccak-256, binding of C): classical, and the quantum heuristic (FRI halved, BHT on both). */
    overall: {
      classicalConjectured: Math.min(conjectured, HASH_BITS.classical, cb.classical),
      classical: Math.min(proven, HASH_BITS.classical, cb.classical),
      quantumHeuristicConjectured: Math.min(qromConjectured, HASH_BITS.quantumBHT, cb.quantumBHT),
      quantumHeuristic: Math.min(qromProven, HASH_BITS.quantumBHT, cb.quantumBHT),
    },
  };
}
/** Conjectured classical FRI term (ethSTARK conjecture) of the current parameters (before the hash cap). */
export const CONJECTURED_SECURITY_BITS = securityOf(PARAMS).conjectured;

/**
 * keccak256 of the fixed parameters as 13 uint256 words: WIDTH, LOG_TRACE, LOG_BLOWUP, LOG_LDE, FRI_LAYERS, remainder
 * size, queries, grinding bits, Poseidon rounds, AMOUNT_BITS, MAX_AMOUNT, SLOTS, MEMBERS (audit I-5), of the
 * version's AIR. In the v2 and v3 seeds.
 */
export function paramDigest(p: StarkParams): Uint8Array {
  const d = domainOf(p), a = d.air;
  const ws = [a.WIDTH, a.LOG_TRACE, LOG_BLOWUP, d.LOG_LDE, d.FRI_LAYERS, 1 << LOG_REMAINDER, p.queries, p.grindingBits, ROUNDS, AMOUNT_BITS, MAX_AMOUNT, a.SLOTS, a.MEMBERS];
  const b = new Uint8Array(32 * ws.length);
  ws.forEach((w, i) => b.set(feBytes(BigInt(w)), 32 * i));
  return keccak(b);
}

/** What the proof is about, as the verifier contract receives it. */
export interface PublicInputs {
  statementHash: Uint8Array; // SHA-256 of the Setoff statement bytes
  commitment: bigint; // C, the salted Poseidon commitment to the obligations
  count: number;
  nets: bigint[]; // signed, per member slot
  members: Uint8Array[]; // 20-byte addresses per slot; all zero = unused slot
  /** v4: the verifier contract the proof is for (EVM chain id and 20-byte address), bound into the seed. */
  domain?: { chainId: bigint; verifier: Uint8Array };
  /** v5: per obligation slot, its leaf L (0 if inactive) and its debtor's member slot + 1 (0 if inactive). */
  leaves?: bigint[];
  debtors?: number[];
  /** v6 (prototype): C's second element and the 2·MEMBERS debt-set root elements. */
  commitment1?: bigint;
  roots?: bigint[];
}

export function airPublic(pi: PublicInputs, air: Air = AIR_V2): AirPublic {
  return {
    commitment: pi.commitment,
    count: BigInt(pi.count),
    nets: pi.nets.map(fe),
    valid: pi.members.map((m) => (m.some((b) => b !== 0) ? 1n : 0n)),
    ...(air.twoLength ? { small: pi.count <= SMALL_SLOTS ? 1n : 0n } : {}),
    ...(air.leaves ? { leaves: pi.leaves ?? [], debtors: (pi.debtors ?? []).map(BigInt) } : {}),
    ...(isAirV6(air) ? { commitment1: pi.commitment1 ?? 0n, roots: pi.roots ?? [] } : {}),
  };
}

const word = (v: bigint): Uint8Array => feBytes(v < 0n ? (1n << 256n) + v : v);

/**
 * keccak seed = TAG ‖ statementHash ‖ C ‖ count ‖ int256 nets[M] ‖ uint256 members[M] (abi.encodePacked); in v2 the
 * tag is SEED_TAG_V2 followed by paramDigest, in v3 SEED_TAG_V3 followed by v3's paramDigest, in v4 SEED_TAG_V4,
 * v4's paramDigest, uint256 chain id and uint256(verifier address).
 */
export function seedBytes(pi: PublicInputs, params: StarkParams = PARAMS): Uint8Array {
  let head: Uint8Array[];
  if (params.version >= 4) {
    if (!pi.domain || pi.domain.verifier.length !== 20) throw new RangeError("v4: the verifier's chain id and address are part of the seed");
    const v = new Uint8Array(32);
    v.set(pi.domain.verifier, 12);
    head = [params.version === 6 ? SEED_TAG_V6 : params.version === 5 ? SEED_TAG_V5 : SEED_TAG_V4, paramDigest(params), word(pi.domain.chainId), v];
  } else head = params.version === 3 ? [SEED_TAG_V3, paramDigest(params)] : params.version === 2 ? [SEED_TAG_V2, paramDigest(params)] : [SEED_TAG];
  const c1 = params.version === 6 ? [feBytes(pi.commitment1 ?? 0n)] : [];
  const parts = [...head, pi.statementHash, feBytes(pi.commitment), ...c1, word(BigInt(pi.count)), ...pi.nets.map(word)];
  for (const m of pi.members) {
    const w = new Uint8Array(32);
    w.set(m, 12);
    parts.push(w);
  }
  if (params.version === 5) {
    const air = airOfParams(params);
    if (pi.leaves?.length !== air.SLOTS || pi.debtors?.length !== air.SLOTS) throw new RangeError("v5: a leaf and a debtor per slot are part of the seed");
    parts.push(...pi.leaves.map(word), ...pi.debtors.map((d) => word(BigInt(d))));
  }
  if (params.version === 6) {
    const air = airOfParams(params);
    if (pi.roots?.length !== 2 * air.MEMBERS) throw new RangeError("v6: two root elements per member slot are part of the seed");
    parts.push(...pi.roots.map(word));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export interface Query {
  index: number;
  trace: bigint[];
  tracePath: Uint8Array[];
  hr: bigint[]; // [H(x), R(x)]
  hrPath: Uint8Array[];
  /** v4: the 256-bit salts of the opened trace and (H, R) leaves (leaf = keccak256(salt ‖ values)). */
  traceSalt?: bigint;
  hrSalt?: bigint;
  layers: { pair: bigint[]; path: Uint8Array[] }[];
}

export interface Proof {
  traceRoot: Uint8Array;
  hrRoot: Uint8Array;
  friRoots: Uint8Array[];
  oodZ: bigint[];
  oodZw: bigint[];
  oodH: bigint;
  remainder: bigint[];
  nonce: bigint;
  queries: Query[];
}

// Web Crypto (Node 19+ and browsers), so the verifier below also bundles for the browser.
function randomElement(): bigint {
  return bytesToBig(globalThis.crypto.getRandomValues(new Uint8Array(48))) % P;
}

/** n uniformly random 256-bit leaf salts (v4), from Web Crypto in 64 KiB requests. */
function randomSalts(n: number): bigint[] {
  const out = new Array<bigint>(n);
  const per = 2048; // 2048 × 32 bytes = the 65,536-byte getRandomValues limit
  for (let i = 0; i < n; i += per) {
    const k = Math.min(per, n - i);
    const b = globalThis.crypto.getRandomValues(new Uint8Array(32 * k));
    for (let j = 0; j < k; j++) out[i + j] = bytesToBig(b.subarray(32 * j, 32 * j + 32));
  }
  return out;
}

/**
 * The query positions: `count` draws of the transcript mod `lde`; in v4 a position already drawn is redrawn (the next
 * transcript word), so the positions are distinct. Prover and verifier draw them the same way.
 */
export function drawQueries(tx: Transcript, count: number, lde: number, distinct: boolean): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  while (out.length < count) {
    const index = Number(tx.drawWord() & BigInt(lde - 1));
    if (distinct && seen.has(index)) continue;
    seen.add(index);
    out.push(index);
  }
  return out;
}

const domainPoint = (logN: number, shift: bigint, i: number): bigint => mul(shift, pow(rootOfUnity(logN), BigInt(i)));

/** Combines constraint values at one point into Σ α^k C_k / Z_k. */
function compose(tr: bigint[], bd: bigint[][], alphaPows: bigint[], invTransitionZ: bigint, invBoundary: bigint[], leaf?: { values: bigint[]; invZ: bigint }): bigint {
  let acc = 0n;
  for (let k = 0; k < tr.length; k++) acc = add(acc, mul(alphaPows[k], tr[k]));
  let h = mul(acc, invTransitionZ);
  let k = tr.length;
  for (let g = 0; g < bd.length; g++) {
    let s = 0n;
    for (const v of bd[g]) s = add(s, mul(alphaPows[k++], v));
    h = add(h, mul(s, invBoundary[g]));
  }
  if (leaf) {
    // v5: the leaf constraints vanish on the leaf rows LEAF_SHIFT·⟨LEAF_GEN⟩, Z(x) = (x / LEAF_SHIFT)^BLOCKS − 1
    let s = 0n;
    for (const v of leaf.values) s = add(s, mul(alphaPows[k++], v));
    h = add(h, mul(s, leaf.invZ));
  }
  return h;
}

/**
 * v5: the public interpolants at a point x: for slot parity 0 and 1, the polynomial of degree < BLOCKS through the
 * slots' leaves (resp. debtor values) on the leaf rows LEAF_SHIFT·LEAF_GEN^b, by Lagrange; and 1 / Z_leaf(x).
 */
export function leafInterpAt(air: Air, cols: bigint[][], x: bigint): { interp: bigint[]; invZ: bigint } {
  const n = air.BLOCKS;
  const u = mul(x, inv(air.LEAF_SHIFT));
  const zl = sub(pow(u, BigInt(n)), 1n);
  const roots: bigint[] = [];
  for (let b = 0, w = 1n; b < n; b++, w = mul(w, air.LEAF_GEN)) roots.push(w);
  const invs = batchInv(roots.map((w) => sub(u, w)));
  const scale = mul(zl, inv(BigInt(n)));
  const interp = cols.map(() => 0n);
  for (let b = 0; b < n; b++) {
    const l = mul(scale, mul(roots[b], invs[b]));
    for (let c = 0; c < cols.length; c++) if (cols[c][b] !== 0n) interp[c] = add(interp[c], mul(cols[c][b], l));
  }
  return { interp, invZ: inv(zl) };
}

const powers = (x: bigint, n: number): bigint[] => {
  const out = [1n];
  for (let i = 1; i < n; i++) out.push(mul(out[i - 1], x));
  return out;
};

export interface ProveInput {
  obligations: SlotObligation[];
  salt: bigint;
  statementHash: Uint8Array;
  nets: bigint[];
  members: Uint8Array[];
  /** v4: the verifier the proof is for (bound into the seed). */
  domain?: { chainId: bigint; verifier: Uint8Array };
  /** v6: each member slot's two debt-set salts (debtSetSalts in commitment-v6.ts). */
  memberSalts?: bigint[][];
  /** TESTS ONLY (v6): claim these roots instead of the trace's (with testOnlyForgeUnsatisfied: a wrong-member proof). */
  testOnlyRoots?: bigint[];
  /**
   * TESTS ONLY: a malicious prover. When the trace violates the AIR, instead of refusing, keep the low-degree part of
   * the composition (degree < 2T) and commit to it, so every commitment, opening and FRI layer is consistent and only
   * the out-of-domain identity H(z)·Z(z) = C(z) is false. A sound verifier must reject the result.
   */
  testOnlyForgeUnsatisfied?: boolean;
}

export function prove(input: ProveInput, onStep: (s: string) => void = () => {}, params: StarkParams = PARAMS): { proof: Proof; pub: PublicInputs } {
  const D = domainOf(params), air = D.air;
  const { LDE, LOG_FRI_BOUND, OMEGA_LDE, OMEGA_ROWS, LAST_ROW_POINT, NEXT_OFFSET, FRI_LAYERS } = D;
  const { ROWS, WIDTH, TRACE_LEN } = air;
  if (input.nets.length !== air.MEMBERS || input.members.length !== air.MEMBERS) throw new RangeError(`${air.MEMBERS} member slots expected`);
  const rows = air.buildRows(input.obligations, input.salt, input.memberSalts);
  const lv = air.leaves ? air.leavesOf(rows) : undefined;
  const v6 = isAirV6(air) ? air.publicOf(rows) : undefined;
  const pub: PublicInputs = {
    statementHash: input.statementHash, commitment: air.commitmentOf(rows, input.obligations.length), count: input.obligations.length,
    nets: input.nets, members: input.members, ...(input.domain ? { domain: input.domain } : {}),
    ...(lv ? { leaves: lv.leaves, debtors: lv.debtors.map(Number) } : {}),
    ...(v6 ? { commitment: v6.commitment, commitment1: v6.commitment1, roots: input.testOnlyRoots ?? v6.roots } : {}),
  };
  const ap = airPublic(pub, air);
  const tx = new Transcript(seedBytes(pub, params));

  // 1. trace: real rows at even positions, random rows at odd positions
  const coeffs: bigint[][] = [];
  const lde: bigint[][] = [];
  for (let k = 0; k < WIDTH; k++) {
    const vals = new Array<bigint>(TRACE_LEN);
    for (let j = 0; j < ROWS; j++) {
      vals[2 * j] = rows[j][k];
      vals[2 * j + 1] = randomElement();
    }
    const cf = interpolateOnCoset(vals);
    coeffs.push(cf);
    lde.push(evaluateOnCoset(cf, LDE, SHIFT));
  }
  rows.length = 0;
  onStep("trace LDE");
  // v4: leaf = keccak256(salt ‖ row) with a fresh 256-bit salt per leaf, opened only at the queried positions
  const salted = isV4(params);
  const traceSalts = salted ? randomSalts(LDE) : [];
  const hrSalts = salted ? randomSalts(LDE) : [];
  const traceTree = new MerkleTree(Array.from({ length: LDE }, (_, i) => leafHash(salted ? [traceSalts[i], ...lde.map((c) => c[i])] : lde.map((c) => c[i]))));
  tx.absorb(traceTree.root);
  const alpha = tx.drawElement();
  const alphaPows = powers(alpha, D.ALPHA_COUNT);

  // 2. composition H on the LDE domain, and the mask R
  const per = air.periodicOnCoset(LDE, SHIFT);
  const xs = new Array<bigint>(LDE);
  for (let i = 0, x = SHIFT; i < LDE; i++, x = mul(x, OMEGA_LDE)) xs[i] = x;
  // x^ROWS on the coset repeats with period LDE / ROWS
  const period = LDE / ROWS;
  const zPeriod = batchInv(Array.from({ length: period }, (_, i) => sub(pow(xs[i], BigInt(ROWS)), 1n)));
  const bInv = air.BOUNDARY_GROUP_ROWS.map((r) => batchInv(xs.map((x) => sub(x, pow(OMEGA_ROWS, BigInt(r))))));
  // v5: the public interpolants on the LDE (degree < BLOCKS, from their values on the leaf rows) and 1 / Z_leaf, whose
  // values repeat with period LDE / BLOCKS
  let leafLde: bigint[][] = [], leafInvZ: bigint[] = [];
  if (air.leaves) {
    leafLde = air.leafColumns(ap).map((vals) => evaluateOnCoset(interpolateOnCoset(vals, air.LEAF_SHIFT), LDE, SHIFT));
    const lp = LDE / air.BLOCKS, sInv = pow(inv(air.LEAF_SHIFT), BigInt(air.BLOCKS));
    leafInvZ = batchInv(Array.from({ length: lp }, (_, i) => sub(mul(pow(xs[i], BigInt(air.BLOCKS)), sInv), 1n)));
  }
  const hEvals = new Array<bigint>(LDE);
  for (let i = 0; i < LDE; i++) {
    const cur = lde.map((c) => c[i]);
    const nxt = lde.map((c) => c[(i + NEXT_OFFSET) % LDE]);
    const pv = per.map((c) => c[i]);
    const tr = air.transitionConstraints(cur, nxt, pv, ap);
    const bd = air.boundaryConstraints(cur, ap);
    const leaf = air.leaves ? { values: air.leafConstraints(cur, leafLde.map((c) => c[i])), invZ: leafInvZ[i % leafInvZ.length] } : undefined;
    hEvals[i] = compose(tr, bd, alphaPows, mul(sub(xs[i], LAST_ROW_POINT), zPeriod[i % period]), bInv.map((b) => b[i]), leaf);
  }
  bInv.length = 0;
  let hCoeffs = interpolateOnCoset(hEvals, SHIFT);
  if (hCoeffs.some((c, i) => i >= 1 << LOG_FRI_BOUND && c !== 0n)) {
    if (!input.testOnlyForgeUnsatisfied) throw new Error("the trace does not satisfy the AIR");
    hCoeffs = hCoeffs.slice(0, 1 << LOG_FRI_BOUND);
    const low = evaluateOnCoset(hCoeffs, LDE, SHIFT);
    for (let i = 0; i < LDE; i++) hEvals[i] = low[i];
  }
  const rCoeffs = Array.from({ length: 1 << LOG_FRI_BOUND }, randomElement);
  const rEvals = evaluateOnCoset(rCoeffs, LDE, SHIFT);
  onStep("composition");
  const hrTree = new MerkleTree(Array.from({ length: LDE }, (_, i) => leafHash(salted ? [hrSalts[i], hEvals[i], rEvals[i]] : [hEvals[i], rEvals[i]])));
  tx.absorb(hrTree.root);
  const z = tx.drawElement();
  if (pow(z, BigInt(ROWS)) === 1n) throw new Error("unlucky z");

  // 3. out-of-domain frame
  const zw = mul(z, OMEGA_ROWS);
  const oodZ = coeffs.map((c) => evalPoly(c, z));
  const oodZw = coeffs.map((c) => evalPoly(c, zw));
  const oodH = evalPoly(hCoeffs.slice(0, 1 << LOG_FRI_BOUND), z);
  coeffs.length = 0;
  tx.absorbElements([...oodZ, ...oodZw, oodH]);
  const gamma = tx.drawElement();
  const g = powers(gamma, 2 * WIDTH + 1);

  // 4. DEEP composition f and FRI
  const iz = batchInv(xs.map((x) => sub(x, z)));
  const izw = batchInv(xs.map((x) => sub(x, zw)));
  let cz = 0n, czw = 0n;
  for (let k = 0; k < WIDTH; k++) {
    cz = add(cz, mul(g[2 * k], oodZ[k]));
    czw = add(czw, mul(g[2 * k + 1], oodZw[k]));
  }
  let layer = new Array<bigint>(LDE);
  for (let i = 0; i < LDE; i++) {
    let a = 0n, b = 0n;
    for (let k = 0; k < WIDTH; k++) {
      a = add(a, mul(g[2 * k], lde[k][i]));
      b = add(b, mul(g[2 * k + 1], lde[k][i]));
    }
    const hz = mul(g[2 * WIDTH], sub(hEvals[i], oodH));
    layer[i] = add(add(mul(add(sub(a, cz), hz), iz[i]), mul(sub(b, czw), izw[i])), rEvals[i]);
  }
  const layers: bigint[][] = [];
  const friTrees: MerkleTree[] = [];
  let shift = SHIFT;
  for (let l = 0; l < FRI_LAYERS; l++) {
    const n = layer.length, half = n / 2;
    const tree = new MerkleTree(Array.from({ length: half }, (_, i) => leafHash([layer[i], layer[i + half]])));
    layers.push(layer);
    friTrees.push(tree);
    tx.absorb(tree.root);
    const beta = tx.drawElement();
    const w = rootOfUnity(Math.log2(n));
    const xInv = batchInv(Array.from({ length: half }, (_, i) => mul(shift, pow(w, BigInt(i)))));
    const next = new Array<bigint>(half);
    const inv2 = inv(2n);
    for (let i = 0; i < half; i++) next[i] = fold(layer[i], layer[i + half], xInv[i], beta, inv2);
    layer = next;
    shift = mul(shift, shift);
  }
  const remCoeffs = interpolateOnCoset(layer, shift);
  for (let i = 1 << LOG_REMAINDER; i < remCoeffs.length; i++) if (remCoeffs[i] !== 0n) throw new Error("FRI remainder degree");
  const remainder = remCoeffs.slice(0, 1 << LOG_REMAINDER);
  tx.absorbElements(remainder);
  onStep("FRI");

  // 5. grinding and queries
  const nonce = tx.grind(params.grindingBits);
  if (!tx.acceptNonce(nonce, params.grindingBits)) throw new Error("proof of work: the nonce found does not verify");
  onStep(`proof of work (${params.grindingBits} bits)`);
  const queries: Query[] = [];
  for (const index of drawQueries(tx, params.queries, LDE, salted)) {
    const qq: Query = {
      index, trace: lde.map((c) => c[index]), tracePath: traceTree.path(index),
      hr: [hEvals[index], rEvals[index]], hrPath: hrTree.path(index), layers: [],
      ...(salted ? { traceSalt: traceSalts[index], hrSalt: hrSalts[index] } : {}),
    };
    let idx = index;
    for (let l = 0; l < FRI_LAYERS; l++) {
      const half = layers[l].length / 2;
      const leaf = idx % half;
      qq.layers.push({ pair: [layers[l][leaf], layers[l][leaf + half]], path: friTrees[l].path(leaf) });
      idx = leaf;
    }
    queries.push(qq);
  }
  onStep("queries");
  return {
    proof: { traceRoot: traceTree.root, hrRoot: hrTree.root, friRoots: friTrees.map((t) => t.root), oodZ, oodZw, oodH, remainder, nonce, queries },
    pub,
  };
}

/** g(x²) = (f(x) + f(−x))/2 + β·(f(x) − f(−x))/(2x). */
function fold(lo: bigint, hi: bigint, xInv: bigint, beta: bigint, inv2: bigint): bigint {
  return mul(inv2, add(add(lo, hi), mul(mul(beta, xInv), sub(lo, hi))));
}

/**
 * What `verify` has just checked, in order, for a caller that shows the verification as it runs (the browser page):
 * the transcript's challenges, the AIR's constraints at z, the proof of work, then each query (its trace and (H, R)
 * Merkle paths, its FRI layers and the remainder). Observing changes nothing in the verification.
 */
export type VerifyStep =
  | { step: "transcript"; alpha: bigint; z: bigint; gamma: bigint }
  | { step: "constraints"; transition: number; boundary: number }
  | { step: "fri-commitments"; betas: bigint[] }
  | { step: "proof-of-work"; bits: number; nonce: bigint }
  | { step: "query"; q: number; index: number; merklePaths: number; friFolds: number };

/** Verifies a proof against its public inputs; returns a reason on failure (mirror of NettingStark{,V2,V3}.sol). */
export function verify(
  pub: PublicInputs,
  proof: Proof,
  params: StarkParams = PARAMS,
  onStep: (s: VerifyStep) => void = () => {},
): { ok: true } | { ok: false; reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason });
  const D = domainOf(params), air = D.air;
  const { LDE, LOG_LDE, OMEGA_ROWS, LAST_ROW_POINT, FRI_LAYERS } = D;
  const { ROWS, WIDTH } = air;
  if (pub.nets.length !== air.MEMBERS || pub.members.length !== air.MEMBERS) return fail("shape");
  if (proof.oodZ.length !== WIDTH || proof.oodZw.length !== WIDTH || proof.friRoots.length !== FRI_LAYERS) return fail("shape");
  if (proof.remainder.length !== 1 << LOG_REMAINDER || proof.queries.length !== params.queries) return fail("shape");
  if (proof.queries.some((q) => q.trace.length !== WIDTH || q.hr.length !== 2 || q.layers.length !== FRI_LAYERS)) return fail("shape");
  const all = [...proof.oodZ, ...proof.oodZw, proof.oodH, ...proof.remainder, ...proof.queries.flatMap((q) => [...q.trace, ...q.hr, ...q.layers.flatMap((l) => l.pair)])];
  if (all.some((v) => v < 0n || v >= P)) return fail("non-canonical field element");
  // public inputs in range, so their seed encoding is the only one (audit I-4)
  if (pub.count < 0 || pub.count > air.SLOTS || pub.commitment < 0n || pub.commitment >= P) return fail("public input range");
  if (pub.nets.some((n) => n >= 1n << 128n || n <= -(1n << 128n))) return fail("public input range");
  if (isV4(params) && (!pub.domain || pub.domain.verifier.length !== 20)) return fail("shape: a v4 proof is for one verifier (chain id and address)");
  if (air.leaves) {
    if (pub.leaves?.length !== air.SLOTS || pub.debtors?.length !== air.SLOTS) return fail("shape: v5 has a leaf and a debtor per slot");
    if (pub.leaves.some((l) => l < 0n || l >= P) || pub.debtors.some((d) => !Number.isInteger(d) || d < 0 || d > air.MEMBERS)) return fail("public input range");
    // canonical public inputs: an inactive slot (debtor 0) has leaf 0
    if (pub.debtors.some((d, i) => d === 0 && pub.leaves![i] !== 0n)) return fail("public input range");
  }
  if (isAirV6(air)) {
    if (pub.roots?.length !== 2 * air.MEMBERS || pub.commitment1 === undefined) return fail("shape: v6 has C1 and two root elements per member slot");
    if (pub.commitment1 < 0n || pub.commitment1 >= P || pub.roots.some((r) => r < 0n || r >= P)) return fail("public input range");
    if (pub.members.some((m) => m.length !== 20)) return fail("shape: member entries are 20-byte addresses");
  }
  const ap = airPublic(pub, air);
  const tx = new Transcript(seedBytes(pub, params));
  tx.absorb(proof.traceRoot);
  const alpha = tx.drawElement();
  const alphaPows = powers(alpha, D.ALPHA_COUNT);
  tx.absorb(proof.hrRoot);
  const z = tx.drawElement();
  if (pow(z, BigInt(ROWS)) === 1n) return fail("z in the trace domain");
  const zw = mul(z, OMEGA_ROWS);
  tx.absorbElements([...proof.oodZ, ...proof.oodZw, proof.oodH]);
  const gamma = tx.drawElement();
  onStep({ step: "transcript", alpha, z, gamma });

  // out-of-domain consistency: H(z) = Σ α^k C_k(z) / Z_k(z)
  const tr = air.transitionConstraints(proof.oodZ, proof.oodZw, air.periodicAt(z), ap);
  const bd = air.boundaryConstraints(proof.oodZ, ap);
  const bInv = air.BOUNDARY_GROUP_ROWS.map((r) => inv(sub(z, pow(OMEGA_ROWS, BigInt(r)))));
  const invTransitionZ = mul(sub(z, LAST_ROW_POINT), inv(sub(pow(z, BigInt(ROWS)), 1n))); // (z − ω^(R−1)) / (z^R − 1)
  const li = air.leaves ? leafInterpAt(air, air.leafColumns(ap), z) : undefined;
  const leaf = li ? { values: air.leafConstraints(proof.oodZ, li.interp), invZ: li.invZ } : undefined;
  if (compose(tr, bd, alphaPows, invTransitionZ, bInv, leaf) !== proof.oodH) return fail("out-of-domain constraint check");
  onStep({ step: "constraints", transition: tr.length, boundary: bd.reduce((n, g) => n + g.length, 0) + (leaf?.values.length ?? 0) });

  const betas: bigint[] = [];
  for (const r of proof.friRoots) {
    tx.absorb(r);
    betas.push(tx.drawElement());
  }
  onStep({ step: "fri-commitments", betas });
  tx.absorbElements(proof.remainder);
  if (!tx.acceptNonce(proof.nonce, params.grindingBits)) return fail("proof of work");
  onStep({ step: "proof-of-work", bits: params.grindingBits, nonce: proof.nonce });

  const g = powers(gamma, 2 * WIDTH + 1);
  let cz = 0n, czw = 0n;
  for (let k = 0; k < WIDTH; k++) {
    cz = add(cz, mul(g[2 * k], proof.oodZ[k]));
    czw = add(czw, mul(g[2 * k + 1], proof.oodZw[k]));
  }
  const inv2 = inv(2n);
  const salted = isV4(params);
  if (salted && proof.queries.some((q) => q.traceSalt === undefined || q.hrSalt === undefined || q.traceSalt < 0n || q.traceSalt >= 1n << 256n || q.hrSalt < 0n || q.hrSalt >= 1n << 256n)) return fail("shape");
  const positions = drawQueries(tx, params.queries, LDE, salted);
  for (let q = 0; q < params.queries; q++) {
    const qq = proof.queries[q];
    const index = positions[q];
    const traceLeaf = leafHash(salted ? [qq.traceSalt!, ...qq.trace] : qq.trace);
    const hrLeaf = leafHash(salted ? [qq.hrSalt!, ...qq.hr] : qq.hr);
    if (!verifyPath(proof.traceRoot, traceLeaf, index, qq.tracePath) || qq.tracePath.length !== LOG_LDE) return fail(`query ${q}: trace path`);
    if (!verifyPath(proof.hrRoot, hrLeaf, index, qq.hrPath) || qq.hrPath.length !== LOG_LDE) return fail(`query ${q}: composition path`);
    const x = domainPoint(LOG_LDE, SHIFT, index);
    let a = 0n, b = 0n;
    for (let k = 0; k < WIDTH; k++) {
      a = add(a, mul(g[2 * k], qq.trace[k]));
      b = add(b, mul(g[2 * k + 1], qq.trace[k]));
    }
    const hz = mul(g[2 * WIDTH], sub(qq.hr[0], proof.oodH));
    let expected = add(add(mul(add(sub(a, cz), hz), inv(sub(x, z))), mul(sub(b, czw), inv(sub(x, zw)))), qq.hr[1]);
    let idx = index, logN = LOG_LDE, shift = SHIFT;
    for (let l = 0; l < FRI_LAYERS; l++) {
      const half = 1 << (logN - 1);
      const leaf = idx % half;
      const { pair, path } = qq.layers[l];
      if (path.length !== logN - 1 || !verifyPath(proof.friRoots[l], leafHash(pair), leaf, path)) return fail(`query ${q}: FRI layer ${l} path`);
      if ((idx >= half ? pair[1] : pair[0]) !== expected) return fail(`query ${q}: FRI layer ${l} value`);
      const xl = domainPoint(logN, shift, leaf);
      expected = fold(pair[0], pair[1], inv(xl), betas[l], inv2);
      idx = leaf;
      logN -= 1;
      shift = mul(shift, shift);
    }
    if (evalPoly(proof.remainder, domainPoint(logN, shift, idx)) !== expected) return fail(`query ${q}: remainder`);
    onStep({ step: "query", q, index, merklePaths: 2 + FRI_LAYERS, friFolds: FRI_LAYERS });
  }
  return { ok: true };
}

export { equal };

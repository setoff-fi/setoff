// A hash-based zero-knowledge STARK for the netting AIR (air.ts): DEEP-ALI + FRI over the Stark252 field, Keccak-256
// Merkle commitments and Fiat–Shamir. No elliptic curve, no pairing, no trusted setup. contracts/src/NettingStark.sol
// verifies exactly these proofs; `verify` below is its line-by-line TypeScript mirror.
//
// Protocol (all challenges from the transcript in merkle.ts, seeded with the public inputs):
//   1. commit the trace LDE (40 columns, degree < 2048, on 3·⟨ω_32768⟩)                         → α
//   2. commit (H, R): H the composition Σ α^k C_k / Z_k (degree < 4096), R a random mask (degree < 4096) → z
//   3. send T_k(z), T_k(ω_1024·z) for every column and H(z)                                         → γ
//   4. FRI on f = Σ_k γ^2k (T_k − T_k(z))/(x − z) + γ^(2k+1) (T_k − T_k(ωz))/(x − ωz) + γ^80 (H − H(z))/(x − z) + R,
//      degree < 4096: 7 folding layers (factor 2, challenge β_i after each commitment), remainder of degree < 32
//   5. proof of work (params.grindingBits), then params.queries positions in [0, 32768)
// Zero knowledge: every odd trace row is uniformly random, so the 2·QUERIES + 2 trace evaluations the verifier learns
// (at the query points, their ω-shifts through H, z and ωz) are uniform; R is uniform of degree < 4096, so f and every
// FRI layer are uniform and independent of the witness.
import { randomBytes } from "node:crypto";
import {
  P, add, batchInv, bytesToBig, evalPoly, evaluateOnCoset, fe, feBytes, interpolateOnCoset, inv, mul, pow, rootOfUnity, sub,
} from "./field.ts";
import {
  BOUNDARY_GROUP_ROWS, LOG_ROWS, LOG_TRACE, ROWS, TRACE_LEN, TRANSITION_COUNT, WIDTH, boundaryConstraints, buildRows,
  periodicAt, periodicOnCoset, transitionConstraints, type AirPublic, type SlotObligation, commitmentOf,
} from "./air.ts";
import { MerkleTree, Transcript, equal, leafHash, verifyPath } from "./merkle.ts";

export const LOG_BLOWUP = 3;
export const LOG_FRI_BOUND = LOG_TRACE + 1; // f has degree < 4096
export const LOG_LDE = LOG_FRI_BOUND + LOG_BLOWUP; // 32768 points
export const LDE = 1 << LOG_LDE;
export const FRI_LAYERS = 7;
export const LOG_REMAINDER = LOG_FRI_BOUND - FRI_LAYERS; // remainder degree < 32
export const SHIFT = 3n;
export const SEED_TAG = new TextEncoder().encode("SETOFF/v1/stark-netting");

/** The two soundness knobs; everything else (field, AIR, blowup, FRI shape) is fixed. */
export interface StarkParams {
  queries: number;
  grindingBits: number;
}
/** NettingVerifier v1 (0x49e3…d4b1, court v6, epochs 19–): 36 queries, 22 bits of proof of work. */
export const PARAMS_V1: StarkParams = Object.freeze({ queries: 36, grindingBits: 22 });
/**
 * NettingVerifier v2 (court v7): 80 queries, 26 bits, sized for a quantum adversary. With blowup 8 (rate ρ = 1/8):
 *   classical  conjectured 80·3 + 26 = 266 bits, proven (Johnson bound, ≈ log2(1/√ρ) = 1.5 bits/query) 80·1.5 + 26 = 146
 *   QROM       Grover halves every Fiat–Shamir term: conjectured 133 bits, proven 73 bits
 */
export const PARAMS_V2: StarkParams = Object.freeze({ queries: 80, grindingBits: 26 });
export const PARAMS = PARAMS_V2;
export const QUERIES = PARAMS.queries;
export const GRINDING_BITS = PARAMS.grindingBits;

/** The soundness figures of a parameter set (bits): see PARAMS_V2. */
export function securityOf(p: StarkParams) {
  const conjectured = p.queries * LOG_BLOWUP + p.grindingBits;
  const proven = (p.queries * LOG_BLOWUP) / 2 + p.grindingBits;
  return { conjectured, proven, qromConjectured: conjectured / 2, qromProven: proven / 2 };
}
/** Conjectured classical security (ethSTARK conjecture) of the current parameters. */
export const CONJECTURED_SECURITY_BITS = securityOf(PARAMS).conjectured;

const OMEGA_LDE = rootOfUnity(LOG_LDE);
const OMEGA_ROWS = rootOfUnity(LOG_ROWS); // the "next row" shift (real rows are every other trace row)
const LAST_ROW_POINT = pow(OMEGA_ROWS, BigInt(ROWS - 1));
const NEXT_OFFSET = LDE >> LOG_ROWS; // ω_1024 = ω_LDE^32

/** What the proof is about, as the verifier contract receives it. */
export interface PublicInputs {
  statementHash: Uint8Array; // SHA-256 of the Setoff statement bytes
  commitment: bigint; // C, the salted Poseidon commitment to the obligations
  count: number;
  nets: bigint[]; // signed, per member slot
  members: Uint8Array[]; // 20-byte addresses per slot; all zero = unused slot
}

export function airPublic(pi: PublicInputs): AirPublic {
  return {
    commitment: pi.commitment,
    count: BigInt(pi.count),
    nets: pi.nets.map(fe),
    valid: pi.members.map((m) => (m.some((b) => b !== 0) ? 1n : 0n)),
  };
}

const word = (v: bigint): Uint8Array => feBytes(v < 0n ? (1n << 256n) + v : v);

/** keccak seed = TAG ‖ statementHash ‖ C ‖ count ‖ int256 nets[4] ‖ uint256 members[4] (abi.encodePacked). */
export function seedBytes(pi: PublicInputs): Uint8Array {
  const parts = [SEED_TAG, pi.statementHash, feBytes(pi.commitment), word(BigInt(pi.count)), ...pi.nets.map(word)];
  for (const m of pi.members) {
    const w = new Uint8Array(32);
    w.set(m, 12);
    parts.push(w);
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

function randomElement(): bigint {
  return bytesToBig(randomBytes(48)) % P;
}

const domainPoint = (logN: number, shift: bigint, i: number): bigint => mul(shift, pow(rootOfUnity(logN), BigInt(i)));

/** Combines constraint values at one point into Σ α^k C_k / Z_k. */
function compose(tr: bigint[], bd: bigint[][], x: bigint, alphaPows: bigint[], invTransitionZ: bigint, invBoundary: bigint[]): bigint {
  let acc = 0n;
  for (let k = 0; k < tr.length; k++) acc = add(acc, mul(alphaPows[k], tr[k]));
  let h = mul(acc, invTransitionZ);
  let k = tr.length;
  for (let g = 0; g < bd.length; g++) {
    let s = 0n;
    for (const v of bd[g]) s = add(s, mul(alphaPows[k++], v));
    h = add(h, mul(s, invBoundary[g]));
  }
  return h;
}

const ALPHA_COUNT = TRANSITION_COUNT + 13;
const powers = (x: bigint, n: number): bigint[] => {
  const out = [1n];
  for (let i = 1; i < n; i++) out.push(mul(out[i - 1], x));
  return out;
};

/** 1 / Z_transition(x) = (x − ω^1023) / (x^1024 − 1). */
const invTransitionDivisor = (x: bigint): bigint => mul(sub(x, LAST_ROW_POINT), inv(sub(pow(x, BigInt(ROWS)), 1n)));

export interface ProveInput {
  obligations: SlotObligation[];
  salt: bigint;
  statementHash: Uint8Array;
  nets: bigint[];
  members: Uint8Array[];
  /**
   * TESTS ONLY: a malicious prover. When the trace violates the AIR, instead of refusing, keep the low-degree part of
   * the composition (degree < 4096) and commit to it, so every commitment, opening and FRI layer is consistent and only
   * the out-of-domain identity H(z)·Z(z) = C(z) is false. A sound verifier must reject the result.
   */
  testOnlyForgeUnsatisfied?: boolean;
}

export function prove(input: ProveInput, onStep: (s: string) => void = () => {}, params: StarkParams = PARAMS): { proof: Proof; pub: PublicInputs } {
  const rows = buildRows(input.obligations, input.salt);
  const pub: PublicInputs = {
    statementHash: input.statementHash, commitment: commitmentOf(rows), count: input.obligations.length,
    nets: input.nets, members: input.members,
  };
  const ap = airPublic(pub);
  const tx = new Transcript(seedBytes(pub));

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
  onStep("trace LDE");
  const traceTree = new MerkleTree(Array.from({ length: LDE }, (_, i) => leafHash(lde.map((c) => c[i]))));
  tx.absorb(traceTree.root);
  const alpha = tx.drawElement();
  const alphaPows = powers(alpha, ALPHA_COUNT);

  // 2. composition H on the LDE domain, and the mask R
  const per = periodicOnCoset(LDE, SHIFT);
  const xs = new Array<bigint>(LDE);
  for (let i = 0, x = SHIFT; i < LDE; i++, x = mul(x, OMEGA_LDE)) xs[i] = x;
  const zerofier = batchInv(xs.map((x) => sub(pow(x, BigInt(ROWS)), 1n)));
  const bInv = BOUNDARY_GROUP_ROWS.map((r) => batchInv(xs.map((x) => sub(x, pow(OMEGA_ROWS, BigInt(r))))));
  const hEvals = new Array<bigint>(LDE);
  for (let i = 0; i < LDE; i++) {
    const cur = lde.map((c) => c[i]);
    const nxt = lde.map((c) => c[(i + NEXT_OFFSET) % LDE]);
    const pv = per.map((c) => c[i]);
    const tr = transitionConstraints(cur, nxt, pv, ap);
    const bd = boundaryConstraints(cur, ap);
    hEvals[i] = compose(tr, bd, xs[i], alphaPows, mul(sub(xs[i], LAST_ROW_POINT), zerofier[i]), bInv.map((b) => b[i]));
  }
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
  const hrTree = new MerkleTree(Array.from({ length: LDE }, (_, i) => leafHash([hEvals[i], rEvals[i]])));
  tx.absorb(hrTree.root);
  const z = tx.drawElement();
  if (pow(z, BigInt(ROWS)) === 1n) throw new Error("unlucky z");

  // 3. out-of-domain frame
  const zw = mul(z, OMEGA_ROWS);
  const oodZ = coeffs.map((c) => evalPoly(c, z));
  const oodZw = coeffs.map((c) => evalPoly(c, zw));
  const oodH = evalPoly(hCoeffs.slice(0, 1 << LOG_FRI_BOUND), z);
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
  for (let q = 0; q < params.queries; q++) {
    const index = Number(tx.drawWord() & BigInt(LDE - 1));
    const qq: Query = {
      index, trace: lde.map((c) => c[index]), tracePath: traceTree.path(index),
      hr: [hEvals[index], rEvals[index]], hrPath: hrTree.path(index), layers: [],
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

/** Verifies a proof against its public inputs; returns a reason on failure (mirror of NettingVerifier.sol). */
export function verify(pub: PublicInputs, proof: Proof, params: StarkParams = PARAMS): { ok: true } | { ok: false; reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason });
  if (pub.nets.length !== 4 || pub.members.length !== 4) return fail("shape");
  if (proof.oodZ.length !== WIDTH || proof.oodZw.length !== WIDTH || proof.friRoots.length !== FRI_LAYERS) return fail("shape");
  if (proof.remainder.length !== 1 << LOG_REMAINDER || proof.queries.length !== params.queries) return fail("shape");
  const all = [...proof.oodZ, ...proof.oodZw, proof.oodH, ...proof.remainder, ...proof.queries.flatMap((q) => [...q.trace, ...q.hr, ...q.layers.flatMap((l) => l.pair)])];
  if (all.some((v) => v < 0n || v >= P)) return fail("non-canonical field element");
  const ap = airPublic(pub);
  const tx = new Transcript(seedBytes(pub));
  tx.absorb(proof.traceRoot);
  const alphaPows = powers(tx.drawElement(), ALPHA_COUNT);
  tx.absorb(proof.hrRoot);
  const z = tx.drawElement();
  if (pow(z, BigInt(ROWS)) === 1n) return fail("z in the trace domain");
  const zw = mul(z, OMEGA_ROWS);
  tx.absorbElements([...proof.oodZ, ...proof.oodZw, proof.oodH]);
  const gamma = tx.drawElement();

  // out-of-domain consistency: H(z) = Σ α^k C_k(z) / Z_k(z)
  const tr = transitionConstraints(proof.oodZ, proof.oodZw, periodicAt(z), ap);
  const bd = boundaryConstraints(proof.oodZ, ap);
  const bInv = BOUNDARY_GROUP_ROWS.map((r) => inv(sub(z, pow(OMEGA_ROWS, BigInt(r)))));
  if (compose(tr, bd, z, alphaPows, invTransitionDivisor(z), bInv) !== proof.oodH) return fail("out-of-domain constraint check");

  const betas: bigint[] = [];
  for (const r of proof.friRoots) {
    tx.absorb(r);
    betas.push(tx.drawElement());
  }
  tx.absorbElements(proof.remainder);
  if (!tx.acceptNonce(proof.nonce, params.grindingBits)) return fail("proof of work");

  const g = powers(gamma, 2 * WIDTH + 1);
  let cz = 0n, czw = 0n;
  for (let k = 0; k < WIDTH; k++) {
    cz = add(cz, mul(g[2 * k], proof.oodZ[k]));
    czw = add(czw, mul(g[2 * k + 1], proof.oodZw[k]));
  }
  const inv2 = inv(2n);
  for (let q = 0; q < params.queries; q++) {
    const qq = proof.queries[q];
    const index = Number(tx.drawWord() & BigInt(LDE - 1));
    if (!verifyPath(proof.traceRoot, leafHash(qq.trace), index, qq.tracePath) || qq.tracePath.length !== LOG_LDE) return fail(`query ${q}: trace path`);
    if (!verifyPath(proof.hrRoot, leafHash(qq.hr), index, qq.hrPath) || qq.hrPath.length !== LOG_LDE) return fail(`query ${q}: composition path`);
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
  }
  return { ok: true };
}

export { equal };

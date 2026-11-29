// The netting AIR (docs/PROTOCOL.md §3.13), for a shape (member slots M, obligation slots S). One trace, S/2 blocks of
// 128 constrained rows; block b carries two obligation slots (2b and 2b + 1) and one Poseidon permutation absorbing
// their packed values. The constraints say:
//
//   * every active slot holds (debtor d, creditor c, amount a) with d ≠ c, both among the listed members, and
//     1 ≤ a ≤ 10^15 (two 50-bit decompositions: a − 1 and 10^15 − a); an inactive slot holds a = 0 and no party;
//   * the per-member running balances start at 0 and end at the public nets (Σ received − Σ paid);
//   * the active slots number exactly `count`;
//   * the salted Poseidon sponge (poseidon.ts) of the packed slot values is the public commitment C, where
//       v = 16·a + 4·(d mod 4) + (c mod 4) + 2^54·(⌈M/4⌉·⌊d/4⌋ + ⌊c/4⌋)
//     (= 16·a + 4·d + c for the first four members: v1 and v2's packing). The salt sits in the capacity lane and is
//     never revealed.
//   * v3 (S > 16, "two-length commitment"): when count ≤ 16, C is the sponge state after the first 16 slots (8 blocks,
//     exactly v1/v2's C, so the RISC Zero guest of §3.12, pinned on chain, computes the same C for those epochs) and
//     the first 16 slots hold all `count` active slots; when count > 16, C is the state after all S slots. The public
//     input `small` (1 iff count ≤ 16) selects which; the verifier derives it from the proven count.
//
// Real (constrained) rows sit at the even positions of a 2·(64·S)-row trace; the odd positions are uniformly random so
// that the openings reveal nothing about the obligations (zero knowledge, see stark.ts).
import { P, add, batchInv, evaluateOnCoset, fe, interpolateOnCoset, inv, mul, pow, rootOfUnity, sub } from "./field.ts";
import { ROUNDS, ROUND_CONSTANTS, isFullRound, mds, round } from "./poseidon.ts";

export const BLOCK = 128;
export const AMOUNT_BITS = 50;
export const MAX_AMOUNT = 10n ** 15n; // MAX_OBLIGATION_UQOR (< 2^50)
/** The obligations v1/v2's commitment covers (8 blocks); v3 commits after them when count ≤ SMALL_SLOTS. */
export const SMALL_SLOTS = 16;
const TOP = 1n << 54n; // 16·a + 15 < 2^54 for a < 2^50

// ---- periodic columns (period 128 over the real rows) ----
export const PER = { k0: 0, k1: 1, k2: 2, rf: 3, rp: 4, idle: 5, last: 6, start: 7, acc: 8, chk: 9 } as const;
export const PERIODIC_COUNT = 10;

/** The value of each periodic column at row offset r of a block. */
export function periodicRow(r: number): bigint[] {
  const k = r < ROUNDS ? ROUND_CONSTANTS[r] : [0n, 0n, 0n];
  const b = (x: boolean) => (x ? 1n : 0n);
  return [
    k[0], k[1], k[2],
    b(r < ROUNDS && isFullRound(r)), b(r < ROUNDS && !isFullRound(r)), b(r >= ROUNDS && r < BLOCK - 1), b(r === BLOCK - 1),
    b(r === 0), b(r < AMOUNT_BITS - 1), b(r === AMOUNT_BITS - 1),
  ];
}

export const INV_BLOCK = inv(BigInt(BLOCK));

/** Public inputs of the AIR (field elements). `valid[m]` = 1 if member slot m is a listed member. */
export interface AirPublic {
  commitment: bigint;
  count: bigint;
  nets: bigint[]; // field elements (negative nets as p − |net|)
  valid: bigint[];
  /** Two-length commitment (v3) only: 1 if count ≤ 16 (C after 16 slots), else 0 (C after all slots). */
  small?: bigint;
  /**
   * v5 (leaves) only, per obligation slot: the slot's leaf L = hades(v, x, 0)[0] (0 for an inactive slot) and its debtor
   * as member slot + 1 (0 for an inactive slot). Public: the verifier checks each debtor's ML-DSA-87 signature over L.
   */
  leaves?: bigint[];
  debtors?: bigint[];
  /** v6 (prototype): C's second element, and the members' debt-set roots [R_0,1, R_0,2, R_1,1, …] (2 per member slot). */
  commitment1?: bigint;
  roots?: bigint[];
}

export interface SlotObligation {
  debtor: number; // member slot 0..M−1
  creditor: number;
  amount: bigint;
  /** v5 (leaves): the private second input of the slot's leaf permutation (obligationLeafX in commitment.ts). */
  leafX?: bigint;
}

export interface Cols {
  a: (x: number) => number;
  d: (x: number, m: number) => number;
  c: (x: number, m: number) => number;
  bx: (x: number) => number;
  by: (x: number) => number;
  ax: (x: number) => number;
  ay: (x: number) => number;
  bal: (m: number) => number;
  cnt: number;
  s: (j: number) => number;
  q: (j: number) => number;
  w: (j: number) => number;
  /** v5 (leaves): slot x's leaf permutation state, its squares and cubes (lanes j = 0..2). */
  ls: (x: number, j: number) => number;
  lq: (x: number, j: number) => number;
  lw: (x: number, j: number) => number;
}

export interface Air {
  MEMBERS: number;
  SLOTS: number;
  BLOCKS: number;
  ROWS: number;
  LOG_ROWS: number;
  LOG_TRACE: number;
  TRACE_LEN: number;
  SLOT_WIDTH: number;
  WIDTH: number;
  /** Row where the last permutation ends: C = s0 there (when count > 16 in v3, always in v1/v2). */
  COMMIT_ROW: number;
  /** v3 only: row where block 7's permutation ends (C = s0 there when count ≤ 16), and block 7's last row. */
  SMALL_COMMIT_ROW?: number;
  SMALL_END_ROW?: number;
  twoLength: boolean;
  col: Cols;
  TRANSITION_COUNT: number;
  BOUNDARY_COUNT: number;
  BOUNDARY_GROUP_ROWS: number[];
  PERIODIC_EXP: bigint;
  packed: (a: bigint, d: number, c: number) => bigint;
  transitionConstraints: (c: bigint[], n: bigint[], per: bigint[], pub: AirPublic) => bigint[];
  boundaryConstraints: (r: bigint[], pub: AirPublic) => bigint[][];
  buildRows: (obligations: SlotObligation[], salt: bigint, memberSalts?: bigint[][]) => bigint[][];
  commitmentOf: (rows: bigint[][], count?: number) => bigint;
  periodicAt: (x: bigint) => bigint[];
  periodicOnCoset: (n: number, shift: bigint) => bigint[][];
  /** v5: per-slot leaves, proven by a leaf permutation per slot and bound to public values on the leaf rows. */
  leaves: boolean;
  /** v5: number of leaf constraints (4), on the rows b·128 + ROUNDS (the coset LEAF_SHIFT·⟨LEAF_GEN⟩ of size BLOCKS). */
  LEAF_COUNT: number;
  LEAF_SHIFT: bigint;
  LEAF_GEN: bigint;
  /** v5: the 4 leaf constraints at a row, given the public interpolants [IL0, ID0, IL1, ID1] at that point. */
  leafConstraints: (r: bigint[], interp: bigint[]) => bigint[];
  /** v5: the public leaf/debtor values of slot x (0, 1) over the blocks: [leaves of x, debtors of x]. */
  leafColumns: (pub: AirPublic) => bigint[][];
  /** v5: the leaves and debtor values the trace proves (per slot, inactive = 0). */
  leavesOf: (rows: bigint[][]) => { leaves: bigint[]; debtors: bigint[] };
}

const cache = new Map<string, Air>();

/** The AIR for M member slots and S obligation slots (S even, a power of two, ≥ 16); `leaves`: v5's per-slot leaves. */
export function airOf(members: number, slots: number, leaves = false): Air {
  const key = `${members}/${slots}${leaves ? "/leaves" : ""}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (slots < SMALL_SLOTS || slots & (slots - 1)) throw new RangeError("slots: a power of two, at least 16");
  if (members < 2 || members % 4 !== 0) throw new RangeError("members: a multiple of 4");
  const M = members;
  const BLOCKS = slots / 2;
  const ROWS = BLOCK * BLOCKS;
  const LOG_ROWS = Math.log2(ROWS);
  const LOG_TRACE = LOG_ROWS + 1;
  const SW = 1 + 2 * M + 4;
  const base = 2 * SW;
  const col: Cols = {
    a: (x) => x * SW,
    d: (x, m) => x * SW + 1 + m,
    c: (x, m) => x * SW + 1 + M + m,
    bx: (x) => x * SW + 1 + 2 * M,
    by: (x) => x * SW + 2 + 2 * M,
    ax: (x) => x * SW + 3 + 2 * M,
    ay: (x) => x * SW + 4 + 2 * M,
    bal: (m) => base + m,
    cnt: base + M,
    s: (j) => base + M + 1 + j,
    q: (j) => base + M + 4 + j,
    w: (j) => base + M + 7 + j,
    ls: (x, j) => base + M + 10 + 9 * x + j,
    lq: (x, j) => base + M + 13 + 9 * x + j,
    lw: (x, j) => base + M + 16 + 9 * x + j,
  };
  const WIDTH = base + M + 10 + (leaves ? 18 : 0);
  const COMMIT_ROW = (BLOCKS - 1) * BLOCK + ROUNDS;
  const twoLength = slots > SMALL_SLOTS;
  const SMALL_COMMIT_ROW = (SMALL_SLOTS / 2 - 1) * BLOCK + ROUNDS;
  const SMALL_END_ROW = (SMALL_SLOTS / 2) * BLOCK - 1;
  const K = BigInt(Math.ceil(M / 4));
  const dCoef = Array.from({ length: M }, (_, m) => 4n * BigInt(m % 4) + TOP * K * BigInt(m >> 2));
  const cCoef = Array.from({ length: M }, (_, m) => BigInt(m % 4) + TOP * BigInt(m >> 2));
  const packed = (a: bigint, d: number, c: number): bigint => fe(16n * a + dCoef[d] + cCoef[c]);

  const slotPacked = (r: bigint[], x: number): bigint => {
    let v = mul(16n, r[col.a(x)]);
    for (let m = 0; m < M; m++) v = add(v, add(mul(dCoef[m], r[col.d(x, m)]), mul(cCoef[m], r[col.c(x, m)])));
    return v;
  };
  const slotActive = (r: bigint[], x: number): bigint => {
    let e = 0n;
    for (let m = 0; m < M; m++) e = add(e, r[col.d(x, m)]);
    return e;
  };
  /** inv128 · Σ_slots a·(C_m − D_m): one row's share of a block's balance change for member m. */
  const balanceStep = (r: bigint[], m: number): bigint => {
    let s = 0n;
    for (let x = 0; x < 2; x++) s = add(s, mul(r[col.a(x)], sub(r[col.c(x, m)], r[col.d(x, m)])));
    return mul(INV_BLOCK, s);
  };
  const countStep = (r: bigint[]): bigint => mul(INV_BLOCK, add(slotActive(r, 0), slotActive(r, 1)));

  const TRANSITION_COUNT = 2 * (2 * M + 4 + 8 + 2 * M + 1) + 15 + M + 1 + (leaves ? 28 : 0);
  const debtorValue = (r: bigint[], x: number): bigint => {
    let e = 0n;
    for (let m = 0; m < M; m++) e = add(e, mul(BigInt(m + 1), r[col.d(x, m)]));
    return e;
  };

  /** Transition constraints on (row, next row); all vanish on rows 0..ROWS−2 of a valid trace. */
  function transitionConstraints(c: bigint[], n: bigint[], per: bigint[], pub: AirPublic): bigint[] {
    const out: bigint[] = [];
    const bool = (v: bigint) => mul(v, sub(v, 1n));
    const inner = sub(1n, per[PER.last]);
    for (let x = 0; x < 2; x++) {
      let sd = 0n, sc = 0n, dc = 0n, invalid = 0n;
      for (let m = 0; m < M; m++) {
        const d = c[col.d(x, m)], cr = c[col.c(x, m)];
        out.push(bool(d));
        out.push(bool(cr));
        sd = add(sd, d);
        sc = add(sc, cr);
        dc = add(dc, mul(d, cr));
        invalid = add(invalid, mul(sub(1n, pub.valid[m]), add(d, cr)));
      }
      out.push(bool(sd), sub(sc, sd), dc, invalid);
      const a = c[col.a(x)];
      out.push(bool(c[col.bx(x)]), bool(c[col.by(x)]));
      out.push(mul(per[PER.start], sub(c[col.ax(x)], c[col.bx(x)])), mul(per[PER.start], sub(c[col.ay(x)], c[col.by(x)])));
      out.push(
        mul(per[PER.acc], sub(n[col.ax(x)], add(mul(2n, c[col.ax(x)]), n[col.bx(x)]))),
        mul(per[PER.acc], sub(n[col.ay(x)], add(mul(2n, c[col.ay(x)]), n[col.by(x)]))),
      );
      out.push(
        mul(per[PER.chk], sub(c[col.ax(x)], sub(a, sd))),
        mul(per[PER.chk], sub(c[col.ay(x)], sub(mul(sd, MAX_AMOUNT), a))),
      );
      out.push(mul(inner, sub(n[col.a(x)], a)));
      for (let m = 0; m < M; m++) out.push(mul(inner, sub(n[col.d(x, m)], c[col.d(x, m)])));
      for (let m = 0; m < M; m++) out.push(mul(inner, sub(n[col.c(x, m)], c[col.c(x, m)])));
    }
    const y = [0, 1, 2].map((j) => add(c[col.s(j)], per[PER.k0 + j]));
    for (let j = 0; j < 3; j++) out.push(sub(c[col.q(j)], mul(y[j], y[j])));
    for (let j = 0; j < 3; j++) out.push(sub(c[col.w(j)], mul(c[col.q(j)], y[j])));
    const roundSel = add(per[PER.rf], per[PER.rp]);
    const u = [
      add(mul(per[PER.rf], c[col.w(0)]), mul(per[PER.rp], y[0])),
      add(mul(per[PER.rf], c[col.w(1)]), mul(per[PER.rp], y[1])),
      mul(roundSel, c[col.w(2)]),
    ];
    const mixed = mds(u);
    for (let j = 0; j < 3; j++) out.push(sub(mul(roundSel, n[col.s(j)]), mixed[j]));
    for (let j = 0; j < 3; j++) out.push(mul(per[PER.idle], sub(n[col.s(j)], c[col.s(j)])));
    out.push(mul(per[PER.last], sub(n[col.s(0)], add(c[col.s(0)], slotPacked(n, 0)))));
    out.push(mul(per[PER.last], sub(n[col.s(1)], add(c[col.s(1)], slotPacked(n, 1)))));
    out.push(mul(per[PER.last], sub(n[col.s(2)], c[col.s(2)])));
    for (let m = 0; m < M; m++) out.push(sub(n[col.bal(m)], add(c[col.bal(m)], balanceStep(c, m))));
    out.push(sub(n[col.cnt], add(c[col.cnt], countStep(c))));
    if (leaves) {
      // v5: per slot, the leaf permutation hades(v, x, 0) on the block's round rows, held on its idle rows, and
      // restarted at the next block's first row from that block's packed slot value (lane 1, the private x, is free)
      for (let x = 0; x < 2; x++) {
        const ly = [0, 1, 2].map((j) => add(c[col.ls(x, j)], per[PER.k0 + j]));
        for (let j = 0; j < 3; j++) out.push(sub(c[col.lq(x, j)], mul(ly[j], ly[j])));
        for (let j = 0; j < 3; j++) out.push(sub(c[col.lw(x, j)], mul(c[col.lq(x, j)], ly[j])));
        const lu = [
          add(mul(per[PER.rf], c[col.lw(x, 0)]), mul(per[PER.rp], ly[0])),
          add(mul(per[PER.rf], c[col.lw(x, 1)]), mul(per[PER.rp], ly[1])),
          mul(roundSel, c[col.lw(x, 2)]),
        ];
        const lm = mds(lu);
        for (let j = 0; j < 3; j++) out.push(sub(mul(roundSel, n[col.ls(x, j)]), lm[j]));
        for (let j = 0; j < 3; j++) out.push(mul(per[PER.idle], sub(n[col.ls(x, j)], c[col.ls(x, j)])));
        out.push(mul(per[PER.last], sub(n[col.ls(x, 0)], slotPacked(n, x))));
        out.push(mul(per[PER.last], n[col.ls(x, 2)]));
      }
    }
    return out;
  }

  // Boundary groups by row: [row 0], [COMMIT_ROW (1)], (v3: [SMALL_COMMIT_ROW (1)], [SMALL_END_ROW (1)]), [last row].
  const BOUNDARY_GROUP_ROWS = twoLength ? [0, COMMIT_ROW, SMALL_COMMIT_ROW, SMALL_END_ROW, ROWS - 1] : [0, COMMIT_ROW, ROWS - 1];
  const BOUNDARY_COUNT = 3 + M + 1 + (twoLength ? 2 : 0) + M + 1 + (leaves ? 4 : 0);

  /** Boundary constraints: per group of BOUNDARY_GROUP_ROWS, values that vanish at that real row of a valid trace. */
  function boundaryConstraints(r: bigint[], pub: AirPublic): bigint[][] {
    const first = [sub(r[col.s(0)], slotPacked(r, 0)), sub(r[col.s(1)], slotPacked(r, 1))];
    for (let m = 0; m < M; m++) first.push(r[col.bal(m)]);
    first.push(r[col.cnt]);
    if (leaves) for (let x = 0; x < 2; x++) first.push(sub(r[col.ls(x, 0)], slotPacked(r, x)), r[col.ls(x, 2)]);
    const last: bigint[] = [];
    for (let m = 0; m < M; m++) last.push(sub(add(r[col.bal(m)], balanceStep(r, m)), pub.nets[m]));
    last.push(sub(add(r[col.cnt], countStep(r)), pub.count));
    if (!twoLength) return [first, [sub(r[col.s(0)], pub.commitment)], last];
    const small = pub.small ?? 0n;
    return [
      first,
      [mul(sub(1n, small), sub(r[col.s(0)], pub.commitment))],
      [mul(small, sub(r[col.s(0)], pub.commitment))],
      // count ≤ 16: the first 16 slots already hold all `count` active slots, so the rest are empty
      [mul(small, sub(add(r[col.cnt], countStep(r)), pub.count))],
      last,
    ];
  }

  /** The real rows of the trace for these obligations (in slot order, at most S) and salt. */
  function buildRows(obligations: SlotObligation[], salt: bigint): bigint[][] {
    if (obligations.length > slots) throw new RangeError(`at most ${slots} obligations per proof`);
    const rows: bigint[][] = Array.from({ length: ROWS }, () => new Array<bigint>(WIDTH).fill(0n));
    const bal = new Array<bigint>(M).fill(0n);
    let cnt = 0n;
    let s = [0n, 0n, salt];
    let ls: bigint[][] = [];
    for (let b = 0; b < BLOCKS; b++) {
      const pair = [obligations[2 * b], obligations[2 * b + 1]];
      for (const o of pair) {
        if (!o) continue;
        if (o.debtor === o.creditor) throw new RangeError("self obligation");
        if (o.amount < 1n || o.amount > MAX_AMOUNT) throw new RangeError("amount out of range");
        if (o.debtor < 0 || o.debtor >= M || o.creditor < 0 || o.creditor >= M) throw new RangeError("member slot out of range");
      }
      const vs = pair.map((o) => (o ? packed(o.amount, o.debtor, o.creditor) : 0n));
      s = [add(s[0], vs[0]), add(s[1], vs[1]), s[2]];
      ls = pair.map((o, x) => [vs[x], o?.leafX ?? 0n, 0n]);
      for (let r = 0; r < BLOCK; r++) {
        const row = rows[b * BLOCK + r];
        for (let x = 0; x < 2; x++) {
          const o = pair[x];
          if (!o) continue;
          row[col.a(x)] = o.amount;
          row[col.d(x, o.debtor)] = 1n;
          row[col.c(x, o.creditor)] = 1n;
          const vx = o.amount - 1n, vy = MAX_AMOUNT - o.amount;
          if (r < AMOUNT_BITS) {
            const sh = BigInt(AMOUNT_BITS - 1 - r);
            row[col.bx(x)] = (vx >> sh) & 1n;
            row[col.by(x)] = (vy >> sh) & 1n;
            row[col.ax(x)] = vx >> sh;
            row[col.ay(x)] = vy >> sh;
          }
        }
        for (let m = 0; m < M; m++) row[col.bal(m)] = bal[m];
        row[col.cnt] = cnt;
        for (let j = 0; j < 3; j++) row[col.s(j)] = s[j];
        const k = r < ROUNDS ? ROUND_CONSTANTS[r] : [0n, 0n, 0n];
        for (let j = 0; j < 3; j++) {
          const yj = add(s[j], k[j]);
          row[col.q(j)] = mul(yj, yj);
          row[col.w(j)] = mul(row[col.q(j)], yj);
        }
        if (leaves) {
          for (let x = 0; x < 2; x++) {
            for (let j = 0; j < 3; j++) {
              row[col.ls(x, j)] = ls[x][j];
              const yj = add(ls[x][j], k[j]);
              row[col.lq(x, j)] = mul(yj, yj);
              row[col.lw(x, j)] = mul(row[col.lq(x, j)], yj);
            }
          }
        }
        for (let m = 0; m < M; m++) bal[m] = add(bal[m], balanceStep(row, m));
        cnt = add(cnt, countStep(row));
        if (r < ROUNDS) {
          s = round(s, r);
          if (leaves) ls = ls.map((l) => round(l, r));
        }
      }
    }
    return rows;
  }

  /** The commitment the trace proves: s0 at COMMIT_ROW, or (v3, count ≤ 16) at SMALL_COMMIT_ROW. */
  function commitmentOf(rows: bigint[][], count = slots): bigint {
    return rows[twoLength && count <= SMALL_SLOTS ? SMALL_COMMIT_ROW : COMMIT_ROW][col.s(0)];
  }

  // ---- periodic columns as polynomials: p(x) = q(x^(ROWS/128)), q interpolating the 128 values on ⟨ω_128⟩ ----
  const PERIODIC_EXP = BigInt(ROWS / BLOCK);

  /** Periodic column values at a point x (any x with x^(ROWS/128) not a 128th root of unity), via Lagrange on ⟨ω_128⟩. */
  function periodicAt(x: bigint): bigint[] {
    const y = pow(x, PERIODIC_EXP);
    const yN = sub(pow(y, BigInt(BLOCK)), 1n);
    const roots: bigint[] = [];
    for (let r = 0, w = 1n; r < BLOCK; r++, w = mul(w, OMEGA_BLOCK)) roots.push(w);
    const invs = batchInv(roots.map((w) => sub(y, w)));
    const scale = mul(yN, inv(BigInt(BLOCK)));
    const out = new Array<bigint>(PERIODIC_COUNT).fill(0n);
    for (let r = 0; r < BLOCK; r++) {
      const l = mul(scale, mul(roots[r], invs[r])); // L_r(y)
      const v = periodicRow(r);
      for (let k = 0; k < PERIODIC_COUNT; k++) if (v[k] !== 0n) out[k] = add(out[k], v[k] === 1n ? l : mul(v[k], l));
    }
    return out;
  }

  /** Evaluations of every periodic column on the coset shift·⟨ω_n⟩. */
  function periodicOnCoset(n: number, shift: bigint): bigint[][] {
    const m = n / Number(PERIODIC_EXP);
    const sh = pow(shift, PERIODIC_EXP);
    return periodicCoefficients().map((cf) => {
      const small = evaluateOnCoset(cf, m, sh);
      return Array.from({ length: n }, (_, i) => small[i % m]);
    });
  }

  // ---- v5 leaves: the rows b·128 + ROUNDS form the coset LEAF_SHIFT·⟨LEAF_GEN⟩ (LEAF_GEN of order BLOCKS) ----
  const OMEGA_R = rootOfUnity(LOG_ROWS);
  const LEAF_SHIFT = pow(OMEGA_R, BigInt(ROUNDS));
  const LEAF_GEN = pow(OMEGA_R, BigInt(BLOCK));
  function leafConstraints(r: bigint[], interp: bigint[]): bigint[] {
    const out: bigint[] = [];
    for (let x = 0; x < 2; x++) {
      out.push(mul(slotActive(r, x), sub(r[col.ls(x, 0)], interp[2 * x])));
      out.push(sub(debtorValue(r, x), interp[2 * x + 1]));
    }
    return out;
  }
  function leafColumns(pub: AirPublic): bigint[][] {
    if (!pub.leaves || !pub.debtors || pub.leaves.length !== slots || pub.debtors.length !== slots) throw new RangeError("v5: a leaf and a debtor per slot");
    const out: bigint[][] = [];
    for (let x = 0; x < 2; x++) {
      out.push(Array.from({ length: BLOCKS }, (_, b) => pub.leaves![2 * b + x]));
      out.push(Array.from({ length: BLOCKS }, (_, b) => pub.debtors![2 * b + x]));
    }
    return out;
  }
  function leavesOf(rows: bigint[][]): { leaves: bigint[]; debtors: bigint[] } {
    const lv: bigint[] = [], db: bigint[] = [];
    for (let i = 0; i < slots; i++) {
      const row = rows[(i >> 1) * BLOCK + ROUNDS], x = i & 1;
      const active = slotActive(row, x) !== 0n;
      lv.push(active ? row[col.ls(x, 0)] : 0n);
      db.push(debtorValue(row, x));
    }
    return { leaves: lv, debtors: db };
  }

  const air: Air = {
    MEMBERS: M, SLOTS: slots, BLOCKS, ROWS, LOG_ROWS, LOG_TRACE, TRACE_LEN: 1 << LOG_TRACE, SLOT_WIDTH: SW, WIDTH,
    COMMIT_ROW, ...(twoLength ? { SMALL_COMMIT_ROW, SMALL_END_ROW } : {}), twoLength, col,
    TRANSITION_COUNT, BOUNDARY_COUNT, BOUNDARY_GROUP_ROWS, PERIODIC_EXP, packed,
    transitionConstraints, boundaryConstraints, buildRows, commitmentOf, periodicAt, periodicOnCoset,
    leaves, LEAF_COUNT: leaves ? 4 : 0, LEAF_SHIFT, LEAF_GEN, leafConstraints, leafColumns, leavesOf,
  };
  cache.set(key, air);
  return air;
}

export const OMEGA_BLOCK = rootOfUnity(7);

export function periodicCoefficients(): bigint[][] {
  const vals = Array.from({ length: BLOCK }, (_, r) => periodicRow(r));
  return Array.from({ length: PERIODIC_COUNT }, (_, k) => interpolateOnCoset(vals.map((v) => v[k])));
}

/** v1 and v2's AIR (NettingVerifier, NettingVerifierV2): 4 member slots, 16 obligation slots, 2048 × 40 trace. */
export const AIR_V2 = airOf(4, 16);
/** v3's member and obligation slots (NettingVerifierV3). */
export const MEMBERS_V3 = 8;
export const SLOTS_V3 = 64;
export const AIR_V3 = airOf(MEMBERS_V3, SLOTS_V3);
/** v5 (NettingVerifierV5): v3's shape plus a leaf permutation per slot (78 columns), the leaves and debtors public. */
export const AIR_V5 = airOf(MEMBERS_V3, SLOTS_V3, true);

// v2's names, kept for the callers that predate the shapes.
export const MEMBERS = AIR_V2.MEMBERS;
export const SLOTS = AIR_V2.SLOTS;
export const BLOCKS = AIR_V2.BLOCKS;
export const ROWS = AIR_V2.ROWS; // 1024 constrained rows
export const LOG_ROWS = AIR_V2.LOG_ROWS;
export const LOG_TRACE = AIR_V2.LOG_TRACE; // 2048: real rows interleaved with random rows
export const TRACE_LEN = AIR_V2.TRACE_LEN;
export const COMMIT_ROW = AIR_V2.COMMIT_ROW;
export const SLOT_WIDTH = AIR_V2.SLOT_WIDTH;
export const col = AIR_V2.col;
export const WIDTH = AIR_V2.WIDTH;
export const TRANSITION_COUNT = AIR_V2.TRANSITION_COUNT;
export const BOUNDARY_GROUP_ROWS = AIR_V2.BOUNDARY_GROUP_ROWS;
export const BOUNDARY_ROWS = [0, 0, 0, 0, 0, 0, 0, COMMIT_ROW, ROWS - 1, ROWS - 1, ROWS - 1, ROWS - 1, ROWS - 1];
export const PERIODIC_EXP = AIR_V2.PERIODIC_EXP;
export const packed = AIR_V2.packed;
export const transitionConstraints = AIR_V2.transitionConstraints;
export const boundaryConstraints = AIR_V2.boundaryConstraints;
export const buildRows = AIR_V2.buildRows;
export const commitmentOf = (rows: bigint[][]): bigint => AIR_V2.commitmentOf(rows);
export const periodicAt = AIR_V2.periodicAt;
export const periodicOnCoset = AIR_V2.periodicOnCoset;

export { P };

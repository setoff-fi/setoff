// The V6 netting AIR (NettingVerifierV6, court v11; docs/V6-DESIGN.md): v5's netting constraints with the debtors hidden and C widened.
//
// One obligation slot per block of 128 constrained rows (S blocks, so ROWS = 128·S), and three Poseidon (Hades)
// instances per block:
//
//   * the commitment sponge, rate 1 and capacity 2: s ← hades(s + (v_b, 0, 0)) from s = (0, 0, salt), over every slot
//     (inactive ones absorb 0); C = (s0, s1) after the last slot, two Stark252 elements (v5: rate 2, capacity 1, C = s0);
//   * per member slot m, a debt-set sponge, rate 1 and capacity 2, from acc_m = (0, σ_m1, σ_m2) (σ the member's salts):
//     for every active slot whose debtor is m, in slot order, acc_m ← hades(acc_m + (v_b, 0, 0)); its root is
//     R_m = (acc_m1, acc_m2) at the end. The 8 roots are public (each member co-signs all of them, docs/V6-DESIGN.md);
//   * the selected-member permutation that does this: a block's permutation runs on Σ_m d_m·acc_m + (v_b, 0, 0) (the
//     debtor's one-hot d selects the state, all zeros for an inactive slot) and, on the block's last row, the debtor's
//     acc_m takes its output: acc_m' = acc_m + d_m·(out − acc_m). The other members' states are held.
//
// Public: C (2 elements), count, nets, the valid member slots and the 2M root elements. Not public: which slot is whose
// (v5 made every slot's debtor public), and how many slots each member owes (no length is absorbed or revealed).
// Constraint degrees stay ≤ 2 in the trace columns (times a periodic column), as in v1–v5, so the composition keeps
// degree < 2T.
import { add, mul, sub } from "./field.ts";
import { ROUNDS, ROUND_CONSTANTS, mds, round } from "./poseidon.ts";
import { AMOUNT_BITS, BLOCK, INV_BLOCK, MAX_AMOUNT, PER, airOf, type Air, type AirPublic, type SlotObligation } from "./air.ts";

export interface ColsV6 {
  a: number;
  d: (m: number) => number;
  c: (m: number) => number;
  bx: number;
  by: number;
  ax: number;
  ay: number;
  bal: (m: number) => number;
  cnt: number;
  s: (j: number) => number;
  q: (j: number) => number;
  w: (j: number) => number;
  ms: (j: number) => number;
  mq: (j: number) => number;
  mw: (j: number) => number;
  acc: (m: number, j: number) => number;
}

export interface AirV6 extends Air {
  v6: true;
  c6: ColsV6;
  /** C (2 elements) and the 2M root elements [R_0,1, R_0,2, R_1,1, …] the trace proves. */
  publicOf: (rows: bigint[][]) => { commitment: bigint; commitment1: bigint; roots: bigint[] };
}

const cache6 = new Map<string, AirV6>();

/** V6's AIR for M member slots (a multiple of 4) and S obligation slots (a power of two, at least 16). */
export function airV6Of(members: number, slots: number): AirV6 {
  const key = `${members}/${slots}`;
  const hit = cache6.get(key);
  if (hit) return hit;
  if (slots < 16 || slots & (slots - 1)) throw new RangeError("slots: a power of two, at least 16");
  if (members < 4 || members % 4 !== 0) throw new RangeError("members: a multiple of 4");
  const M = members, S = slots;
  // the v3 AIR with 2S slots has ROWS = 128·S: its periodic columns (period 128) and packing are exactly V6's
  const base = airOf(M, 2 * S);
  const ROWS = BLOCK * S, LOG_ROWS = Math.log2(ROWS), LOG_TRACE = LOG_ROWS + 1;
  const SW = 1 + 2 * M + 4;
  const B = SW; // after the slot columns
  const col: ColsV6 = {
    a: 0,
    d: (m) => 1 + m,
    c: (m) => 1 + M + m,
    bx: 1 + 2 * M,
    by: 2 + 2 * M,
    ax: 3 + 2 * M,
    ay: 4 + 2 * M,
    bal: (m) => B + m,
    cnt: B + M,
    s: (j) => B + M + 1 + j,
    q: (j) => B + M + 4 + j,
    w: (j) => B + M + 7 + j,
    ms: (j) => B + M + 10 + j,
    mq: (j) => B + M + 13 + j,
    mw: (j) => B + M + 16 + j,
    acc: (m, j) => B + M + 19 + 3 * m + j,
  };
  const WIDTH = B + M + 19 + 3 * M;
  const packed = base.packed;
  const K = BigInt(Math.ceil(M / 4)), TOP = 1n << 54n;
  const dCoef = Array.from({ length: M }, (_, m) => 4n * BigInt(m % 4) + TOP * K * BigInt(m >> 2));
  const cCoef = Array.from({ length: M }, (_, m) => BigInt(m % 4) + TOP * BigInt(m >> 2));
  const slotPacked = (r: bigint[]): bigint => {
    let v = mul(16n, r[col.a]);
    for (let m = 0; m < M; m++) v = add(v, add(mul(dCoef[m], r[col.d(m)]), mul(cCoef[m], r[col.c(m)])));
    return v;
  };
  const active = (r: bigint[]): bigint => {
    let e = 0n;
    for (let m = 0; m < M; m++) e = add(e, r[col.d(m)]);
    return e;
  };
  const balanceStep = (r: bigint[], m: number): bigint => mul(INV_BLOCK, mul(r[col.a], sub(r[col.c(m)], r[col.d(m)])));
  const countStep = (r: bigint[]): bigint => mul(INV_BLOCK, active(r));
  /** Σ_m d_m·acc_m,j (+ v for lane 0): the selected member's state plus the absorbed slot value. */
  const selected = (r: bigint[], j: number): bigint => {
    let e = j === 0 ? slotPacked(r) : 0n;
    for (let m = 0; m < M; m++) e = add(e, mul(r[col.d(m)], r[col.acc(m, j)]));
    return e;
  };
  /** acc_m,j after the block's update: acc + d_m·(out − acc). */
  const accAfter = (r: bigint[], m: number, j: number): bigint => add(r[col.acc(m, j)], mul(r[col.d(m)], sub(r[col.ms(j)], r[col.acc(m, j)])));

  const TRANSITION_COUNT = 4 * M + 13 + 15 + M + 1 + 15 + 3 * M;
  const BOUNDARY_COUNT = 2 * M + 6 + 3 * M + 3;

  /** A Hades instance's constraints (squares, cubes, rounds, idle rows) on lanes at (s, q, w). */
  function perm(out: bigint[], c: bigint[], n: bigint[], per: bigint[], s: (j: number) => number, q: (j: number) => number, w: (j: number) => number) {
    const y = [0, 1, 2].map((j) => add(c[s(j)], per[PER.k0 + j]));
    for (let j = 0; j < 3; j++) out.push(sub(c[q(j)], mul(y[j], y[j])));
    for (let j = 0; j < 3; j++) out.push(sub(c[w(j)], mul(c[q(j)], y[j])));
    const roundSel = add(per[PER.rf], per[PER.rp]);
    const u = [
      add(mul(per[PER.rf], c[w(0)]), mul(per[PER.rp], y[0])),
      add(mul(per[PER.rf], c[w(1)]), mul(per[PER.rp], y[1])),
      mul(roundSel, c[w(2)]),
    ];
    const mixed = mds(u);
    for (let j = 0; j < 3; j++) out.push(sub(mul(roundSel, n[s(j)]), mixed[j]));
    for (let j = 0; j < 3; j++) out.push(mul(per[PER.idle], sub(n[s(j)], c[s(j)])));
  }

  function transitionConstraints(c: bigint[], n: bigint[], per: bigint[], pub: AirPublic): bigint[] {
    const out: bigint[] = [];
    const bool = (v: bigint) => mul(v, sub(v, 1n));
    const inner = sub(1n, per[PER.last]);
    let sd = 0n, sc = 0n, dc = 0n, invalid = 0n;
    for (let m = 0; m < M; m++) {
      const d = c[col.d(m)], cr = c[col.c(m)];
      out.push(bool(d), bool(cr));
      sd = add(sd, d);
      sc = add(sc, cr);
      dc = add(dc, mul(d, cr));
      invalid = add(invalid, mul(sub(1n, pub.valid[m]), add(d, cr)));
    }
    out.push(bool(sd), sub(sc, sd), dc, invalid);
    const a = c[col.a];
    out.push(bool(c[col.bx]), bool(c[col.by]));
    out.push(mul(per[PER.start], sub(c[col.ax], c[col.bx])), mul(per[PER.start], sub(c[col.ay], c[col.by])));
    out.push(
      mul(per[PER.acc], sub(n[col.ax], add(mul(2n, c[col.ax]), n[col.bx]))),
      mul(per[PER.acc], sub(n[col.ay], add(mul(2n, c[col.ay]), n[col.by]))),
    );
    out.push(mul(per[PER.chk], sub(c[col.ax], sub(a, sd))), mul(per[PER.chk], sub(c[col.ay], sub(mul(sd, MAX_AMOUNT), a))));
    out.push(mul(inner, sub(n[col.a], a)));
    for (let m = 0; m < M; m++) out.push(mul(inner, sub(n[col.d(m)], c[col.d(m)])));
    for (let m = 0; m < M; m++) out.push(mul(inner, sub(n[col.c(m)], c[col.c(m)])));
    // the commitment sponge (rate 1): absorbs the next block's slot value into lane 0 on the block's last row
    perm(out, c, n, per, col.s, col.q, col.w);
    out.push(mul(per[PER.last], sub(n[col.s(0)], add(c[col.s(0)], slotPacked(n)))));
    out.push(mul(per[PER.last], sub(n[col.s(1)], c[col.s(1)])));
    out.push(mul(per[PER.last], sub(n[col.s(2)], c[col.s(2)])));
    for (let m = 0; m < M; m++) out.push(sub(n[col.bal(m)], add(c[col.bal(m)], balanceStep(c, m))));
    out.push(sub(n[col.cnt], add(c[col.cnt], countStep(c))));
    // the selected-member permutation, restarted on the next block's debtor's (updated) state plus its slot value
    perm(out, c, n, per, col.ms, col.mq, col.mw);
    for (let j = 0; j < 3; j++) out.push(mul(per[PER.last], sub(n[col.ms(j)], selected(n, j))));
    // the debt-set states: held inside a block; on its last row the debtor's takes the permutation's output
    for (let m = 0; m < M; m++) {
      for (let j = 0; j < 3; j++) {
        out.push(sub(sub(n[col.acc(m, j)], c[col.acc(m, j)]), mul(per[PER.last], mul(c[col.d(m)], sub(c[col.ms(j)], c[col.acc(m, j)])))));
      }
    }
    return out;
  }

  const BOUNDARY_GROUP_ROWS = [0, ROWS - 1];

  function boundaryConstraints(r: bigint[], pub: AirPublic): bigint[][] {
    const first: bigint[] = [sub(r[col.s(0)], slotPacked(r)), r[col.s(1)]];
    for (let j = 0; j < 3; j++) first.push(sub(r[col.ms(j)], selected(r, j)));
    for (let m = 0; m < M; m++) first.push(r[col.acc(m, 0)]);
    for (let m = 0; m < M; m++) first.push(r[col.bal(m)]);
    first.push(r[col.cnt]);
    const last: bigint[] = [];
    for (let m = 0; m < M; m++) last.push(sub(add(r[col.bal(m)], balanceStep(r, m)), pub.nets[m]));
    last.push(sub(add(r[col.cnt], countStep(r)), pub.count));
    last.push(sub(r[col.s(0)], pub.commitment), sub(r[col.s(1)], pub.commitment1 ?? 0n));
    const roots = pub.roots ?? [];
    for (let m = 0; m < M; m++) for (let j = 1; j < 3; j++) last.push(sub(accAfter(r, m, j), roots[2 * m + j - 1] ?? 0n));
    return [first, last];
  }

  /** The real rows: `obligations` in slot order (at most S), the commitment salt and each member slot's two salts. */
  function buildRows(obligations: SlotObligation[], salt: bigint, memberSalts?: bigint[][]): bigint[][] {
    if (obligations.length > S) throw new RangeError(`at most ${S} obligations per proof`);
    if (!memberSalts || memberSalts.length !== M) throw new RangeError("v6: two salts per member slot");
    const rows: bigint[][] = Array.from({ length: ROWS }, () => new Array<bigint>(WIDTH).fill(0n));
    const bal = new Array<bigint>(M).fill(0n);
    let cnt = 0n;
    let s: bigint[] = [0n, 0n, salt];
    const acc: bigint[][] = memberSalts.map(([x, y]) => [0n, x, y]);
    for (let b = 0; b < S; b++) {
      const o = obligations[b];
      if (o) {
        if (o.debtor === o.creditor) throw new RangeError("self obligation");
        if (o.amount < 1n || o.amount > MAX_AMOUNT) throw new RangeError("amount out of range");
        if (o.debtor < 0 || o.debtor >= M || o.creditor < 0 || o.creditor >= M) throw new RangeError("member slot out of range");
      }
      const v = o ? packed(o.amount, o.debtor, o.creditor) : 0n;
      s = [add(s[0], v), s[1], s[2]];
      let mp: bigint[] = o ? [add(acc[o.debtor][0], v), acc[o.debtor][1], acc[o.debtor][2]] : [0n, 0n, 0n];
      for (let r = 0; r < BLOCK; r++) {
        const row = rows[b * BLOCK + r];
        if (o) {
          row[col.a] = o.amount;
          row[col.d(o.debtor)] = 1n;
          row[col.c(o.creditor)] = 1n;
          const vx = o.amount - 1n, vy = MAX_AMOUNT - o.amount;
          if (r < AMOUNT_BITS) {
            const sh = BigInt(AMOUNT_BITS - 1 - r);
            row[col.bx] = (vx >> sh) & 1n;
            row[col.by] = (vy >> sh) & 1n;
            row[col.ax] = vx >> sh;
            row[col.ay] = vy >> sh;
          }
        }
        for (let m = 0; m < M; m++) row[col.bal(m)] = bal[m];
        row[col.cnt] = cnt;
        const k = r < ROUNDS ? ROUND_CONSTANTS[r] : [0n, 0n, 0n];
        for (let j = 0; j < 3; j++) {
          row[col.s(j)] = s[j];
          const yj = add(s[j], k[j]);
          row[col.q(j)] = mul(yj, yj);
          row[col.w(j)] = mul(row[col.q(j)], yj);
          row[col.ms(j)] = mp[j];
          const zj = add(mp[j], k[j]);
          row[col.mq(j)] = mul(zj, zj);
          row[col.mw(j)] = mul(row[col.mq(j)], zj);
        }
        for (let m = 0; m < M; m++) for (let j = 0; j < 3; j++) row[col.acc(m, j)] = acc[m][j];
        for (let m = 0; m < M; m++) bal[m] = add(bal[m], balanceStep(row, m));
        cnt = add(cnt, countStep(row));
        if (r < ROUNDS) {
          s = round(s, r);
          mp = round(mp, r);
        }
      }
      if (o) acc[o.debtor] = mp;
    }
    return rows;
  }

  function publicOf(rows: bigint[][]) {
    const r = rows[ROWS - 1];
    const roots: bigint[] = [];
    for (let m = 0; m < M; m++) for (let j = 1; j < 3; j++) roots.push(accAfter(r, m, j));
    return { commitment: r[col.s(0)], commitment1: r[col.s(1)], roots };
  }

  const none = () => {
    throw new Error("v6 has no public leaves");
  };
  const air: AirV6 = {
    MEMBERS: M, SLOTS: S, BLOCKS: S, ROWS, LOG_ROWS, LOG_TRACE, TRACE_LEN: 1 << LOG_TRACE, SLOT_WIDTH: SW, WIDTH,
    COMMIT_ROW: ROWS - 1, twoLength: false, col: base.col, c6: col,
    TRANSITION_COUNT, BOUNDARY_COUNT, BOUNDARY_GROUP_ROWS, PERIODIC_EXP: base.PERIODIC_EXP, packed,
    transitionConstraints, boundaryConstraints, buildRows,
    commitmentOf: (rows) => rows[ROWS - 1][col.s(0)],
    periodicAt: base.periodicAt, periodicOnCoset: base.periodicOnCoset,
    leaves: false, LEAF_COUNT: 0, LEAF_SHIFT: 0n, LEAF_GEN: 0n, leafConstraints: none, leafColumns: none, leavesOf: none,
    v6: true, publicOf,
  };
  cache6.set(key, air);
  return air;
}

export const isAirV6 = (a: Air): a is AirV6 => (a as AirV6).v6 === true;

/** V6 (NettingVerifierV6, court v11): 8 member slots, 64 obligation slots, one per block: 8192 × 72 trace. */
export const AIR_V6 = airV6Of(8, 64);

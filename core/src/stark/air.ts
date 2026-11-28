// The netting AIR (docs/PROTOCOL.md §3.13). One trace, 1024 constrained rows in 8 blocks of 128; block b carries two
// obligation slots (2b and 2b + 1) and one Poseidon permutation absorbing their packed values. The constraints say:
//
//   * every active slot holds (debtor d, creditor c, amount a) with d ≠ c, both among the listed members, and
//     1 ≤ a ≤ 10^15 (two 50-bit decompositions: a − 1 and 10^15 − a); an inactive slot holds a = 0 and no party;
//   * the per-member running balances start at 0 and end at the public nets (Σ received − Σ paid);
//   * the active slots number exactly `count`;
//   * the salted Poseidon sponge (poseidon.ts) of the 16 packed slot values v = 16·a + 4·d + c is the public
//     commitment C (the salt sits in the capacity lane and is never revealed).
//
// Real (constrained) rows sit at the even positions of a 2048-row trace; the odd positions are uniformly random so
// that the openings reveal nothing about the obligations (zero knowledge, see prover.ts).
import { P, add, batchInv, evaluateOnCoset, fe, interpolateOnCoset, inv, mul, pow, rootOfUnity, sub } from "./field.ts";
import { ROUNDS, ROUND_CONSTANTS, isFullRound, mds, round } from "./poseidon.ts";

export const MEMBERS = 4;
export const SLOTS = 16;
export const BLOCK = 128;
export const BLOCKS = SLOTS / 2;
export const ROWS = BLOCK * BLOCKS; // 1024 constrained rows
export const LOG_ROWS = 10;
export const LOG_TRACE = LOG_ROWS + 1; // 2048: real rows interleaved with random rows
export const TRACE_LEN = 1 << LOG_TRACE;
export const AMOUNT_BITS = 50;
export const MAX_AMOUNT = 10n ** 15n; // MAX_OBLIGATION_UQOR (< 2^50)
/** Row (within block 7) where the last permutation ends: the commitment is s0 there. */
export const COMMIT_ROW = (BLOCKS - 1) * BLOCK + ROUNDS;

// ---- columns ----
export const SLOT_WIDTH = 13;
export const col = {
  a: (x: number) => x * SLOT_WIDTH,
  d: (x: number, m: number) => x * SLOT_WIDTH + 1 + m,
  c: (x: number, m: number) => x * SLOT_WIDTH + 5 + m,
  bx: (x: number) => x * SLOT_WIDTH + 9,
  by: (x: number) => x * SLOT_WIDTH + 10,
  ax: (x: number) => x * SLOT_WIDTH + 11,
  ay: (x: number) => x * SLOT_WIDTH + 12,
  bal: (m: number) => 26 + m,
  cnt: 30,
  s: (j: number) => 31 + j,
  q: (j: number) => 34 + j,
  w: (j: number) => 37 + j,
};
export const WIDTH = 40;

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
}

export const packed = (a: bigint, d: number, c: number): bigint => fe(16n * a + 4n * BigInt(d) + BigInt(c));

function slotPacked(r: bigint[], x: number): bigint {
  let v = mul(16n, r[col.a(x)]);
  for (let m = 0; m < MEMBERS; m++) v = add(v, add(mul(BigInt(4 * m), r[col.d(x, m)]), mul(BigInt(m), r[col.c(x, m)])));
  return v;
}
function slotActive(r: bigint[], x: number): bigint {
  let e = 0n;
  for (let m = 0; m < MEMBERS; m++) e = add(e, r[col.d(x, m)]);
  return e;
}
/** inv128 · Σ_slots a·(C_m − D_m): one row's share of a block's balance change for member m. */
function balanceStep(r: bigint[], m: number): bigint {
  let s = 0n;
  for (let x = 0; x < 2; x++) s = add(s, mul(r[col.a(x)], sub(r[col.c(x, m)], r[col.d(x, m)])));
  return mul(INV_BLOCK, s);
}
function countStep(r: bigint[]): bigint {
  return mul(INV_BLOCK, add(slotActive(r, 0), slotActive(r, 1)));
}

export const TRANSITION_COUNT = 2 * 29 + 20;

/** Transition constraints on (row, next row); all vanish on rows 0..1022 of a valid trace. */
export function transitionConstraints(c: bigint[], n: bigint[], per: bigint[], pub: AirPublic): bigint[] {
  const out: bigint[] = [];
  const bool = (v: bigint) => mul(v, sub(v, 1n));
  const inner = sub(1n, per[PER.last]);
  for (let x = 0; x < 2; x++) {
    let sd = 0n, sc = 0n, dc = 0n, invalid = 0n;
    for (let m = 0; m < MEMBERS; m++) {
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
    for (let m = 0; m < MEMBERS; m++) out.push(mul(inner, sub(n[col.d(x, m)], c[col.d(x, m)])));
    for (let m = 0; m < MEMBERS; m++) out.push(mul(inner, sub(n[col.c(x, m)], c[col.c(x, m)])));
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
  for (let m = 0; m < MEMBERS; m++) out.push(sub(n[col.bal(m)], add(c[col.bal(m)], balanceStep(c, m))));
  out.push(sub(n[col.cnt], add(c[col.cnt], countStep(c))));
  return out;
}

/** Boundary constraints: [row, value] pairs; each value vanishes on a valid trace at that real row. */
export const BOUNDARY_ROWS = [0, 0, 0, 0, 0, 0, 0, COMMIT_ROW, ROWS - 1, ROWS - 1, ROWS - 1, ROWS - 1, ROWS - 1];
export function boundaryConstraints(r: bigint[], pub: AirPublic): bigint[][] {
  // Grouped by row: [row 0 (7)], [COMMIT_ROW (1)], [last row (5)].
  const first = [sub(r[col.s(0)], slotPacked(r, 0)), sub(r[col.s(1)], slotPacked(r, 1))];
  for (let m = 0; m < MEMBERS; m++) first.push(r[col.bal(m)]);
  first.push(r[col.cnt]);
  const commit = [sub(r[col.s(0)], pub.commitment)];
  const last: bigint[] = [];
  for (let m = 0; m < MEMBERS; m++) last.push(sub(add(r[col.bal(m)], balanceStep(r, m)), pub.nets[m]));
  last.push(sub(add(r[col.cnt], countStep(r)), pub.count));
  return [first, commit, last];
}
export const BOUNDARY_GROUP_ROWS = [0, COMMIT_ROW, ROWS - 1];

// ---- the witness ----

export interface SlotObligation {
  debtor: number; // member slot 0..3
  creditor: number;
  amount: bigint;
}

/** The 1024 real rows of the trace for these obligations (in slot order, at most 16) and salt. */
export function buildRows(obligations: SlotObligation[], salt: bigint): bigint[][] {
  if (obligations.length > SLOTS) throw new RangeError(`at most ${SLOTS} obligations per proof`);
  const rows: bigint[][] = Array.from({ length: ROWS }, () => new Array<bigint>(WIDTH).fill(0n));
  const bal = new Array<bigint>(MEMBERS).fill(0n);
  let cnt = 0n;
  let s = [0n, 0n, salt];
  for (let b = 0; b < BLOCKS; b++) {
    const slots = [obligations[2 * b], obligations[2 * b + 1]];
    const vs = slots.map((o) => (o ? packed(o.amount, o.debtor, o.creditor) : 0n));
    s = [add(s[0], vs[0]), add(s[1], vs[1]), s[2]];
    for (let r = 0; r < BLOCK; r++) {
      const row = rows[b * BLOCK + r];
      for (let x = 0; x < 2; x++) {
        const o = slots[x];
        if (!o) continue;
        if (o.debtor === o.creditor) throw new RangeError("self obligation");
        if (o.amount < 1n || o.amount > MAX_AMOUNT) throw new RangeError("amount out of range");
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
      for (let m = 0; m < MEMBERS; m++) row[col.bal(m)] = bal[m];
      row[col.cnt] = cnt;
      for (let j = 0; j < 3; j++) row[col.s(j)] = s[j];
      const k = r < ROUNDS ? ROUND_CONSTANTS[r] : [0n, 0n, 0n];
      for (let j = 0; j < 3; j++) {
        const yj = add(s[j], k[j]);
        row[col.q(j)] = mul(yj, yj);
        row[col.w(j)] = mul(row[col.q(j)], yj);
      }
      for (let m = 0; m < MEMBERS; m++) bal[m] = add(bal[m], balanceStep(row, m));
      cnt = add(cnt, countStep(row));
      if (r < ROUNDS) s = round(s, r);
    }
  }
  return rows;
}

/** The commitment the trace proves (s0 at COMMIT_ROW). */
export function commitmentOf(rows: bigint[][]): bigint {
  return rows[COMMIT_ROW][col.s(0)];
}

// ---- periodic columns as polynomials: p(x) = q(x^(ROWS/128)), q interpolating the 128 values on ⟨ω_128⟩ ----

export const PERIODIC_EXP = BigInt(ROWS / BLOCK);
export const OMEGA_BLOCK = rootOfUnity(7);

export function periodicCoefficients(): bigint[][] {
  const vals = Array.from({ length: BLOCK }, (_, r) => periodicRow(r));
  return Array.from({ length: PERIODIC_COUNT }, (_, k) => interpolateOnCoset(vals.map((v) => v[k])));
}

/** Periodic column values at a point x (any x with x^8 not a 128th root of unity), via Lagrange on ⟨ω_128⟩. */
export function periodicAt(x: bigint): bigint[] {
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
export function periodicOnCoset(n: number, shift: bigint): bigint[][] {
  const m = n / Number(PERIODIC_EXP);
  const sh = pow(shift, PERIODIC_EXP);
  return periodicCoefficients().map((cf) => {
    const small = evaluateOnCoset(cf, m, sh);
    return Array.from({ length: n }, (_, i) => small[i % m]);
  });
}

export { P };

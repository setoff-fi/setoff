// The v3 netting AIR (docs/PROTOCOL.md §3.13, NettingVerifierV3): 8 member slots, 64 obligation slots, the two-length
// commitment (count ≤ 16: v2's 16-slot C, the RISC Zero guest's; otherwise C over all 64 slots). The honest traces
// satisfy every constraint, a wrong net / count / member / commitment length breaks them, and the committed vectors
// (core/scripts/stark-vectors.ts --v3, stark-malicious-vector.ts --v3) verify under v3 only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { P } from "../src/stark/field.ts";
import { AIR_V2, AIR_V3, periodicRow, type Air, type AirPublic, type SlotObligation } from "../src/stark/air.ts";
import { PARAMS_V2, PARAMS_V3, paramDigest, securityOf, seedBytes, verify, type StarkParams } from "../src/stark/stark.ts";
import { proofFromWords, proofWordCount, proofWords } from "../src/stark/netting-proof.ts";
import { starkConstants } from "../scripts/stark-constants.ts";

const salt = 0xdeadbeefn;
const fe = (v: bigint) => ((v % P) + P) % P;

function violations(a: Air, rows: bigint[][], pub: AirPublic): number {
  let bad = 0;
  for (let i = 0; i + 1 < a.ROWS; i++) bad += a.transitionConstraints(rows[i], rows[i + 1], periodicRow(i % 128), pub).filter((v) => v !== 0n).length;
  a.BOUNDARY_GROUP_ROWS.forEach((r, g) => (bad += a.boundaryConstraints(rows[r], pub)[g].filter((v) => v !== 0n).length));
  return bad;
}
/** n obligations over the 8 member slots, every slot a debtor and a creditor once n ≥ 8. */
const obligationsOf = (n: number): SlotObligation[] =>
  Array.from({ length: n }, (_, i) => ({ debtor: i % 8, creditor: (i + 1 + ((i >> 3) % 7)) % 8, amount: BigInt(1 + 1000 * i) }));
function pubOf(obls: (SlotObligation | undefined)[], over: Partial<AirPublic> = {}): AirPublic {
  const n = new Array<bigint>(8).fill(0n);
  let count = 0;
  for (const o of obls) {
    if (!o) continue;
    count++;
    n[o.debtor] -= o.amount;
    n[o.creditor] += o.amount;
  }
  const rows = AIR_V3.buildRows(obls as SlotObligation[], salt);
  return {
    commitment: AIR_V3.commitmentOf(rows, count), count: BigInt(count), nets: n.map(fe), valid: new Array(8).fill(1n),
    small: count <= 16 ? 1n : 0n, ...over,
  };
}

test("v3 AIR: the shape (60 columns, 114 transition and 23 boundary constraints, 4096 rows)", () => {
  assert.equal(AIR_V3.WIDTH, 60);
  assert.equal(AIR_V3.TRANSITION_COUNT, 114);
  assert.equal(AIR_V3.BOUNDARY_COUNT, 23);
  assert.equal(AIR_V3.ROWS, 4096);
  assert.deepEqual(AIR_V3.BOUNDARY_GROUP_ROWS, [0, 31 * 128 + 91, 7 * 128 + 91, 1023, 4095]);
  // v2's AIR is unchanged by the generalisation
  assert.equal(AIR_V2.WIDTH, 40);
  assert.equal(AIR_V2.TRANSITION_COUNT, 78);
  assert.equal(AIR_V2.BOUNDARY_COUNT, 13);
});

test("v3 AIR: honest traces of 64, 17, 16 and 1 obligations over 8 members satisfy every constraint", () => {
  for (const n of [64, 17, 16, 1]) {
    const obls = obligationsOf(n);
    assert.equal(violations(AIR_V3, AIR_V3.buildRows(obls, salt), pubOf(obls)), 0, `${n} obligations`);
  }
  assert.throws(() => AIR_V3.buildRows(obligationsOf(65), salt), /at most 64/);
  assert.throws(() => AIR_V3.buildRows([{ debtor: 8, creditor: 0, amount: 1n }], salt), /member slot/);
});

test("v3 AIR: a wrong net, a wrong count, an unlisted member or the wrong commitment length breaks it", () => {
  const obls = obligationsOf(20);
  const rows = AIR_V3.buildRows(obls, salt);
  const good = pubOf(obls);
  assert.equal(violations(AIR_V3, rows, good), 0);
  assert.ok(violations(AIR_V3, rows, { ...good, nets: [fe(good.nets[0] + 1n), fe(good.nets[1] - 1n), ...good.nets.slice(2)] }) > 0, "nets");
  assert.ok(violations(AIR_V3, rows, { ...good, count: 19n }) > 0, "count");
  assert.ok(violations(AIR_V3, rows, { ...good, valid: [...good.valid.slice(0, 7), 0n] }) > 0, "slot 7 unlisted");
  // the 16-slot C of a 20-obligation trace, claimed as a small epoch: refused (the last 4 slots are not empty)
  const c16 = rows[AIR_V3.SMALL_COMMIT_ROW!][AIR_V3.col.s(0)];
  assert.ok(violations(AIR_V3, rows, { ...good, commitment: c16, small: 1n }) > 0, "16-slot C for 20 obligations");
});

test("v3 AIR: with count ≤ 16 the commitment is v2's C, and no obligation may hide after the 16th slot", () => {
  const four = [
    { debtor: 0, creditor: 1, amount: 4_250_000n }, { debtor: 1, creditor: 2, amount: 1_900_000n },
    { debtor: 2, creditor: 0, amount: 3_100_000n }, { debtor: 0, creditor: 2, amount: 10n ** 15n }, { debtor: 1, creditor: 0, amount: 1n },
  ];
  assert.equal(AIR_V3.commitmentOf(AIR_V3.buildRows(four, salt), four.length), AIR_V2.commitmentOf(AIR_V2.buildRows(four, salt)), "v3 C = v2 C");
  for (let d = 0; d < 4; d++) for (let c = 0; c < 4; c++) assert.equal(AIR_V3.packed(7n, d, c), AIR_V2.packed(7n, d, c));
  const seen = new Set<bigint>();
  for (let d = 0; d < 8; d++) for (let c = 0; c < 8; c++) seen.add(AIR_V3.packed(7n, d, c));
  assert.equal(seen.size, 64, "packing is injective over the 8 slots");
  // 16 obligations, the last one moved to slot 40: the overall count is 16, but only 15 sit in the first 16 slots
  const sixteen = obligationsOf(16);
  const moved: (SlotObligation | undefined)[] = [...sixteen.slice(0, 15), ...new Array(25).fill(undefined), sixteen[15]];
  const rows = AIR_V3.buildRows(moved as SlotObligation[], salt);
  const pub = pubOf(moved, { commitment: rows[AIR_V3.SMALL_COMMIT_ROW!][AIR_V3.col.s(0)], small: 1n });
  assert.equal(pub.count, 16n);
  assert.ok(violations(AIR_V3, rows, pub) > 0, "an obligation hidden after the 16-slot commitment");
});

const vector = (file: string, params: StarkParams) => {
  const v = JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${file}`, import.meta.url), "utf8"));
  const hexBytes = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
  const pub = { statementHash: hexBytes(v.statementHash), commitment: BigInt(v.commitment), count: v.count, nets: v.nets.map(BigInt), members: v.members.map(hexBytes) };
  return { v, pub, words: v.proof.map(BigInt) as bigint[], proof: proofFromWords(v.proof.map(BigInt), params) };
};

test("v3 vectors: full capacity and a v2-sized epoch verify under v3 only; tampered words and counts fail", () => {
  const full = vector("stark-v3.json", PARAMS_V3);
  const small = vector("stark-v3-small.json", PARAMS_V3);
  assert.equal(full.pub.count, 64);
  assert.ok(full.pub.members.every((m: Uint8Array) => m.some((b) => b !== 0)), "all 8 member slots listed");
  assert.deepEqual(verify(full.pub, full.proof, PARAMS_V3), { ok: true });
  assert.deepEqual(verify(small.pub, small.proof, PARAMS_V3), { ok: true });
  assert.equal(small.pub.commitment, vector("stark-v2.json", PARAMS_V2).pub.commitment, "the small v3 epoch keeps v2's C");
  assert.equal(proofWordCount(PARAMS_V3), 17_925);
  assert.deepEqual(proofWords(full.proof), full.words);
  for (const i of [0, 1, 10, 30, 131, 150, 164, 200, 300, full.words.length - 1]) {
    const w = full.words.slice();
    w[i] ^= 1n;
    assert.equal(verify(full.pub, proofFromWords(w, PARAMS_V3), PARAMS_V3).ok, false, `word ${i}`);
  }
  assert.equal(verify({ ...full.pub, count: 65 }, full.proof, PARAMS_V3).ok, false, "count 65");
  assert.equal(verify({ ...small.pub, count: 17 }, small.proof, PARAMS_V3).ok, false, "count 17");
  const rel = vector("stark-relabel-v3.json", PARAMS_V3);
  assert.equal(rel.pub.commitment, full.pub.commitment);
  assert.deepEqual(verify(rel.pub, rel.proof, PARAMS_V3), { ok: true }); // audit H-1: only the cosign3 over the order catches it
  const mal = vector("stark-malicious-v3.json", PARAMS_V3);
  assert.equal(mal.pub.count, 20);
  assert.match((verify(mal.pub, mal.proof, PARAMS_V3) as { reason: string }).reason, /out-of-domain/);
});

test("v3 parameters: v2's security figures, the v3 seed tag and digest, and every constant of NettingStarkV3.sol", () => {
  assert.deepEqual(securityOf(PARAMS_V3), securityOf(PARAMS_V2));
  assert.ok(2 * PARAMS_V3.queries + 2 <= AIR_V3.ROWS, "zero knowledge: 162 evaluations per column ≤ 4096 random rows");
  const pub = { statementHash: new Uint8Array(32), commitment: 1n, count: 1, nets: new Array(8).fill(0n), members: Array.from({ length: 8 }, () => new Uint8Array(20)) };
  const seed3 = seedBytes(pub, PARAMS_V3);
  assert.deepEqual(seed3.subarray(0, 23), new TextEncoder().encode("SETOFF/v3/stark-netting"));
  assert.deepEqual(seed3.subarray(23, 55), paramDigest(PARAMS_V3));
  assert.notDeepEqual(paramDigest(PARAMS_V3), paramDigest(PARAMS_V2));
  assert.equal(seed3.length, 23 + 32 * 4 + 32 * 16);
  const sol = readFileSync(new URL("../../contracts/src/NettingStarkV3.sol", import.meta.url), "utf8");
  const constant = (name: string) => BigInt(sol.match(new RegExp(`constant ${name} = (0x[0-9a-f]+|\\d+)`))![1]);
  for (const [k, v] of Object.entries(starkConstants(true))) assert.equal(constant(k), v, k);
  const fixed = { QUERIES: 80n, GRINDING_BITS: 26n, WIDTH: 60n, LOG_LDE: 17n, FRI_LAYERS: 9n, ROWS: 4096n, MEMBERS: 8n, SLOTS: 64n, Q_STRIDE: 222n, LOG_TRACE: 13n };
  for (const [k, v] of Object.entries(fixed)) assert.equal(constant(k), v, k);
});

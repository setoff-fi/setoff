// The netting STARK (docs/PROTOCOL.md §3.13): the AIR accepts exactly the honest witness, the prover's proof verifies,
// and tampered proofs or public inputs fail. One proof is generated for the whole file (it takes a few seconds).
import { test } from "node:test";
import assert from "node:assert/strict";
import { add, mul, P } from "../src/stark/field.ts";
import {
  BOUNDARY_GROUP_ROWS, COMMIT_ROW, ROWS, SLOTS, boundaryConstraints, buildRows, col, commitmentOf, packed, periodicRow,
  transitionConstraints, type AirPublic,
} from "../src/stark/air.ts";
import { saltedSponge } from "../src/stark/poseidon.ts";
import { PARAMS_V1, PARAMS_V2, PARAMS_V3, paramDigest, prove, securityOf, seedBytes, verify, type Proof, type StarkParams } from "../src/stark/stark.ts";
import { rootOfUnity, inv, pow } from "../src/stark/field.ts";
import { keccak_256 } from "@noble/hashes/sha3";
import { proofFromWords, proofWords } from "../src/stark/netting-proof.ts";

const obligations = [
  { debtor: 0, creditor: 1, amount: 4_250_000n },
  { debtor: 1, creditor: 2, amount: 1_900_000n },
  { debtor: 2, creditor: 0, amount: 3_100_000n },
  { debtor: 0, creditor: 2, amount: 10n ** 15n },
  { debtor: 1, creditor: 0, amount: 1n },
];
const nets = [0n, 0n, 0n, 0n];
for (const o of obligations) {
  nets[o.debtor] -= o.amount;
  nets[o.creditor] += o.amount;
}
const members = [0x11, 0x22, 0x33, 0].map((b) => new Uint8Array(20).fill(b));
const salt = 0xdeadbeefn;
const fe = (v: bigint) => ((v % P) + P) % P;
const air = (over: Partial<AirPublic> = {}): AirPublic => ({ commitment: commitmentOf(buildRows(obligations, salt)), count: BigInt(obligations.length), nets: nets.map(fe), valid: [1n, 1n, 1n, 0n], ...over });

function violations(rows: bigint[][], pub: AirPublic): number {
  let bad = 0;
  for (let i = 0; i + 1 < ROWS; i++) bad += transitionConstraints(rows[i], rows[i + 1], periodicRow(i % 128), pub).filter((v) => v !== 0n).length;
  const groups = BOUNDARY_GROUP_ROWS.map((r) => boundaryConstraints(rows[r], pub));
  BOUNDARY_GROUP_ROWS.forEach((_, g) => (bad += groups[g][g].filter((v) => v !== 0n).length));
  return bad;
}

test("the honest trace satisfies every constraint", () => {
  assert.equal(violations(buildRows(obligations, salt), air()), 0);
});

test("the trace's commitment is the salted Poseidon sponge of the packed slots", () => {
  const vals = obligations.map((o) => packed(o.amount, o.debtor, o.creditor));
  while (vals.length < SLOTS) vals.push(0n);
  assert.equal(commitmentOf(buildRows(obligations, salt)), saltedSponge(salt, vals));
  assert.equal(buildRows(obligations, salt)[COMMIT_ROW][col.s(0)], saltedSponge(salt, vals));
});

test("a changed amount, a wrong net or a non-member party breaks the AIR", () => {
  const rows = buildRows(obligations, salt);
  const moved = rows.map((r) => r.slice());
  for (let i = 0; i < 128; i++) moved[i][col.a(0)] = add(moved[i][col.a(0)], 1n); // slot 0's amount in block 0
  assert.ok(violations(moved, air()) > 0);
  assert.ok(violations(rows, air({ nets: [fe(nets[0] + 1n), fe(nets[1] - 1n), nets[2], 0n].map(fe) })) > 0);
  assert.ok(violations(rows, air({ count: 4n })) > 0);
  assert.ok(violations(rows, air({ valid: [1n, 1n, 0n, 0n] })) > 0);
  const negative = rows.map((r) => r.slice());
  for (let i = 0; i < 128; i++) negative[i][col.a(0)] = mul(negative[i][col.a(0)], P - 1n); // a "negative" amount
  assert.ok(violations(negative, air()) > 0);
});

test("the prover refuses amounts out of range and self obligations", () => {
  assert.throws(() => buildRows([{ debtor: 0, creditor: 1, amount: 10n ** 15n + 1n }], 1n));
  assert.throws(() => buildRows([{ debtor: 0, creditor: 1, amount: 0n }], 1n));
  assert.throws(() => buildRows([{ debtor: 2, creditor: 2, amount: 5n }], 1n));
});

let cached: { proof: Proof; pub: ReturnType<typeof prove>["pub"] } | undefined;
const proven = () => (cached ??= prove({ obligations, salt, statementHash: new Uint8Array(32).fill(7), nets, members }, undefined, PARAMS_V2));

test("a proof verifies, and survives the uint256 word encoding", () => {
  const { proof, pub } = proven();
  assert.deepEqual(verify(pub, proof, PARAMS_V2), { ok: true });
  assert.deepEqual(verify(pub, proofFromWords(proofWords(proof), PARAMS_V2), PARAMS_V2), { ok: true });
});

test("tampered proofs and public inputs fail", () => {
  const { proof, pub } = proven();
  const words = proofWords(proof);
  for (const i of [0, 1, 4, 20, 89, 100, 122, 130, 200, words.length - 1]) {
    const w = words.slice();
    w[i] = w[i] ^ 1n;
    assert.equal(verify(pub, proofFromWords(w, PARAMS_V2), PARAMS_V2).ok, false, `word ${i}`);
  }
  assert.equal(verify({ ...pub, nets: [nets[0] + 1n, nets[1] - 1n, nets[2], nets[3]] }, proof, PARAMS_V2).ok, false);
  assert.equal(verify({ ...pub, count: pub.count + 1 }, proof, PARAMS_V2).ok, false);
  assert.equal(verify({ ...pub, commitment: pub.commitment + 1n }, proof, PARAMS_V2).ok, false);
  assert.equal(verify({ ...pub, statementHash: new Uint8Array(32).fill(8) }, proof, PARAMS_V2).ok, false);
  assert.equal(verify({ ...pub, members: [members[1], members[0], members[2], members[3]] }, proof, PARAMS_V2).ok, false);
});

const vectorPub = async (file: string, params: StarkParams = PARAMS_V2) => {
  const { readFileSync } = await import("node:fs");
  const v = JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${file}`, import.meta.url), "utf8"));
  const hexBytes = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
  const pub = {
    statementHash: hexBytes(v.statementHash), commitment: BigInt(v.commitment), count: v.count,
    nets: v.nets.map(BigInt), members: v.members.map(hexBytes),
  };
  return { v, pub, proof: proofFromWords(v.proof.map(BigInt), params) };
};

test("a malicious prover's proof (trace violating the final-sum rule, consistently committed) is rejected, v1, v2 and v3", async () => {
  // contracts/test/vectors/stark-malicious{,-v2}.json, written by scripts/stark-malicious-vector.ts [--v1].
  for (const [file, params] of [["stark-malicious.json", PARAMS_V1], ["stark-malicious-v2.json", PARAMS_V2], ["stark-malicious-v3.json", PARAMS_V3]] as const) {
    const { pub, proof } = await vectorPub(file, params);
    const res = verify(pub, proof, params);
    assert.equal(res.ok, false, file);
    assert.match((res as { reason: string }).reason, /out-of-domain/, file);
  }
});

test("the shared vectors verify under their own parameters only", async () => {
  const v1 = await vectorPub("stark.json");
  const v2 = await vectorPub("stark-v2.json");
  assert.deepEqual(verify(v1.pub, v1.proof, PARAMS_V1), { ok: true });
  assert.deepEqual(verify(v2.pub, v2.proof, PARAMS_V2), { ok: true });
  assert.equal(verify(v1.pub, v1.proof, PARAMS_V2).ok, false);
  assert.equal(verify(v2.pub, v2.proof, PARAMS_V1).ok, false);
});

test("audit H-1: a relabelled member list keeps C and the STARK; only the members' cosign2 over the order catches it", async () => {
  const { cosign2Message } = await import("../src/messages.ts");
  const honest = await vectorPub("stark-v2.json");
  const rel = await vectorPub("stark-relabel-v2.json");
  assert.equal(rel.pub.commitment, honest.pub.commitment);
  assert.deepEqual(verify(rel.pub, rel.proof, PARAMS_V2), { ok: true }); // the finding
  const court = "0x1b7aad7641a6417006fb50d74eddaf2978726bc1";
  const img = new Uint8Array(32);
  // what a member signs (opening order) differs from what the relabelled proof would need
  assert.notDeepEqual(
    cosign2Message(honest.pub.statementHash, court, honest.pub.commitment, honest.pub.members, img),
    cosign2Message(honest.pub.statementHash, court, honest.pub.commitment, rel.pub.members, img),
  );
});

test("v2 parameters: the security figures, the seed tag and parameter digest, and the domain constants of NettingStarkV2.sol", async () => {
  const s = securityOf(PARAMS_V2);
  assert.equal(s.conjectured, 266);
  assert.equal(s.qromConjectured, 133);
  assert.ok(s.proven >= 145 && s.proven < 146);
  assert.ok(s.qromProven >= 72.5 && s.qromProven < 73);
  assert.deepEqual(s.capped, { conjectured: 128, proven: 128, qromConjectured: 85, qromProven: s.qromProven });
  // classical: the binding of C (2^125.5) is below Keccak-256 (128); quantum heuristic: FRI (≈ 72.7) is the lowest
  assert.deepEqual(s.overall, { classicalConjectured: 125.5, classical: 125.5, quantumHeuristicConjectured: 83.6, quantumHeuristic: s.qromProven });
  const v1 = securityOf(PARAMS_V1);
  assert.equal(v1.capped.conjectured, 128);
  assert.equal(v1.overall.classicalConjectured, 125.5);
  assert.equal(v1.overall.classical, v1.proven);
  assert.ok(v1.proven > 75 && v1.proven < 76);
  // zero knowledge budget: 2·queries + 2 evaluations per column ≤ 1024 random rows
  assert.ok(2 * PARAMS_V2.queries + 2 <= 1024);
  const pub = { statementHash: new Uint8Array(32), commitment: 1n, count: 1, nets: [0n, 0n, 0n, 0n], members: [0, 0, 0, 0].map(() => new Uint8Array(20)) };
  const seed2 = seedBytes(pub, PARAMS_V2);
  assert.deepEqual(seed2.subarray(0, 23), new TextEncoder().encode("SETOFF/v2/stark-netting"));
  assert.deepEqual(seed2.subarray(23, 55), paramDigest(PARAMS_V2));
  assert.notDeepEqual(paramDigest(PARAMS_V2), paramDigest({ ...PARAMS_V2, grindingBits: 25 }));
  assert.deepEqual(seedBytes(pub, PARAMS_V1).subarray(0, 23), new TextEncoder().encode("SETOFF/v1/stark-netting"));
  // every hard-coded constant of NettingStarkV2.sol, recomputed
  const { readFileSync } = await import("node:fs");
  const sol = readFileSync(new URL("../../contracts/src/NettingStarkV2.sol", import.meta.url), "utf8");
  const constant = (name: string) => BigInt(sol.match(new RegExp(`constant ${name} = (0x[0-9a-f]+|\\d+)`))![1]);
  const wLde = rootOfUnity(15), wRows = rootOfUnity(10);
  const expected: Record<string, bigint> = {
    OMEGA_LDE: wLde, OMEGA_LDE_INV: inv(wLde), OMEGA_ROWS: wRows, ROW_LAST_POINT: pow(wRows, BigInt(ROWS - 1)),
    ROW_COMMIT_POINT: pow(wRows, BigInt(COMMIT_ROW)), OMEGA_BLOCK: rootOfUnity(7), SHIFT_INV: inv(3n), REM_SHIFT: pow(3n, 128n),
    OMEGA_REM: rootOfUnity(8), INV_BLOCK: inv(128n), INV_2: inv(2n), QUERIES: 80n, GRINDING_BITS: 26n,
  };
  for (const [k, v] of Object.entries(expected)) assert.equal(constant(k), v, k);
  assert.ok(keccak_256); // noble keccak is what the digest uses (merkle.ts)
});

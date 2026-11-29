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
import { prove, verify, type Proof } from "../src/stark/stark.ts";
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
const proven = () => (cached ??= prove({ obligations, salt, statementHash: new Uint8Array(32).fill(7), nets, members }));

test("a proof verifies, and survives the uint256 word encoding", () => {
  const { proof, pub } = proven();
  assert.deepEqual(verify(pub, proof), { ok: true });
  assert.deepEqual(verify(pub, proofFromWords(proofWords(proof))), { ok: true });
});

test("tampered proofs and public inputs fail", () => {
  const { proof, pub } = proven();
  const words = proofWords(proof);
  for (const i of [0, 1, 4, 20, 89, 100, 122, 130, 200, words.length - 1]) {
    const w = words.slice();
    w[i] = w[i] ^ 1n;
    assert.equal(verify(pub, proofFromWords(w)).ok, false, `word ${i}`);
  }
  assert.equal(verify({ ...pub, nets: [nets[0] + 1n, nets[1] - 1n, nets[2], nets[3]] }, proof).ok, false);
  assert.equal(verify({ ...pub, count: pub.count + 1 }, proof).ok, false);
  assert.equal(verify({ ...pub, commitment: pub.commitment + 1n }, proof).ok, false);
  assert.equal(verify({ ...pub, statementHash: new Uint8Array(32).fill(8) }, proof).ok, false);
  assert.equal(verify({ ...pub, members: [members[1], members[0], members[2], members[3]] }, proof).ok, false);
});

test("a malicious prover's proof (trace violating the final-sum rule, consistently committed) is rejected", async () => {
  // contracts/test/vectors/stark-malicious.json, written by scripts/stark-malicious-vector.ts.
  const { readFileSync } = await import("node:fs");
  const v = JSON.parse(readFileSync(new URL("../../contracts/test/vectors/stark-malicious.json", import.meta.url), "utf8"));
  const hexBytes = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
  const pub = {
    statementHash: hexBytes(v.statementHash), commitment: BigInt(v.commitment), count: v.count,
    nets: v.nets.map(BigInt), members: v.members.map(hexBytes),
  };
  const res = verify(pub, proofFromWords(v.proof.map(BigInt)));
  assert.equal(res.ok, false);
  assert.match((res as { reason: string }).reason, /out-of-domain/);
});

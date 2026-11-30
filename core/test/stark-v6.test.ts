// V6 of the netting STARK (NettingVerifierV6, court v11; docs/V6-DESIGN.md): the debtors hidden behind per-member debt-set roots, C two
// field elements. These tests run V6's AIR on a small shape (4 member slots, 16 obligation slots: a 4096-row trace) so
// they take seconds; the full shape (8, 64) is the one core/scripts/stark-vectors-v6.ts proves for the Foundry tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { P, add } from "../src/stark/field.ts";
import { airV6Of, AIR_V6 } from "../src/stark/air-v6.ts";
import { PARAMS_V6, prove, securityOf, seedBytes, verify, type StarkParams } from "../src/stark/stark.ts";
import { commitmentV6, cosign6Message, debtSetRoots, debtSetSalts, ownDebtSetRoot } from "../src/stark/commitment-v6.ts";
import { proofWordCount } from "../src/stark/netting-proof.ts";
import type { SlotObligation } from "../src/stark/air.ts";

const SMALL: StarkParams = { ...PARAMS_V6, benchShape: { members: 4, slots: 16 } };
const air = airV6Of(4, 16);
const domain = { chainId: 31337n, verifier: new Uint8Array(20).fill(0x7e) };
const members = [1, 2, 3, 0].map((b) => new Uint8Array(20).fill(b)); // three listed members, slot 3 unused
const epochKey = new Uint8Array(32).fill(9);
const salt = 1234567n;
const salts = debtSetSalts(epochKey, 4);

const obligations: SlotObligation[] = [
  { debtor: 0, creditor: 1, amount: 4_250_000n },
  { debtor: 1, creditor: 2, amount: 1_900_000n },
  { debtor: 2, creditor: 0, amount: 3_100_000n },
  { debtor: 0, creditor: 2, amount: 750_000n },
  { debtor: 1, creditor: 0, amount: 2_000_000n },
  { debtor: 0, creditor: 1, amount: 1n },
  { debtor: 2, creditor: 1, amount: 1_000_000_000_000_000n },
];
const netsOf = (os: SlotObligation[]) => {
  const n = [0n, 0n, 0n, 0n];
  for (const o of os) {
    n[o.debtor] -= o.amount;
    n[o.creditor] += o.amount;
  }
  return n;
};
const statementHash = new Uint8Array(32).fill(7);
const input = (os: SlotObligation[], extra: object = {}) => ({ obligations: os, salt, memberSalts: salts, statementHash, nets: netsOf(os), members, domain, ...extra });

const honest = prove(input(obligations), undefined, SMALL);

test("v6 shape: 8 members and 64 slots, 72 columns, an 8192-row trace (2^14 with the random rows), 31,030 proof words", () => {
  assert.equal(AIR_V6.WIDTH, 72);
  assert.equal(AIR_V6.ROWS, 8192);
  assert.equal(AIR_V6.LOG_TRACE, 14);
  assert.equal(AIR_V6.TRANSITION_COUNT, 108);
  assert.equal(AIR_V6.BOUNDARY_COUNT, 49);
  assert.equal(proofWordCount(PARAMS_V6), 31_030);
});

test("v6 security: C and each root two elements, so Keccak-256 sets both figures (128 classical, 85 quantum heuristic)", () => {
  const s = securityOf(PARAMS_V6);
  assert.equal(s.conjectured, 386);
  assert.equal(s.proven, 205.1);
  assert.equal(s.overall.classical, 128);
  assert.equal(s.overall.quantumHeuristic, 85);
});

test("v6 honest: the proof verifies, C and the roots are what the members recompute from the inbox and the epoch key", () => {
  assert.deepEqual(verify(honest.pub, honest.proof, SMALL), { ok: true });
  assert.deepEqual([honest.pub.commitment, honest.pub.commitment1], commitmentV6(obligations, salt, 4, 16));
  assert.deepEqual(honest.pub.roots, debtSetRoots(obligations, salts, 4, 16));
  // each member computes its own root from its own debts only
  for (let m = 0; m < 3; m++) {
    const own = obligations.filter((o) => o.debtor === m);
    assert.deepEqual(ownDebtSetRoot(own, salts[m], 4, 16), [honest.pub.roots![2 * m], honest.pub.roots![2 * m + 1]]);
  }
  // the members' cosign6 message covers C (both elements) and every root
  const msg = cosign6Message(new Uint8Array(20).fill(0xc0), statementHash, [honest.pub.commitment, honest.pub.commitment1!], [...members, ...Array.from({ length: 4 }, () => new Uint8Array(20))], [...honest.pub.roots!, ...new Array(8).fill(0n)], new Uint8Array(32));
  assert.equal(msg.length, 16 + 20 + 32 + 64 + 160 + 512 + 32);
});

test("v6 tampered: a changed proof word, C0, C1, a root, a net or the count is refused", () => {
  const p = honest.proof, pub = honest.pub;
  assert.equal(verify(pub, { ...p, oodH: add(p.oodH, 1n) }, SMALL).ok, false, "H(z)");
  const q0 = { ...p.queries[0], trace: p.queries[0].trace.map((v, i) => (i === 5 ? add(v, 1n) : v)) };
  assert.equal(verify(pub, { ...p, queries: [q0, ...p.queries.slice(1)] }, SMALL).ok, false, "a trace opening");
  assert.equal(verify({ ...pub, commitment: add(pub.commitment, 1n) }, p, SMALL).ok, false, "C0");
  assert.equal(verify({ ...pub, commitment1: add(pub.commitment1!, 1n) }, p, SMALL).ok, false, "C1");
  for (let i = 0; i < 6; i++) {
    const roots = pub.roots!.slice();
    roots[i] = add(roots[i], 1n);
    assert.equal(verify({ ...pub, roots }, p, SMALL).ok, false, `root element ${i}`);
  }
  assert.equal(verify({ ...pub, nets: pub.nets.map((n, i) => (i === 0 ? n + 1n : i === 1 ? n - 1n : n)) }, p, SMALL).ok, false, "nets");
  assert.equal(verify({ ...pub, count: pub.count - 1 }, p, SMALL).ok, false, "count");
  assert.equal(verify({ ...pub, roots: [...pub.roots!.slice(0, 7), P] }, p, SMALL).ok, false, "a non-canonical root");
});

test("v6 wrong-member set: roots swapped between two members, or a slot moved to another member's set, is refused", () => {
  const pub = honest.pub, r = pub.roots!;
  // members 0 and 1 swap their roots (each claims the other's debt set)
  const swapped = [r[2], r[3], r[0], r[1], ...r.slice(4)];
  assert.equal(verify({ ...pub, roots: swapped }, honest.proof, SMALL).ok, false, "swapped roots");
  // a malicious prover keeps the honest public roots (what the members co-signed) but builds the trace with slot 3's
  // debt (member 0 → member 2) charged to member 1's set and member 1's debtor bit: nets change, so it also forges
  // the nets back to the honest ones; the trace does not satisfy the AIR and only the low-degree part is committed
  const moved = obligations.map((o, i) => (i === 3 ? { ...o, debtor: 1 } : o));
  const forged = prove(input(moved, { nets: netsOf(obligations), testOnlyRoots: r, testOnlyForgeUnsatisfied: true }), undefined, SMALL);
  assert.deepEqual(forged.pub.roots, r);
  assert.equal(verify(forged.pub, forged.proof, SMALL).ok, false, "a slot in another member's set");
  // the same move, honestly proven, gives other roots (and other nets): not what the members co-signed
  const other = prove(input(moved), undefined, SMALL);
  assert.deepEqual(verify(other.pub, other.proof, SMALL), { ok: true });
  assert.notDeepEqual(other.pub.roots!.slice(0, 4), r.slice(0, 4));
  // the honest prover refuses to prove roots that are not its trace's
  assert.throws(() => prove(input(obligations, { testOnlyRoots: swapped }), undefined, SMALL), /does not satisfy/);
});

test("v6 leaked mapping: no public input depends on which slot is whose; guessing a mapping needs the epoch key", () => {
  // the seed (all the public inputs) has a fixed size with no per-slot field: 23 + 32 + 4·32 … independent of the mapping
  const seed = seedBytes(honest.pub, SMALL);
  assert.equal(seed.length, 23 + 32 + 64 + 32 + 32 + 32 + 32 + 4 * 32 + 4 * 32 + 8 * 32);
  // the same debts in another inbox order, so slot 0 is member 1's and slot 1 member 0's: the same nets and count,
  // identical public inputs apart from C and the roots (v5 published debtors [1, 2, …] against [2, 1, …] here)
  const remapped = [obligations[1], obligations[0], ...obligations.slice(2)];
  const b = prove(input(remapped), undefined, SMALL);
  assert.deepEqual(b.pub.nets, honest.pub.nets);
  assert.equal(b.pub.count, honest.pub.count);
  assert.notEqual(b.pub.commitment, honest.pub.commitment);
  // an observer who guesses the true mapping and amounts but not the epoch key cannot confirm it from the roots
  const guess = debtSetRoots(obligations, debtSetSalts(new Uint8Array(32).fill(1), 4), 4, 16);
  assert.ok(guess.every((g, i) => g !== honest.pub.roots![i]));
  // nor learn how many debts each member has: a member with no debt (slot 3) has a root as random-looking as the others
  assert.deepEqual(honest.pub.roots!.slice(6, 8), salts[3], "the empty set's root is its (secret) salts");
  assert.ok(honest.pub.roots!.every((x) => x !== 0n));
});

test("v6 rejects a proof for another shape or a v6 proof under the wrong deployment", () => {
  assert.equal(verify({ ...honest.pub, domain: { ...domain, chainId: 1n } }, honest.proof, SMALL).ok, false);
  assert.equal(verify({ ...honest.pub, roots: honest.pub.roots!.slice(0, 6) }, honest.proof, SMALL).ok, false);
});

test("v6: NettingStarkV6.sol's domain constants are the TypeScript ones; the committed vectors verify in TypeScript", async () => {
  const { readFileSync } = await import("node:fs");
  const { starkConstantsV6 } = await import("../scripts/stark-constants-v6.ts");
  const sol = readFileSync(new URL("../../contracts/src/NettingStarkV6.sol", import.meta.url), "utf8");
  for (const [k, val] of Object.entries(starkConstantsV6())) {
    const m = sol.match(new RegExp(`constant ${k} = (0x[0-9a-f]+);`));
    assert.ok(m, k);
    assert.equal(BigInt(m![1]), val, k);
  }
  const { proofFromWords } = await import("../src/stark/netting-proof.ts");
  for (const [file, ok] of [["stark-v6.json", true], ["stark-v6-small.json", true], ["stark-v6-wrong-member.json", false]] as const) {
    const v = JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${file}`, import.meta.url), "utf8"));
    const hexb = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
    const pub = {
      statementHash: hexb(v.statementHash), commitment: BigInt(v.commitment), commitment1: BigInt(v.commitment1), count: v.count,
      nets: v.nets.map(BigInt), members: v.members.map(hexb), roots: v.roots.map(BigInt),
      domain: { chainId: BigInt(v.domain.chainId), verifier: hexb(v.domain.verifier) },
    };
    assert.equal(verify(pub, proofFromWords(v.proof.map(BigInt), PARAMS_V6), PARAMS_V6).ok, ok, file);
  }
});

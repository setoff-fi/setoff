// v4 of the netting STARK (NettingVerifierV4, court v9): v3's AIR with (a) salted trace and (H, R) leaves, (b) distinct
// query positions and (c) the verifier's EVM chain id and address in the Fiat–Shamir seed. The committed vectors
// (core/scripts/stark-vectors.ts --v4, stark-malicious-vector.ts --v4) are bound to the tests' verifier address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PARAMS_V3, PARAMS_V4, drawQueries, paramDigest, securityOf, seedBytes, verify, type StarkParams } from "../src/stark/stark.ts";
import { Transcript } from "../src/stark/merkle.ts";
import { proofFromWords, proofWordCount, proofWords } from "../src/stark/netting-proof.ts";

const VERIFIER = Uint8Array.from(Buffer.from("7e57000000000000000000000000000000000004", "hex"));
const DOMAIN = { chainId: 31337n, verifier: VERIFIER };

const vector = (file: string, params: StarkParams = PARAMS_V4) => {
  const v = JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${file}`, import.meta.url), "utf8"));
  const hexBytes = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
  const pub = {
    statementHash: hexBytes(v.statementHash), commitment: BigInt(v.commitment), count: v.count, nets: v.nets.map(BigInt), members: v.members.map(hexBytes),
    domain: DOMAIN,
  };
  return { v, pub, words: v.proof.map(BigInt) as bigint[], proof: proofFromWords(v.proof.map(BigInt), params) };
};

test("v4 (b): query positions are distinct; v3's draws may repeat", () => {
  const seed = new Uint8Array(32).fill(1);
  const distinct = drawQueries(new Transcript(seed), 80, 128, true);
  assert.equal(new Set(distinct).size, 80);
  const v3 = drawQueries(new Transcript(seed), 80, 128, false);
  assert.ok(new Set(v3).size < 80, "80 draws among 128 positions repeat");
  // the first draws agree: a repeat is skipped, never reordered
  assert.equal(distinct[0], v3[0]);
  const full = vector("stark-v4.json");
  assert.equal(new Set(full.proof.queries.map((q) => q.traceSalt)).size, 120, "120 distinct leaves opened");
});

test("v4 vectors: full capacity and a v2-sized epoch verify, bound to their verifier; the salts are in the leaves", () => {
  const full = vector("stark-v4.json");
  const small = vector("stark-v4-small.json");
  assert.equal(full.pub.count, 64);
  assert.deepEqual(verify(full.pub, full.proof, PARAMS_V4), { ok: true });
  assert.deepEqual(verify(small.pub, small.proof, PARAMS_V4), { ok: true });
  const v2 = JSON.parse(readFileSync(new URL("../../contracts/test/vectors/stark-v2.json", import.meta.url), "utf8"));
  assert.equal(small.pub.commitment, BigInt(v2.commitment), "v2's C");
  assert.equal(proofWordCount(PARAMS_V4), 27_045);
  assert.deepEqual(proofWords(full.proof), full.words);
  // (c) another verifier address, another chain, or none: refused
  const other = Uint8Array.from(VERIFIER);
  other[19] ^= 1;
  assert.equal(verify({ ...full.pub, domain: { chainId: 31337n, verifier: other } }, full.proof, PARAMS_V4).ok, false, "another verifier");
  assert.equal(verify({ ...full.pub, domain: { chainId: 9800n, verifier: VERIFIER } }, full.proof, PARAMS_V4).ok, false, "another chain");
  assert.equal(verify({ ...full.pub, domain: undefined }, full.proof, PARAMS_V4).ok, false, "no deployment");
  // (a) a changed salt (trace or (H, R)) breaks the opened leaf
  const q0 = 165;
  for (const i of [q0, q0 + 78, q0 + 224 * 119]) {
    const w = full.words.slice();
    w[i] ^= 1n;
    assert.match((verify(full.pub, proofFromWords(w, PARAMS_V4), PARAMS_V4) as { reason: string }).reason, /path/, `word ${i}`);
  }
  // a v4 proof is no v3 proof
  assert.equal(verify(full.pub, proofFromWords(full.words, PARAMS_V3), PARAMS_V3).ok, false);
  const mal = vector("stark-malicious-v4.json");
  assert.match((verify(mal.pub, mal.proof, PARAMS_V4) as { reason: string }).reason, /out-of-domain/);
  const rel = vector("stark-relabel-v4.json");
  assert.deepEqual(verify(rel.pub, rel.proof, PARAMS_V4), { ok: true }); // H-1: only the cosign3 over the order catches it
});

test("v4 parameters: v3's AIR, 120 queries (halved Johnson-bound FRI term > 100 bits; overall 125.5 classical, 83.6 quantum heuristic), the v4 seed with the deployment", () => {
  // 120 queries: the halved Johnson-bound FRI term passes 100 bits, so the quantum heuristic is set by the caps: Keccak-256
  // under BHT (85) and, lower, the binding of C under BHT (83.6); classically the binding of C (125.5) is the lowest
  const s = securityOf(PARAMS_V4);
  assert.equal(s.conjectured, 386);
  assert.ok(s.proven > 205 && s.proven < 206);
  assert.ok(s.qromProven > 102 && s.qromProven < 103);
  assert.deepEqual(s.capped, { conjectured: 128, proven: 128, qromConjectured: 85, qromProven: 85 });
  assert.deepEqual(s.overall, { classicalConjectured: 125.5, classical: 125.5, quantumHeuristicConjectured: 83.6, quantumHeuristic: 83.6 });
  assert.ok(2 * PARAMS_V4.queries + 2 <= 4096, "zero knowledge: 242 evaluations per column ≤ 4096 random rows");
  const pub = { statementHash: new Uint8Array(32), commitment: 1n, count: 1, nets: new Array(8).fill(0n), members: Array.from({ length: 8 }, () => new Uint8Array(20)), domain: DOMAIN };
  const seed = seedBytes(pub, PARAMS_V4);
  assert.deepEqual(seed.subarray(0, 23), new TextEncoder().encode("SETOFF/v4/stark-netting"));
  assert.deepEqual(seed.subarray(23, 55), paramDigest(PARAMS_V4));
  assert.equal(BigInt(`0x${Buffer.from(seed.subarray(55, 87)).toString("hex")}`), 31337n);
  assert.deepEqual(seed.subarray(99, 119), VERIFIER);
  assert.equal(seed.length, 23 + 32 * 6 + 32 * 16);
  assert.throws(() => seedBytes({ ...pub, domain: undefined }, PARAMS_V4), /verifier/);
  const sol = readFileSync(new URL("../../contracts/src/NettingStarkV4.sol", import.meta.url), "utf8");
  assert.match(sol, /SEED_TAG = "SETOFF\/v4\/stark-netting"/);
  assert.match(sol, /Q_STRIDE = 224;/);
  assert.match(sol, /block\.chainid, uint256\(uint160\(address\(this\)\)\)/);
});

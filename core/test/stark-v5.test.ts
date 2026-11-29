// v5 of the netting STARK (NettingVerifierV5, court v10): every obligation slot's leaf and debtor are public inputs,
// and a v2 obligation's debtor signs that leaf (docs/PROTOCOL.md §3.2), so the chain checks every debtor's ML-DSA-87
// signature without seeing the obligation. The committed vectors (core/scripts/stark-vectors.ts --v5) are bound to the
// tests' verifier address 0x7e57…0005 on chain 31337.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generatePqcKeypair, hexToBech32, pqcVerify } from "@qorechain/sdk";
import {
  decodeObligation, leafMessage, leafOfObligation, obligationBody, signObligation, signObligationV2, verifyObligation, SIG_LEN,
} from "../src/index.ts";
import { obligationLeaf } from "../src/stark/leaf.ts";
import { PARAMS_V4, PARAMS_V5, paramDigest, seedBytes, verify } from "../src/stark/stark.ts";
import { proofFromWords, proofWordCount } from "../src/stark/netting-proof.ts";
import { AIR_V5 } from "../src/stark/air.ts";

const chainId = "qorechain-diana", rollupId = "setoff-test";
const a20 = (n: number) => hexToBech32(n.toString(16).padStart(40, "0"), "qor");
const [A, B, C] = [1, 2, 3].map((n) => ({ address: a20(n), pqc: generatePqcKeypair() }));
const slots = [A.address, B.address, C.address];
const epochKey = new Uint8Array(32).fill(5);
const ctx = { slots, epochKey };
const base = { chainId, rollupId, epoch: 41n, seq: 1n, debtor: A.address, creditor: B.address, amount: 2_500_000n, memo: "card top-ups" };

test("v2 obligation: the debtor signs its leaf, which binds every field and needs the epoch key", () => {
  const o = signObligationV2(base, A.pqc.secretKey, ctx);
  const back = decodeObligation(o.bytes);
  assert.equal(back.version, 2);
  assert.equal(leafOfObligation(back, ctx), o.leaf);
  assert.ok(verifyObligation(back, A.pqc.publicKey, ctx), "honest");
  assert.ok(pqcVerify(A.pqc.publicKey, leafMessage(back, 41n, o.leaf), back.sig), "the signature is over the leaf message");
  assert.ok(!verifyObligation(back, A.pqc.publicKey), "no epoch context: not verifiable");
  assert.ok(!verifyObligation(back, B.pqc.publicKey, ctx), "another member's key");
  assert.ok(!verifyObligation(back, A.pqc.publicKey, { slots, epochKey: new Uint8Array(32).fill(6) }), "another epoch key");
  assert.ok(!verifyObligation(back, A.pqc.publicKey, { slots: [B.address, A.address, C.address], epochKey }), "other slots");
  // every field is in the leaf: a changed memo, amount or seq is another leaf
  for (const o2 of [{ ...base, memo: "x" }, { ...base, amount: 2_500_001n }, { ...base, seq: 2n }]) {
    assert.notEqual(obligationLeaf(o2, obligationBody(o2, 2), ctx).leaf, o.leaf);
  }
  const tampered = o.bytes.slice();
  tampered[tampered.length - SIG_LEN - 1] ^= 1; // the memo's last byte
  assert.ok(!verifyObligation(decodeObligation(tampered), A.pqc.publicKey, ctx), "tampered body");
  // a signature over another obligation's leaf does not verify
  const other = signObligationV2({ ...base, seq: 2n }, A.pqc.secretKey, ctx);
  const swapped = decodeObligation(new Uint8Array([...o.bytes.subarray(0, o.bytes.length - SIG_LEN), ...other.sig]));
  assert.ok(!verifyObligation(swapped, A.pqc.publicKey, ctx), "a signature over another leaf");
  // the v1 form is unchanged
  const v1 = signObligation(base, A.pqc.secretKey);
  assert.equal(decodeObligation(v1.bytes).version, undefined);
  assert.ok(verifyObligation(decodeObligation(v1.bytes), A.pqc.publicKey));
});

test("v2 obligation: a rotated key signs from its generation on, the old key's signature does not verify under it", () => {
  const k2 = generatePqcKeypair();
  const o = signObligationV2(base, k2.secretKey, ctx);
  assert.ok(verifyObligation(decodeObligation(o.bytes), k2.publicKey, ctx));
  assert.ok(!verifyObligation(decodeObligation(o.bytes), A.pqc.publicKey, ctx));
});

test("replay: a member reading the inbox validates v2 obligations with its epoch key; a forged one is bad-signature", async () => {
  const { generateSealKeys, recipientOf } = await import("@qorechain/qoreseal");
  const { KIND, buildStatement, encodeOpening, epochKeyPost, post, replay, sealedObligationPost, sha256, sign, signedBody, MAX_POST } = await import("../src/index.ts");
  const P = [A, B, C].map((p, i) => ({ ...p, seal: generateSealKeys(), accountId: sha256(Uint8Array.of(i + 1)) }));
  const op = { address: a20(10), pqc: generatePqcKeypair() };
  const keysOf = new Map([op, ...P].map((p) => [p.address, p.pqc.publicKey]));
  const ek = { epoch: 41n, key: epochKey };
  const opening = { chainId, rollupId, epoch: 41n, settleBy: 2_000_000_000n, members: P.map((p) => ({ member: p.address, accountId: p.accountId })) };
  const ob = [
    signObligationV2({ ...base }, A.pqc.secretKey, ctx),
    signObligationV2({ ...base, debtor: B.address, creditor: C.address, amount: 900_000n }, B.pqc.secretKey, ctx),
    signObligationV2({ ...base, seq: 2n, creditor: C.address, amount: 7n }, C.pqc.secretKey, ctx), // A's obligation signed by C
  ];
  const entries: { seq: bigint; height: bigint; poster: string; payload: Uint8Array }[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  const ob0 = encodeOpening(opening);
  add(op.address, post(KIND.open, signedBody(ob0, sign(op.pqc.secretKey, ob0))));
  for (const p of P) add(op.address, epochKeyPost({ chainId, rollupId, epochKey: ek, member: p.address, recipient: recipientOf(p.seal) }));
  ob.forEach((o, i) => {
    const sp = sealedObligationPost({ rollupId, epochKey: ek, index: i, obligation: o });
    assert.ok(sp.length <= MAX_POST);
    add(op.address, sp);
  });
  const { bytes } = buildStatement({ chainId, rollupId, opening, obligations: ob.slice(0, 2) });
  add(op.address, post(KIND.statement, signedBody(bytes, sign(op.pqc.secretKey, bytes))));
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: a20(11), pqcKey: async (a: string) => keysOf.get(a), reader: { address: P[1].address, keys: P[1].seal } }, entries);
  const v = r.epochs.get(41n)!;
  assert.deepEqual(v.obligations.map((o) => o.status), ["valid", "valid", "bad-signature"]);
  assert.equal(v.matches, true, "the statement over the two valid obligations matches");
});

const vector = (file: string) => {
  const v = JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${file}`, import.meta.url), "utf8"));
  const hexBytes = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
  const pub = {
    statementHash: hexBytes(v.statementHash), commitment: BigInt(v.commitment), count: v.count, nets: v.nets.map(BigInt), members: v.members.map(hexBytes),
    domain: { chainId: 31337n, verifier: hexBytes("0x7e57000000000000000000000000000000000005") },
    leaves: (v.leaves as string[]).map(BigInt), debtors: v.debtors as number[],
  };
  return { v, pub, proof: proofFromWords(v.proof.map(BigInt), PARAMS_V5) };
};

test("v5 vectors verify with their leaves and debtors only", () => {
  assert.equal(AIR_V5.WIDTH, 78);
  assert.equal(proofWordCount(PARAMS_V5), 29_241);
  assert.notDeepEqual(paramDigest(PARAMS_V5), paramDigest(PARAMS_V4));
  for (const f of ["stark-v5.json", "stark-v5-small.json"]) {
    const { pub, proof } = vector(f);
    assert.deepEqual(verify(pub, proof, PARAMS_V5), { ok: true }, f);
    const leaves = pub.leaves.slice();
    leaves[1] += 1n;
    assert.equal(verify({ ...pub, leaves }, proof, PARAMS_V5).ok, false, `${f}: another leaf`);
    const debtors = pub.debtors.slice();
    [debtors[0], debtors[1]] = [debtors[1], debtors[0]];
    if (debtors[0] !== debtors[1]) assert.equal(verify({ ...pub, debtors }, proof, PARAMS_V5).ok, false, `${f}: debtors swapped`);
    const empty = pub.leaves.slice();
    empty[pub.count] = 7n; // an inactive slot with a leaf: not canonical
    assert.equal(verify({ ...pub, leaves: empty }, proof, PARAMS_V5).ok, false, `${f}: inactive slot with a leaf`);
  }
  const { pub } = vector("stark-v5.json");
  // the seed ends with the 64 leaves and 64 debtors
  const seed = seedBytes(pub, PARAMS_V5);
  assert.equal(seed.length, 23 + 32 * 3 + 32 + 32 + 32 + 8 * 32 * 2 + 128 * 32);
});

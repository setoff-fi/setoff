// The court-v8 co-signature (docs/PROTOCOL.md §3.5): "SETOFF/v1/cosign3" | court | H(statement) | C | members[8] |
// imageId, posted as kind 12, for NettingVerifierV3's eight member slots; and the commitment members recompute for an
// epoch past v2's capacity (five trading members, eighteen obligations: C over 64 slots).
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair, hexToBech32 } from "@qorechain/sdk";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import {
  addr, concat, sha256, KIND, post, signedBody, epochKeyPost, sealedObligationPost, cosign2Message, cosign3Post, parseCosign3Body,
  cosign3Message, memberSlotBytes, encodeOpening, signObligation, buildStatement, statementHash, replay, sign, MAX_POST, type InboxEntry,
} from "../src/index.ts";
import { AIR_V3, fitsV2, memberSlots, nettingCommitment, starkSalt } from "../src/stark/netting-proof.ts";
import { saltedSponge } from "../src/stark/poseidon.ts";
import { feBytes } from "../src/stark/field.ts";

const chainId = "qorechain-diana";
const rollupId = "setoff-test";
const COURT = "0x1b7aad7641a6417006fb50d74eddaf2978726bc1";
const imageId = sha256(new TextEncoder().encode("image"));
const a20 = (n: number) => hexToBech32(n.toString(16).padStart(40, "0"), "qor");
const party = (n: number) => ({ address: a20(n), pqc: generatePqcKeypair(), seal: generateSealKeys(), accountId: sha256(Uint8Array.of(n)) });

test("cosign3 message: exact bytes over eight slots, distinct from cosign2", () => {
  const M = [1, 2, 3, 4, 5].map(a20);
  const h = sha256(Uint8Array.of(1));
  const m = cosign3Message(h, COURT, 5n, M, imageId);
  const slots = concat(...M.map((x) => addr(x)), new Uint8Array(60));
  assert.deepEqual(m, concat(new TextEncoder().encode("SETOFF/v1/cosign3"), addr(COURT), h, feBytes(5n), slots, imageId));
  assert.equal(m.length, 293);
  assert.notDeepEqual(m.subarray(0, 17), cosign2Message(h, COURT, 5n, M.slice(0, 4), imageId).subarray(0, 17));
  assert.notDeepEqual(cosign3Message(h, COURT, 5n, [M[1], M[0], ...M.slice(2)], imageId), m); // the order is signed (H-1)
  assert.throws(() => cosign3Message(h, COURT, 5n, [...M, a20(6), a20(7), a20(8), a20(9)], imageId));
  assert.throws(() => cosign2Message(h, COURT, 5n, M, imageId)); // five members do not fit cosign2
});

test("cosign3 post round-trips and stays under the post limit", () => {
  const A = party(1);
  const M = [1, 2, 3, 4, 5, 6, 7, 8].map(a20);
  const h = sha256(Uint8Array.of(2));
  const sig = sign(A.pqc.secretKey, cosign3Message(h, COURT, 123n, M, imageId));
  const p = cosign3Post(A.address, h, feBytes(123n), memberSlotBytes(M, 8), imageId, sig);
  assert.ok(p.length <= MAX_POST);
  assert.equal(p[4], KIND.cosign3);
  const back = parseCosign3Body(p.subarray(5));
  assert.equal(back.member, A.address);
  assert.deepEqual([back.statementHash, back.members, back.imageId, back.sig], [h, memberSlotBytes(M, 8), imageId, sig]);
  assert.throws(() => parseCosign3Body(concat(p.subarray(5), Uint8Array.of(0))));
  assert.throws(() => cosign3Post(A.address, h, feBytes(1n), memberSlotBytes(M.slice(0, 4)), imageId, sig)); // 80-byte slots
});

test("commitment: v2's 16-slot C up to 16 obligations and 4 members, the 64-slot C past them", () => {
  const parties = [1, 2, 3, 4, 5].map(a20);
  const opening = { chainId, rollupId, epoch: 3n, settleBy: 2_000_000_000n, members: parties.map((m, i) => ({ member: m, accountId: sha256(Uint8Array.of(i + 1)) })) };
  const key = new Uint8Array(32).fill(4);
  const ob = (n: number) => Array.from({ length: n }, (_, i) => ({ debtor: parties[i % 5], creditor: parties[(i + 2) % 5], amount: BigInt(10 + i) }));
  const vals = (n: number, len: number) => {
    const v = ob(n).map((o) => AIR_V3.packed(o.amount, parties.indexOf(o.debtor), parties.indexOf(o.creditor)));
    while (v.length < len) v.push(0n);
    return v;
  };
  assert.equal(nettingCommitment(opening, ob(16), key), saltedSponge(starkSalt(key), vals(16, 16)));
  assert.equal(nettingCommitment(opening, ob(17), key), saltedSponge(starkSalt(key), vals(17, 64)));
  assert.equal(nettingCommitment(opening, ob(64), key), saltedSponge(starkSalt(key), vals(64, 64)));
  assert.throws(() => nettingCommitment(opening, ob(65), key), /at most 64/);
  assert.equal(fitsV2(opening, 5), false); // five trading members
  const four = { ...opening, members: opening.members.slice(0, 4) };
  assert.equal(fitsV2(four, 16), true);
  assert.equal(fitsV2(four, 17), false);
  const nine = { ...opening, members: [...opening.members, ...[6, 7, 8, 9].map((i) => ({ member: a20(i), accountId: sha256(Uint8Array.of(i)) }))] };
  assert.throws(() => memberSlots(nine), /at most 8/);
  assert.throws(() => memberSlots(opening, 4), /at most 4/);
});

test("replay: cosign3 of a 5-member, 18-obligation epoch is read with the 64-slot C every member recomputes", async () => {
  const op = party(10), wt = party(11);
  const P5 = [1, 2, 3, 4, 5].map(party);
  const keysOf = new Map([op, wt, ...P5].map((p) => [p.address, p.pqc.publicKey]));
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(9) };
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 2_000_000_000n, members: P5.map((p) => ({ member: p.address, accountId: p.accountId })).concat([{ member: wt.address, accountId: new Uint8Array(32) }]) };
  const openingBytes = encodeOpening(opening);
  const seq = new Map<string, bigint>();
  const obls = Array.from({ length: 18 }, (_, i) => {
    const d = P5[i % 5], c = P5[(i + 1 + (i % 3)) % 5];
    const s = (seq.get(d.address) ?? 0n) + 1n;
    seq.set(d.address, s);
    return signObligation({ chainId, rollupId, epoch: 1n, seq: s, debtor: d.address, creditor: c.address, amount: BigInt(1_000 + i), memo: "" }, d.pqc.secretKey);
  });
  const { bytes: stmtBytes } = buildStatement({ chainId, rollupId, opening, obligations: obls });
  const h = statementHash(stmtBytes);
  const realC = nettingCommitment(opening, obls, epochKey.key);
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(openingBytes, sign(op.pqc.secretKey, openingBytes))));
  for (const p of [...P5, wt]) add(op.address, epochKeyPost({ chainId, rollupId, epochKey, member: p.address, recipient: recipientOf(p.seal) }));
  obls.forEach((o, i) => add(op.address, sealedObligationPost({ rollupId, epochKey, index: i, obligation: o })));
  add(op.address, post(KIND.statement, signedBody(stmtBytes, sign(op.pqc.secretKey, stmtBytes))));
  const slots = P5.map((p) => p.address);
  const ms = memberSlotBytes(slots, 8);
  for (const p of P5.slice(0, 4)) add(p.address, cosign3Post(p.address, h, feBytes(realC), ms, imageId, sign(p.pqc.secretKey, cosign3Message(h, COURT, realC, slots, imageId))));
  // the fifth member's body claims the real C but signs another one: not valid
  add(P5[4].address, cosign3Post(P5[4].address, h, feBytes(realC), ms, imageId, sign(P5[4].pqc.secretKey, cosign3Message(h, COURT, realC + 1n, slots, imageId))));
  const reader = P5[2];
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, court: COURT, pqcKey: async (a: string) => keysOf.get(a), reader: { address: reader.address, keys: reader.seal } }, entries);
  const v = r.epochs.get(1n)!;
  assert.equal(v.obligations.filter((o) => o.status === "valid").length, 18);
  assert.equal(v.commitment, realC, "the member recomputes the 64-slot C from what it opened");
  const a = v.cosigns.get(P5[0].address)!;
  assert.equal(a.valid, true);
  assert.equal(a.form, "cosign3");
  assert.equal(a.court, COURT);
  assert.equal(a.commitment, realC);
  assert.deepEqual(a.members, [...slots, "", "", ""]);
  assert.equal(v.cosigns.get(P5[4].address)?.valid, false);
});

// The court-v7 co-signature (docs/PROTOCOL.md §3.5): "SETOFF/v1/cosign2" | court | H(statement) | C | imageId, posted
// as kind 10, and the operator's netproof post (kind 11). Members sign the C they recomputed themselves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair, hexToBech32 } from "@qorechain/sdk";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import {
  addr, concat, sha256, KIND, post, signedBody, epochKeyPost, sealedObligationPost, cosignPost, cosign2Post, parseCosign2Body,
  cosign2Message, cosignMessage, memberSlotBytes, encodeOpening, signObligation, buildStatement, statementHash, replay, sign, MAX_POST, type InboxEntry,
} from "../src/index.ts";
import { decodeNetproof, nettingCommitment, netproofMessage } from "../src/stark/netting-proof.ts";
import { feBytes } from "../src/stark/field.ts";

const chainId = "qorechain-diana";
const rollupId = "setoff-test";
const COURT = "0x1b7aad7641a6417006fb50d74eddaf2978726bc1";
const OTHER_COURT = "0x0c5cd829c6d65dbcf01bce0a826f085a10928e26";
const imageId = sha256(new TextEncoder().encode("image"));
const a20 = (n: number) => hexToBech32(n.toString(16).padStart(40, "0"), "qor");
const party = (n: number) => ({ address: a20(n), pqc: generatePqcKeypair(), seal: generateSealKeys(), accountId: sha256(Uint8Array.of(n)) });

const M = [a20(1), a20(2), a20(3)];

test("cosign2 message: exact bytes, the ordered member slots included, distinct from the v4 form", () => {
  const h = sha256(Uint8Array.of(1));
  const m = cosign2Message(h, COURT, 5n, M, imageId);
  assert.deepEqual(m, concat(new TextEncoder().encode("SETOFF/v1/cosign2"), addr(COURT), h, feBytes(5n), addr(M[0]), addr(M[1]), addr(M[2]), new Uint8Array(20), imageId));
  assert.equal(m.length, 17 + 20 + 32 + 32 + 80 + 32);
  assert.notEqual(m.length, cosignMessage(h, COURT).length);
  // the member order is signed: relabelled slots are another message (audit H-1)
  assert.notDeepEqual(cosign2Message(h, COURT, 5n, [M[1], M[0], M[2]], imageId), m);
  assert.deepEqual(cosign2Message(h, COURT, 5n, [...M, ""], imageId), m);
  assert.throws(() => cosign2Message(h, COURT, 5n, [...M, a20(4), a20(5)], imageId));
  assert.throws(() => cosign2Message(h.subarray(0, 31), COURT, 5n, M, imageId));
  assert.throws(() => cosign2Message(h, COURT, 5n, M, imageId.subarray(1)));
});

test("cosign2 post round-trips and stays under the post limit", () => {
  const A = party(1);
  const h = sha256(Uint8Array.of(2));
  const c = feBytes(123n);
  const sig = sign(A.pqc.secretKey, cosign2Message(h, COURT, 123n, M, imageId));
  const p = cosign2Post(A.address, h, c, memberSlotBytes(M), imageId, sig);
  assert.ok(p.length <= MAX_POST);
  assert.equal(p[4], KIND.cosign2);
  const back = parseCosign2Body(p.subarray(5));
  assert.equal(back.member, A.address);
  assert.deepEqual([back.statementHash, back.commitment, back.members, back.imageId, back.sig], [h, c, memberSlotBytes(M), imageId, sig]);
  assert.throws(() => parseCosign2Body(concat(p.subarray(5), Uint8Array.of(0))));
});

test("netproof message decodes strictly", () => {
  const h = sha256(Uint8Array.of(3));
  const m = netproofMessage(h, 77n, imageId);
  assert.deepEqual(decodeNetproof(m), { statementHash: h, commitment: 77n, imageId });
  assert.throws(() => decodeNetproof(m.subarray(1)));
  assert.throws(() => decodeNetproof(concat(m, Uint8Array.of(0))));
});

test("replay: cosign2 is read with the commitment it signs; a wrong key, an unknown court or a changed C does not count", async () => {
  const op = party(10), wt = party(11), A = party(1), B = party(2), C = party(3);
  const keysOf = new Map([op, wt, A, B, C].map((p) => [p.address, p.pqc.publicKey]));
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(9) };
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 2_000_000_000n, members: [A, B, C].map((p) => ({ member: p.address, accountId: p.accountId })).concat([{ member: wt.address, accountId: new Uint8Array(32) }]) };
  const openingBytes = encodeOpening(opening);
  const o1 = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: A.address, creditor: B.address, amount: 100n, memo: "" }, A.pqc.secretKey);
  const o2 = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: B.address, creditor: C.address, amount: 60n, memo: "" }, B.pqc.secretKey);
  const { bytes: stmtBytes } = buildStatement({ chainId, rollupId, opening, obligations: [o1, o2] });
  const h = statementHash(stmtBytes);
  const realC = nettingCommitment(opening, [o1, o2], epochKey.key);

  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(openingBytes, sign(op.pqc.secretKey, openingBytes))));
  for (const p of [A, B, C, wt]) add(op.address, epochKeyPost({ chainId, rollupId, epochKey, member: p.address, recipient: recipientOf(p.seal) }));
  add(op.address, sealedObligationPost({ rollupId, epochKey, index: 0, obligation: o1 }));
  add(op.address, sealedObligationPost({ rollupId, epochKey, index: 1, obligation: o2 }));
  add(op.address, post(KIND.statement, signedBody(stmtBytes, sign(op.pqc.secretKey, stmtBytes))));
  const np = netproofMessage(h, realC, imageId);
  add(op.address, post(KIND.netproof, signedBody(np, sign(op.pqc.secretKey, np))));
  add(B.address, post(KIND.netproof, signedBody(np, sign(B.pqc.secretKey, np)))); // not the operator: ignored
  const slots = [A, B, C].map((p) => p.address);
  const ms = memberSlotBytes(slots);
  const cos = (who: typeof A, court: string, c: bigint, key = who.pqc.secretKey) => cosign2Post(who.address, h, feBytes(c), ms, imageId, sign(key, cosign2Message(h, court, c, slots, imageId)));
  add(A.address, cosign2Post(A.address, h, feBytes(realC), ms, imageId, sign(A.pqc.secretKey, cosign2Message(h, COURT, realC, slots, imageId))));
  add(B.address, cos(B, COURT, realC, C.pqc.secretKey)); // signed with another key
  add(C.address, cos(C, "0x00000000000000000000000000000000000000c7", realC)); // a court this reader does not know
  // A body that claims C but whose signature covers C + 1: the reader checks the message it rebuilds from the body.
  add(A.address, cosign2Post(A.address, h, feBytes(realC), ms, imageId, sign(A.pqc.secretKey, cosign2Message(h, COURT, realC + 1n, slots, imageId))));
  // A body listing the slots relabelled under a signature over the real order: invalid too.
  add(A.address, cosign2Post(A.address, h, feBytes(realC), memberSlotBytes([B.address, A.address, C.address]), imageId, sign(A.pqc.secretKey, cosign2Message(h, COURT, realC, slots, imageId))));

  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, court: COURT, courts: [OTHER_COURT], pqcKey: async (a: string) => keysOf.get(a), reader: { address: C.address, keys: C.seal } }, entries);
  const v = r.epochs.get(1n)!;
  assert.equal(v.commitment, realC, "the member recomputes C from what it opened");
  assert.equal(v.netproofs.length, 1);
  assert.equal(v.netproofs[0].commitment, realC);
  const a = v.cosigns.get(A.address)!;
  assert.equal(a.valid, true, "a later invalid post does not replace a valid co-signature");
  assert.equal(a.form, "cosign2");
  assert.equal(a.court, COURT);
  assert.equal(a.commitment, realC);
  assert.deepEqual(a.members, [...slots, ""]);
  assert.equal(v.cosigns.get(B.address)?.valid, false);
  assert.equal(v.cosigns.get(C.address)?.valid, false);

  // An outsider reads the co-signatures but cannot recompute C.
  const outsider = party(50);
  const ro = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, court: COURT, pqcKey: async (x: string) => keysOf.get(x) ?? outsider.pqc.publicKey, reader: { address: outsider.address, keys: outsider.seal } }, entries);
  assert.equal(ro.epochs.get(1n)!.commitment, undefined);
  assert.equal(ro.epochs.get(1n)!.cosigns.get(A.address)?.valid, true);
});

test("replay: a v4-form co-signature is still read, as form \"court\", never as cosign2", async () => {
  const op = party(10), wt = party(11), A = party(1);
  const keysOf = new Map([op, wt, A].map((p) => [p.address, p.pqc.publicKey]));
  const opening = { chainId, rollupId, epoch: 2n, settleBy: 2_000_000_000n, members: [{ member: A.address, accountId: A.accountId }] };
  const ob = encodeOpening(opening);
  const { bytes } = buildStatement({ chainId, rollupId, opening, obligations: [] });
  const h = statementHash(bytes);
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(ob, sign(op.pqc.secretKey, ob))));
  add(op.address, post(KIND.statement, signedBody(bytes, sign(op.pqc.secretKey, bytes))));
  add(A.address, cosignPost(A.address, h, sign(A.pqc.secretKey, cosignMessage(h, COURT))));
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, court: COURT, pqcKey: async (a: string) => keysOf.get(a) }, entries);
  const c = r.epochs.get(2n)!.cosigns.get(A.address)!;
  assert.equal(c.valid, true);
  assert.equal(c.form, "court");
  assert.equal(c.commitment, undefined);
});

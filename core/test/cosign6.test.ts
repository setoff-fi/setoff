// The court-v11 co-signature (docs/V6-DESIGN.md §1.1): "SETOFF/v6/cosign" | court | H(statement) | C0 | C1 |
// members[8] | roots[16] | imageId (836 bytes), posted as kind 14; and the replay reading it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair, hexToBech32 } from "@qorechain/sdk";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import {
  addr, concat, sha256, KIND, post, signedBody, epochKeyPost, sealedObligationPost, cosign6Post, parseCosign6Body, memberSlotBytes, encodeOpening,
  signObligation, buildStatement, statementHash, replay, sign, MAX_POST, type InboxEntry,
} from "../src/index.ts";
import { commitmentV6, cosign6Message, debtSetRoots, debtSetSalts, ownDebtSetRoot, slotObligations, starkSalt } from "../src/stark/netting-proof.ts";
import { feBytes } from "../src/stark/field.ts";

const chainId = "qorechain-diana";
const rollupId = "setoff-test";
const COURT = "0x5b7aad7641a6417006fb50d74eddaf2978726bc1";
const imageId = sha256(new TextEncoder().encode("image"));
const a20 = (n: number) => hexToBech32(n.toString(16).padStart(40, "0"), "qor");
const party = (n: number) => ({ address: a20(n), pqc: generatePqcKeypair(), seal: generateSealKeys(), accountId: sha256(Uint8Array.of(n)) });
const rootBytes = (roots: bigint[]) => concat(...roots.map(feBytes));
const members8 = (slots: string[]) => Array.from({ length: 8 }, (_, i) => (slots[i] ? addr(slots[i]) : new Uint8Array(20)));

test("cosign6 message is 836 bytes and its post round-trips under the post limit", () => {
  const A = party(1);
  const M = [1, 2, 3, 4, 5, 6].map(a20);
  const h = sha256(Uint8Array.of(2));
  const roots = Array.from({ length: 16 }, (_, i) => BigInt(1000 + i));
  const msg = cosign6Message(addr(COURT), h, [5n, 6n], members8(M), roots, imageId);
  assert.equal(msg.length, 836);
  const sig = sign(A.pqc.secretKey, msg);
  const p = cosign6Post(A.address, h, feBytes(5n), feBytes(6n), memberSlotBytes(M, 8), rootBytes(roots), imageId, sig);
  assert.ok(p.length <= MAX_POST);
  assert.equal(p[4], KIND.cosign6);
  const back = parseCosign6Body(p.subarray(5));
  assert.equal(back.member, A.address);
  assert.deepEqual([back.statementHash, back.c0, back.c1, back.members, back.roots, back.imageId, back.sig], [h, feBytes(5n), feBytes(6n), memberSlotBytes(M, 8), rootBytes(roots), imageId, sig]);
  assert.throws(() => parseCosign6Body(concat(p.subarray(5), Uint8Array.of(0))));
});

test("replay: cosign6 read with C and the roots; a member's own root from its own debts equals the inbox's", async () => {
  const op = party(10), wt = party(11);
  const P = [1, 2, 3, 4, 5, 6].map(party);
  const keysOf = new Map([op, wt, ...P].map((p) => [p.address, p.pqc.publicKey]));
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(9) };
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 2_000_000_000n, members: P.map((p) => ({ member: p.address, accountId: p.accountId })).concat([{ member: wt.address, accountId: new Uint8Array(32) }]) };
  const openingBytes = encodeOpening(opening);
  const seq = new Map<string, bigint>();
  const obls = Array.from({ length: 12 }, (_, i) => {
    const d = P[i % 6], c = P[(i + 1 + (i % 4)) % 6];
    const s = (seq.get(d.address) ?? 0n) + 1n;
    seq.set(d.address, s);
    return signObligation({ chainId, rollupId, epoch: 1n, seq: s, debtor: d.address, creditor: c.address, amount: BigInt(1_000 + i), memo: "" }, d.pqc.secretKey);
  });
  const { bytes: stmtBytes } = buildStatement({ chainId, rollupId, opening, obligations: obls });
  const h = statementHash(stmtBytes);
  const slots = P.map((p) => p.address);
  const so = slotObligations(slots, obls);
  const C = commitmentV6(so, starkSalt(epochKey.key));
  const salts = debtSetSalts(epochKey.key);
  const roots = debtSetRoots(so, salts);
  // each member's root from its own obligations alone equals its entry in the full set
  for (let m = 0; m < 6; m++) assert.deepEqual(ownDebtSetRoot(so.filter((o) => o.debtor === m), salts[m]), [roots[2 * m], roots[2 * m + 1]]);
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(openingBytes, sign(op.pqc.secretKey, openingBytes))));
  for (const p of [...P, wt]) add(op.address, epochKeyPost({ chainId, rollupId, epochKey, member: p.address, recipient: recipientOf(p.seal) }));
  obls.forEach((o, i) => add(o.debtor, sealedObligationPost({ rollupId, epochKey, index: i, obligation: o })));
  add(op.address, post(KIND.statement, signedBody(stmtBytes, sign(op.pqc.secretKey, stmtBytes))));
  const msg = cosign6Message(addr(COURT), h, C, members8(slots), roots, imageId);
  for (const p of P.slice(0, 5)) add(p.address, cosign6Post(p.address, h, feBytes(C[0]), feBytes(C[1]), memberSlotBytes(slots, 8), rootBytes(roots), imageId, sign(p.pqc.secretKey, msg)));
  // the sixth member's body claims the real roots but signs swapped ones: not valid
  const swapped = [roots[2], roots[3], roots[0], roots[1], ...roots.slice(4)];
  add(P[5].address, cosign6Post(P[5].address, h, feBytes(C[0]), feBytes(C[1]), memberSlotBytes(slots, 8), rootBytes(roots), imageId, sign(P[5].pqc.secretKey, cosign6Message(addr(COURT), h, C, members8(slots), swapped, imageId))));
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, court: COURT, pqcKey: async (a: string) => keysOf.get(a), reader: { address: P[2].address, keys: P[2].seal } }, entries);
  const v = r.epochs.get(1n)!;
  const a = v.cosigns.get(P[0].address)!;
  assert.equal(a.valid, true);
  assert.equal(a.form, "cosign6");
  assert.equal(a.court, COURT);
  assert.deepEqual([a.commitment, a.commitment1], C);
  assert.deepEqual(a.roots, roots);
  assert.deepEqual(a.members, [...slots, "", ""]);
  assert.equal(v.cosigns.get(P[5].address)?.valid, false);
});

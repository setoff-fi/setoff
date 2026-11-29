import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair, hexToBech32 } from "@qorechain/sdk";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import {
  addr, bytesToHex, concat, sha256, str8, u64,
  encodeOpening, decodeOpening, signObligation, decodeObligation, verifyObligation,
  encodeStatement, decodeStatement, statementHash, cosignMessage, legacyCosignMessage, MAX_OBLIGATION_UQOR, encodePaid, decodePaid, encodeAlert, decodeAlert, sign, verify,
  nets, paymentPlan, obligationsHash, nettingSavings,
  KIND, post, parsePost, signedBody, epochKeyPost, sealedObligationPost, sealedPostEpoch, cosignPost, MAX_POST,
  replay, buildStatement, type InboxEntry, type Obligation,
} from "../src/index.ts";

const chainId = "qorechain-diana";
const COURT = "0x1b7aad7641a6417006fb50d74eddaf2978726bc1";
const rollupId = "setoff-test";
const a20 = (n: number) => hexToBech32(n.toString(16).padStart(40, "0"), "qor");

function party(n: number) {
  return { address: a20(n), pqc: generatePqcKeypair(), seal: generateSealKeys(), accountId: sha256(Uint8Array.of(n)) };
}

test("addresses round-trip between qor1 and 20 bytes", () => {
  const a = a20(0xabc);
  assert.equal(bytesToHex(addr(a)), "0000000000000000000000000000000000000abc");
  assert.equal(addr("0x0000000000000000000000000000000000000abc").length, 20);
  assert.throws(() => addr("0x1234"));
});

test("opening encodes exactly as specified and round-trips", () => {
  const o = { chainId, rollupId, epoch: 3n, settleBy: 1_800_000_000n, members: [{ member: a20(1), accountId: new Uint8Array(32).fill(7) }] };
  const b = encodeOpening(o);
  const manual = concat(new TextEncoder().encode("SETOFF/v1/open"), str8(chainId), str8(rollupId), u64(3n), u64(1_800_000_000n), Uint8Array.of(1), addr(a20(1)), new Uint8Array(32).fill(7));
  assert.deepEqual(b, manual);
  assert.deepEqual(decodeOpening(b), o);
  assert.throws(() => decodeOpening(concat(b, Uint8Array.of(0))), /trailing/);
});

test("obligation is signed by the debtor, verified, and rejects tampering", () => {
  const d = party(1), c = party(2);
  const o: Obligation = { chainId, rollupId, epoch: 1n, seq: 1n, debtor: d.address, creditor: c.address, amount: 2_500_000n, memo: "invoice 42" };
  const s = signObligation(o, d.pqc.secretKey);
  const back = decodeObligation(s.bytes);
  assert.equal(back.amount, 2_500_000n);
  assert.ok(verifyObligation(back, d.pqc.publicKey));
  assert.ok(!verifyObligation(back, c.pqc.publicKey));
  const tampered = s.bytes.slice();
  tampered[60] ^= 1;
  assert.ok(!verifyObligation(decodeObligation(tampered), d.pqc.publicKey));
  assert.throws(() => signObligation({ ...o, amount: 0n }, d.pqc.secretKey));
});

test("netting: nets sum to zero and the plan settles every net with at most n-1 payments", () => {
  const [A, B, C, D] = [a20(1), a20(2), a20(3), a20(4)];
  const obls = [
    { debtor: A, creditor: B, amount: 100n }, { debtor: B, creditor: C, amount: 70n }, { debtor: C, creditor: A, amount: 30n },
    { debtor: A, creditor: C, amount: 50n }, { debtor: D, creditor: A, amount: 10n }, { debtor: B, creditor: A, amount: 5n },
  ];
  const n = nets(obls);
  assert.equal([...n.values()].reduce((s, v) => s + v, 0n), 0n);
  const plan = paymentPlan(n);
  assert.ok(plan.length <= 3);
  const after = new Map(n);
  for (const p of plan) {
    after.set(p.debtor, after.get(p.debtor)! + p.amount);
    after.set(p.creditor, after.get(p.creditor)! - p.amount);
    assert.ok(p.amount > 0n);
  }
  for (const v of after.values()) assert.equal(v, 0n);
  const s = nettingSavings(obls.map((o) => ({ amount: o.amount })), plan);
  assert.equal(s.gross, 265n);
  assert.ok(s.settled < s.gross);
});

test("netting: deterministic regardless of obligation order", () => {
  const obls = [{ debtor: a20(9), creditor: a20(3), amount: 4n }, { debtor: a20(3), creditor: a20(5), amount: 9n }, { debtor: a20(5), creditor: a20(9), amount: 2n }];
  const p1 = paymentPlan(nets(obls));
  const p2 = paymentPlan(nets([...obls].reverse()));
  assert.deepEqual(p1, p2);
});

test("netting fuzz: random obligation sets always settle exactly", () => {
  for (let round = 0; round < 200; round++) {
    const k = 2 + (round % 6);
    const obls = Array.from({ length: 1 + (round % 17) }, (_, i) => {
      const d = 1 + ((i * 7 + round) % k), c = 1 + ((i * 3 + round * 5 + 1) % k);
      return { debtor: a20(d), creditor: a20(c === d ? (c % k) + 1 : c), amount: BigInt(1 + ((i * 997 + round * 31) % 10_000)) };
    }).filter((o) => o.debtor !== o.creditor);
    const n = nets(obls);
    const plan = paymentPlan(n);
    const nonZero = [...n.values()].filter((v) => v !== 0n).length;
    assert.ok(plan.length <= Math.max(0, nonZero - 1));
    const after = new Map(n);
    for (const p of plan) {
      after.set(p.debtor, after.get(p.debtor)! + p.amount);
      after.set(p.creditor, after.get(p.creditor)! - p.amount);
    }
    for (const v of after.values()) assert.equal(v, 0n);
  }
});

test("statement, cosign, paid and alert encodings round-trip", () => {
  const s = { chainId, rollupId, epoch: 2n, settleBy: 99n, obligationsHash: sha256(new Uint8Array()), count: 0, payments: [{ debtor: a20(1), creditor: a20(2), amount: 5n }] };
  const b = encodeStatement(s);
  assert.deepEqual(decodeStatement(b), s);
  assert.equal(bytesToHex(obligationsHash([])), bytesToHex(sha256(new Uint8Array())));
  assert.equal(cosignMessage(statementHash(b), COURT).length, 16 + 20 + 32);
  assert.equal(legacyCosignMessage(statementHash(b)).length, 16 + 32);
  const paid = { statementHash: statementHash(b), index: 0, batchIndex: 12n };
  assert.deepEqual(decodePaid(encodePaid(paid)), paid);
  const alert = { chainId, rollupId, epoch: 2n, code: 1, evidenceHash: sha256(b) };
  assert.deepEqual(decodeAlert(encodeAlert(alert)), alert);
});

test("posts stay under the qledger-v1 6 KiB limit", () => {
  const op = party(10), m = party(11), d = party(1), c = party(2);
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(3) };
  const kp = epochKeyPost({ chainId, rollupId, epochKey, member: m.address, recipient: recipientOf(m.seal) });
  assert.ok(kp.length < MAX_POST);
  const o = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: d.address, creditor: c.address, amount: 1n, memo: "x".repeat(200) }, d.pqc.secretKey);
  const sp = sealedObligationPost({ rollupId, epochKey, index: 0, obligation: o });
  assert.ok(sp.length < MAX_POST, `sealed post ${sp.length}`);
  assert.equal(parsePost(sp)?.kind, KIND.sealed);
  assert.equal(parsePost(new Uint8Array([1, 2, 3])), undefined);
  assert.ok(verify(op.pqc.publicKey, Uint8Array.of(1), sign(op.pqc.secretKey, Uint8Array.of(1))));
  assert.ok(!verify(op.pqc.publicKey, Uint8Array.of(2), sign(op.pqc.secretKey, Uint8Array.of(1))));
});

test("sealed obligations all have the same size, whatever the memo, and still open", async () => {
  const { openSealedObligation, SEALED_OBLIGATION_LEN, padObligation } = await import("../src/index.ts");
  const d = party(1), c = party(2);
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(4) };
  const sizes = new Set<number>();
  for (const memo of ["", "refund", "x".repeat(255)]) {
    const o = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: d.address, creditor: c.address, amount: 5n, memo }, d.pqc.secretKey);
    const sp = sealedObligationPost({ rollupId, epochKey, index: 0, obligation: o });
    sizes.add(sp.length);
    assert.ok(sp.length < MAX_POST);
    const opened = openSealedObligation({ rollupId, body: parsePost(sp)!.body, keys: [epochKey] });
    assert.equal(opened.obligation.memo, memo);
    assert.deepEqual(opened.obligation.bytes, o.bytes);
    assert.ok(verifyObligation(opened.obligation, d.pqc.publicKey));
  }
  assert.equal(sizes.size, 1, `sealed post sizes ${[...sizes]}`);
  // Padding must be zeros: a non-zero byte after the signature is refused.
  const o = signObligation({ chainId, rollupId, epoch: 1n, seq: 2n, debtor: d.address, creditor: c.address, amount: 5n, memo: "" }, d.pqc.secretKey);
  const padded = padObligation(o.bytes);
  padded[SEALED_OBLIGATION_LEN - 1] = 1;
  assert.throws(() => decodeObligation(padded, { padded: true }), /non-zero padding/);
});

test("replay: members read their epoch, outsiders see only ciphertext, statements are checked", async () => {
  const op = party(10), wt = party(11), A = party(1), B = party(2), C = party(3), outsider = party(50);
  const keysOf = new Map([op, wt, A, B, C, outsider].map((p) => [p.address, p.pqc.publicKey]));
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(9) };
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 2_000_000_000n, members: [A, B, C].map((p) => ({ member: p.address, accountId: p.accountId })).concat([{ member: wt.address, accountId: new Uint8Array(32) }]) };
  const openingBytes = encodeOpening(opening);
  const o1 = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: A.address, creditor: B.address, amount: 100n, memo: "" }, A.pqc.secretKey);
  const o2 = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: B.address, creditor: C.address, amount: 60n, memo: "" }, B.pqc.secretKey);
  const forged = signObligation({ chainId, rollupId, epoch: 1n, seq: 2n, debtor: C.address, creditor: A.address, amount: 999n, memo: "" }, outsider.pqc.secretKey);
  const { bytes: stmtBytes } = buildStatement({ chainId, rollupId, opening, obligations: [o1, o2] });
  const stmtHash = statementHash(stmtBytes);

  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(openingBytes, sign(op.pqc.secretKey, openingBytes))));
  for (const p of [A, B, C, wt]) add(op.address, epochKeyPost({ chainId, rollupId, epochKey, member: p.address, recipient: recipientOf(p.seal) }));
  add(op.address, sealedObligationPost({ rollupId, epochKey, index: 0, obligation: o1 }));
  add(op.address, sealedObligationPost({ rollupId, epochKey, index: 1, obligation: o2 }));
  add(op.address, sealedObligationPost({ rollupId, epochKey, index: 2, obligation: forged }));
  add(A.address, new Uint8Array([9, 9, 9])); // a qledger transfer or anything else
  add(op.address, post(KIND.statement, signedBody(stmtBytes, sign(op.pqc.secretKey, stmtBytes))));
  add(A.address, cosignPost(A.address, stmtHash, sign(A.pqc.secretKey, cosignMessage(stmtHash, COURT))));
  add(B.address, cosignPost(B.address, stmtHash, sign(C.pqc.secretKey, cosignMessage(stmtHash, COURT)))); // wrong key
  add(C.address, cosignPost(C.address, stmtHash, sign(C.pqc.secretKey, legacyCosignMessage(stmtHash)))); // pre-v4 form

  const ctxFor = (who: typeof A) => ({ chainId, rollupId, operator: op.address, watchtower: wt.address, court: COURT, pqcKey: async (a: string) => keysOf.get(a), reader: { address: who.address, keys: who.seal } });

  const asA = await replay(ctxFor(A), entries);
  const e1 = asA.epochs.get(1n)!;
  assert.ok(e1.readable);
  assert.deepEqual(e1.obligations.map((o) => o.status), ["valid", "valid", "bad-signature"]);
  assert.equal(e1.matches, true);
  assert.equal(e1.expected!.statement.payments.length, 2);
  assert.equal(e1.cosigns.get(A.address)?.valid, true);
  assert.equal(e1.cosigns.get(B.address)?.valid, false);
  assert.equal(e1.cosigns.get(A.address)?.form, "court");
  assert.equal(e1.cosigns.get(C.address)?.form, "legacy");
  assert.equal(asA.other.length, 1);

  const asOutsider = await replay(ctxFor(outsider), entries);
  const e1o = asOutsider.epochs.get(1n)!;
  assert.equal(e1o.readable, false);
  assert.equal(e1o.obligations.length, 0);
  assert.equal(e1o.unreadableSealed.length, 3);
  assert.equal(e1o.statements.length, 1); // the statement itself is public
});

test("replay: a statement that misstates the obligations is caught, equivocation is detected", async () => {
  const op = party(10), wt = party(11), A = party(1), B = party(2);
  const keysOf = new Map([op, wt, A, B].map((p) => [p.address, p.pqc.publicKey]));
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(4) };
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 10n, members: [A, B].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const ob = encodeOpening(opening);
  const o1 = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: A.address, creditor: B.address, amount: 100n, memo: "" }, A.pqc.secretKey);
  const honest = buildStatement({ chainId, rollupId, opening, obligations: [o1] });
  const lying = encodeStatement({ ...honest.statement, payments: [{ debtor: A.address, creditor: B.address, amount: 150n }] });
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(ob, sign(op.pqc.secretKey, ob))));
  add(op.address, epochKeyPost({ chainId, rollupId, epochKey, member: A.address, recipient: recipientOf(A.seal) }));
  add(op.address, sealedObligationPost({ rollupId, epochKey, index: 0, obligation: o1 }));
  add(op.address, post(KIND.statement, signedBody(lying, sign(op.pqc.secretKey, lying))));
  add(op.address, post(KIND.statement, signedBody(honest.bytes, sign(op.pqc.secretKey, honest.bytes))));
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, pqcKey: async (a) => keysOf.get(a), reader: { address: A.address, keys: A.seal } }, entries);
  const e = r.epochs.get(1n)!;
  assert.equal(e.matches, false);
  assert.ok(e.equivocation);
  assert.equal(bytesToHex(e.agreed!.hash), bytesToHex(statementHash(honest.bytes)));
});

test("replay: posts not from the operator cannot open epochs or inject obligations", async () => {
  const op = party(10), wt = party(11), A = party(1), B = party(2), evil = party(66);
  const keysOf = new Map([op, wt, A, B, evil].map((p) => [p.address, p.pqc.publicKey]));
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 10n, members: [A, B, evil].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const ob = encodeOpening(opening);
  const entries: InboxEntry[] = [{ seq: 0n, height: 1n, poster: evil.address, payload: post(KIND.open, signedBody(ob, sign(evil.pqc.secretKey, ob))) }];
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, pqcKey: async (a) => keysOf.get(a) }, entries);
  assert.equal(r.epochs.size, 0);
});

test("replay: a debtor posts its own sealed obligation; another member or an outsider cannot post one for it", async () => {
  const op = party(10), wt = party(11), A = party(1), B = party(2), C = party(3), evil = party(66);
  const keysOf = new Map([op, wt, A, B, C, evil].map((p) => [p.address, p.pqc.publicKey]));
  const epochKey = { epoch: 3n, key: new Uint8Array(32).fill(7) };
  const opening = { chainId, rollupId, epoch: 3n, settleBy: 10n, members: [A, B, C].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const ob = encodeOpening(opening);
  const ab = signObligation({ chainId, rollupId, epoch: 3n, seq: 1n, debtor: A.address, creditor: B.address, amount: 100n, memo: "" }, A.pqc.secretKey);
  const bc = signObligation({ chainId, rollupId, epoch: 3n, seq: 1n, debtor: B.address, creditor: C.address, amount: 40n, memo: "" }, B.pqc.secretKey);
  const ca = signObligation({ chainId, rollupId, epoch: 3n, seq: 1n, debtor: C.address, creditor: A.address, amount: 25n, memo: "" }, C.pqc.secretKey);
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(ob, sign(op.pqc.secretKey, ob))));
  for (const p of [A, B, C]) add(op.address, epochKeyPost({ chainId, rollupId, epochKey, member: p.address, recipient: recipientOf(p.seal) }));
  add(A.address, sealedObligationPost({ rollupId, epochKey, index: 0, obligation: ab })); // A posts its own: counts
  add(C.address, sealedObligationPost({ rollupId, epochKey, index: 1, obligation: bc })); // C posts B's: ignored
  add(evil.address, sealedObligationPost({ rollupId, epochKey, index: 2, obligation: ca })); // not a member: ignored
  add(op.address, sealedObligationPost({ rollupId, epochKey, index: 3, obligation: ca })); // relayed: still counts
  // The operator's statement leaves out A's obligation, which A posted itself.
  const omitting = buildStatement({ chainId, rollupId, opening, obligations: [ca] });
  add(op.address, post(KIND.statement, signedBody(omitting.bytes, sign(op.pqc.secretKey, omitting.bytes))));
  const asB = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, pqcKey: async (a) => keysOf.get(a), reader: { address: B.address, keys: B.seal } }, entries);
  const e = asB.epochs.get(3n)!;
  assert.deepEqual(e.obligations.map((o) => [o.poster, o.obligation.debtor, o.status]), [[A.address, A.address, "valid"], [op.address, C.address, "valid"]]);
  assert.equal(e.expected!.statement.count, 2);
  // The statement that omits A's self-posted obligation is not the one B recomputes: B will not co-sign it.
  assert.equal(e.matches, false);
  assert.equal(e.agreed, undefined);
  // Without the key, anyone sees which epoch each sealed post belongs to and who posted it, not what it says.
  const outside = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, pqcKey: async (a) => keysOf.get(a) }, entries);
  assert.equal(outside.epochs.get(3n)!.unreadableSealed.length, 3); // A's, C's (a member, unreadable) and the operator's
  assert.equal(sealedPostEpoch(parsePost(entries[4].payload)!.body), 3n);
});

test("replay: attestations count from every listed watchtower and from no one else", async () => {
  const op = party(10), w1 = party(11), w2 = party(12), outsider = party(13);
  const keysOf = new Map([op, w1, w2, outsider].map((p) => [p.address, p.pqc.publicKey]));
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 10n, members: [party(1), party(2)].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const ob = encodeOpening(opening);
  const st = buildStatement({ chainId, rollupId, opening, obligations: [] });
  const paid = encodePaid({ statementHash: statementHash(st.bytes), index: 0, batchIndex: 1n });
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(ob, sign(op.pqc.secretKey, ob))));
  add(op.address, post(KIND.statement, signedBody(st.bytes, sign(op.pqc.secretKey, st.bytes))));
  for (const w of [w1, w2, outsider]) add(w.address, post(KIND.paid, signedBody(paid, sign(w.pqc.secretKey, paid))));
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: w1.address, watchtowers: [w1.address, w2.address], pqcKey: async (a) => keysOf.get(a) }, entries);
  const e = r.epochs.get(1n)!;
  assert.deepEqual(e.paid.map((p) => [p.by, p.valid]), [[w1.address, true], [w2.address, true]]);
});


test("an opening that lists a member twice is void, and a second opening is flagged", async () => {
  const op = party(10), wt = party(11), A = party(1), B = party(2);
  const keysOf = new Map([op, wt, A, B].map((p) => [p.address, p.pqc.publicKey]));
  const dup = { chainId, rollupId, epoch: 1n, settleBy: 10n, members: [A, B, B].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const good = { chainId, rollupId, epoch: 2n, settleBy: 10n, members: [A, B].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const again = { ...good, settleBy: 99n };
  assert.throws(() => decodeOpening(encodeOpening(dup)), /twice/);
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  for (const o of [dup, good, again]) {
    const b = encodeOpening(o);
    add(op.address, post(KIND.open, signedBody(b, sign(op.pqc.secretKey, b))));
  }
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, pqcKey: async (a) => keysOf.get(a) }, entries);
  assert.equal(r.epochs.get(1n)!.opening, undefined);
  assert.equal(r.epochs.get(1n)!.rejectedOpening, true);
  assert.equal(r.epochs.get(2n)!.opening!.settleBy, 10n);
  assert.equal(r.epochs.get(2n)!.duplicateOpening, true);
});

test("amounts are capped: an oversized obligation cannot be signed, and one that is posted counts as overflow", async () => {
  const op = party(10), wt = party(11), A = party(1), B = party(2);
  const keysOf = new Map([op, wt, A, B].map((p) => [p.address, p.pqc.publicKey]));
  const base = { chainId, rollupId, epoch: 1n, debtor: A.address, creditor: B.address, memo: "" };
  assert.throws(() => signObligation({ ...base, seq: 1n, amount: MAX_OBLIGATION_UQOR + 1n }, A.pqc.secretKey), /MAX_OBLIGATION/);
  // A hand-made obligation of 2^63 uqor (what a malicious member could sign without the client check).
  const huge = (seq: bigint) => {
    const body = concat(new TextEncoder().encode("SETOFF/v1/oblig"), str8(chainId), str8(rollupId), u64(1n), u64(seq), addr(A.address), addr(B.address), u64(2n ** 63n), str8(""));
    return decodeObligation(concat(body, sign(A.pqc.secretKey, body)));
  };
  const small = signObligation({ ...base, seq: 3n, amount: 5n }, A.pqc.secretKey);
  const opening = { chainId, rollupId, epoch: 1n, settleBy: 10n, members: [A, B].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const ob = encodeOpening(opening);
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(5) };
  const entries: InboxEntry[] = [];
  const add = (poster: string, payload: Uint8Array) => entries.push({ seq: BigInt(entries.length), height: 1n, poster, payload });
  add(op.address, post(KIND.open, signedBody(ob, sign(op.pqc.secretKey, ob))));
  add(op.address, epochKeyPost({ chainId, rollupId, epochKey, member: A.address, recipient: recipientOf(A.seal) }));
  for (const [i, o] of [huge(1n), huge(2n), small].entries()) add(op.address, sealedObligationPost({ rollupId, epochKey, index: i, obligation: o }));
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, pqcKey: async (a) => keysOf.get(a), reader: { address: A.address, keys: A.seal } }, entries);
  const e = r.epochs.get(1n)!;
  assert.deepEqual(e.obligations.map((o) => o.status), ["overflow", "overflow", "valid"]);
  assert.equal(e.expected!.statement.payments[0].amount, 5n);
});

test("selective disclosure: one obligation proven part of the co-signed statement, the others stay hidden", async () => {
  const { buildStatement, makeDisclosure, verifyDisclosure } = await import("../src/index.ts");
  const op = party(10), A = party(1), B = party(2), C = party(3);
  const opening = { chainId, rollupId, epoch: 3n, settleBy: 2_000_000_000n, members: [A, B, C].map((p) => ({ member: p.address, accountId: p.accountId })) };
  const obls = [
    signObligation({ chainId, rollupId, epoch: 3n, seq: 1n, debtor: A.address, creditor: B.address, amount: 100n, memo: "card top-ups" }, A.pqc.secretKey),
    signObligation({ chainId, rollupId, epoch: 3n, seq: 1n, debtor: B.address, creditor: C.address, amount: 60n, memo: "payouts" }, B.pqc.secretKey),
    signObligation({ chainId, rollupId, epoch: 3n, seq: 1n, debtor: C.address, creditor: A.address, amount: 30n, memo: "fees" }, C.pqc.secretKey),
  ];
  const { statement, bytes } = buildStatement({ chainId, rollupId, opening, obligations: obls });
  const st = { bytes, sig: sign(op.pqc.secretKey, bytes), statement };
  const keys = { operator: op.pqc.publicKey, debtor: (a: string) => [A, B, C].find((p) => p.address === a)?.pqc.publicKey };
  const d = makeDisclosure({ statement: st, obligations: obls, index: 1 });
  const ok = verifyDisclosure(d, keys);
  assert.ok(ok.valid, JSON.stringify(ok.checks));
  assert.equal(ok.obligation?.memo, "payouts");
  // The bundle carries no other obligation: only their hashes.
  assert.ok(!JSON.stringify(d).includes(bytesToHex(obls[0].bytes)) && !JSON.stringify(d).includes(bytesToHex(obls[2].bytes)));
  // Swap in another obligation, change a leaf, or claim another position: each fails.
  assert.equal(verifyDisclosure({ ...d, obligation: bytesToHex(obls[2].bytes) }, keys).checks.leafMatches, false);
  const leaves = [...d.leaves]; leaves[0] = leaves[0].replace(/^./, (c) => (c === "0" ? "1" : "0"));
  assert.equal(verifyDisclosure({ ...d, leaves }, keys).checks.commitmentMatches, false);
  assert.equal(verifyDisclosure({ ...d, index: 0 }, keys).valid, false);
  assert.equal(verifyDisclosure({ ...d, operatorSig: bytesToHex(sign(A.pqc.secretKey, bytes)) }, keys).checks.operatorSignature, false);
});

test("seal cards: a member's signed X25519 key makes its epoch-key envelope hybrid; a forged card is ignored", async () => {
  const { encodeCard, decodeCard, openEpochKeyPost, parseEpochKeyBody, replay } = await import("../src/index.ts");
  const { sha3_256 } = await import("@noble/hashes/sha3");
  const op = party(10), m = party(11), mallory = party(12);
  const card = { chainId, rollupId, member: m.address, x25519: m.seal.x25519PublicKey, mlkemSha3: sha3_256(m.seal.mlkemPublicKey) };
  assert.deepEqual(decodeCard(encodeCard(card)), card);
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(5) };
  const mlkemOnly = epochKeyPost({ chainId, rollupId, epochKey, member: m.address, recipient: { mlkemPublicKey: m.seal.mlkemPublicKey } });
  const hybrid = epochKeyPost({ chainId, rollupId, epochKey, member: m.address, recipient: recipientOf(m.seal) });
  assert.equal(hybrid.length - mlkemOnly.length, 32, "hybrid adds the X25519 ephemeral key");
  assert.deepEqual(openEpochKeyPost({ chainId, rollupId, body: parsePost(hybrid)!.body, keys: m.seal }).key, epochKey.key);
  // In the inbox: the member's own card counts; a card for the member signed by someone else does not.
  const keys = new Map([op, m, mallory].map((p) => [p.address, p.pqc.publicKey]));
  const msg = encodeCard(card);
  const forgedMsg = encodeCard({ ...card, x25519: mallory.seal.x25519PublicKey });
  const entries = [
    { seq: 1n, height: 1n, poster: m.address, payload: post(KIND.card, signedBody(forgedMsg, sign(mallory.pqc.secretKey, forgedMsg))) },
    { seq: 2n, height: 2n, poster: mallory.address, payload: post(KIND.card, signedBody(msg, sign(m.pqc.secretKey, msg))) },
  ];
  const r1 = await replay({ chainId, rollupId, operator: op.address, watchtower: op.address, pqcKey: async (a: string) => keys.get(a) }, entries);
  assert.equal(r1.cards.size, 0, "neither a forged signature nor a card posted by someone else counts");
  const r2 = await replay({ chainId, rollupId, operator: op.address, watchtower: op.address, pqcKey: async (a: string) => keys.get(a) }, [{ seq: 3n, height: 3n, poster: m.address, payload: post(KIND.card, signedBody(msg, sign(m.pqc.secretKey, msg))) }]);
  assert.deepEqual(r2.cards.get(m.address)?.card.x25519, m.seal.x25519PublicKey);
  void parseEpochKeyBody;
});

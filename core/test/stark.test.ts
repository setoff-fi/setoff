import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildStatement, bytesToHex, checkStarkJournal, decodeObligation, decodeOpening, decodeStarkJournal, encodeStarkInput,
  encodeStarkJournal, hexToBytes, sha256, starkKeysHash, starkParties, verifyObligation, STARK_FLAG_COMMITMENT, STARK_FLAG_SIGNATURES,
} from "../src/index.ts";

// The same vector the Rust relation is tested against (prover/netting/tests/relation.rs).
const v = JSON.parse(readFileSync(new URL("./vectors/stark.json", import.meta.url), "utf8"));
const h = hexToBytes;

test("stark vector: core rebuilds the statement, the input and the journal", () => {
  const opening = decodeOpening(h(v.opening));
  const obligations = v.obligations.map((o: string) => decodeObligation(h(o)));
  const keys = v.keys.map(h);
  assert.deepEqual(starkParties(opening), v.parties);
  obligations.forEach((o: ReturnType<typeof decodeObligation>) => assert.ok(verifyObligation(o, keys[v.parties.indexOf(o.debtor)])));
  const { bytes } = buildStatement({ chainId: opening.chainId, rollupId: opening.rollupId, opening, obligations });
  assert.equal(bytesToHex(bytes), v.statement);
  const input = encodeStarkInput({ opening: h(v.opening), statement: bytes, obligations: obligations.map((o: { bytes: Uint8Array }) => o.bytes), keys, salt: h(v.salt) });
  assert.equal(bytesToHex(input), v.input);
  const j = decodeStarkJournal(h(v.journal));
  assert.equal(j.flags, STARK_FLAG_SIGNATURES | STARK_FLAG_COMMITMENT);
  assert.equal(bytesToHex(j.commitment), v.commitment);
  assert.equal(bytesToHex(encodeStarkJournal(j)), v.journal);
  assert.deepEqual(j.statementHash, sha256(bytes));
  assert.deepEqual(j.keysHash, starkKeysHash(v.parties, keys));
});

test("stark journal is checked against the public opening, statement and keys", () => {
  const j = decodeStarkJournal(h(v.journal));
  const pub = { opening: h(v.opening), statement: h(v.statement), parties: v.parties, keys: v.keys.map(h) };
  assert.equal(checkStarkJournal(j, pub).ok, true);
  // Another statement (here: one that overstates a payment), another opening, other keys, no signature flag: refused.
  assert.equal(checkStarkJournal(j, { ...pub, statement: h(v.lyingStatement) }).ok, false);
  assert.equal(checkStarkJournal(j, { ...pub, opening: h(v.opening).slice(0, -1) }).ok, false);
  assert.equal(checkStarkJournal(j, { ...pub, keys: [...pub.keys].reverse() }).ok, false);
  // Clearing the signature flag without clearing the keys hash is refused; a receipt without keys is valid but says so.
  assert.equal(checkStarkJournal({ ...j, flags: 0 }, pub).ok, false);
  const noSigs = checkStarkJournal({ ...j, flags: 2, keysHash: sha256(new Uint8Array()) }, pub);
  assert.equal(noSigs.ok, true);
  assert.equal(noSigs.signatures, false);
  assert.equal(checkStarkJournal(j, pub).signatures, true);
  assert.throws(() => decodeStarkJournal(h(v.journal).slice(0, -1)));
});

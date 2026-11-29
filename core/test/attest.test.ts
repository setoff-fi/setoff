// WatchtowerBond attestations: the bytes a bonded watcher signs, the same layout WatchtowerBond.attestMessage builds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair } from "@qorechain/sdk";
import {
  ATTEST_TAG, KIND, VERDICT, attestMessage, bytesToHex, concat, decodeAttestMessage, isEquivocation, parsePost, post, signAttestation,
  signedBody, splitSigned, unbondMessage, verify,
} from "../src/index.ts";

const base = { chainId: "qorechain-diana", rollupId: "setoff-1", batchIndex: 0x0102n, stateRoot: Uint8Array.of(0xaa, 0xbb), verdict: VERDICT.wrong };
const hex = (s: string) => Buffer.from(s).toString("hex");

test("attestation message: the vector of contracts/test/WatchtowerBond.t.sol test_attestMessageVector", () => {
  const m = attestMessage(base);
  assert.equal(bytesToHex(m), bytesToHex(ATTEST_TAG) + "0f" + hex("qorechain-diana") + "08" + hex("setoff-1") + "0000000000000102" + "02aabb" + "02");
  assert.equal(new TextDecoder().decode(m.subarray(0, 16)), "SETOFF/v1/attest");
});

test("attestation message round-trips and is decoded strictly", () => {
  const m = attestMessage({ ...base, stateRoot: new Uint8Array(32).fill(7), verdict: VERDICT.honest });
  const d = decodeAttestMessage(m);
  assert.equal(d.chainId, "qorechain-diana");
  assert.equal(d.rollupId, "setoff-1");
  assert.equal(d.batchIndex, 0x0102n);
  assert.deepEqual(d.stateRoot, new Uint8Array(32).fill(7));
  assert.equal(d.verdict, VERDICT.honest);
  assert.throws(() => decodeAttestMessage(m.subarray(0, m.length - 1)));
  assert.throws(() => decodeAttestMessage(concat(m, Uint8Array.of(0))));
  const bad = m.slice();
  bad[bad.length - 1] = 3;
  assert.throws(() => decodeAttestMessage(bad));
  assert.throws(() => attestMessage({ ...base, verdict: 0 as never }));
});

test("signed attestation verifies under the watcher's key only; posted as kind 13", () => {
  const k = generatePqcKeypair();
  const other = generatePqcKeypair();
  const { message, signature } = signAttestation(base, k.secretKey);
  assert.ok(verify(k.publicKey, message, signature));
  assert.ok(!verify(other.publicKey, message, signature));
  const p = parsePost(post(KIND.attest, signedBody(message, signature)))!;
  assert.equal(p.kind, 13);
  assert.deepEqual(splitSigned(p.body).message, message);
});

test("equivocation: same batch, different root or verdict", () => {
  assert.ok(isEquivocation(base, { ...base, verdict: VERDICT.honest }));
  assert.ok(isEquivocation(base, { ...base, stateRoot: Uint8Array.of(1) }));
  assert.ok(!isEquivocation(base, { ...base }));
  assert.ok(!isEquivocation(base, { ...base, batchIndex: 9n, verdict: VERDICT.honest }));
  assert.ok(!isEquivocation(base, { ...base, rollupId: "other", verdict: VERDICT.honest }));
});

test("unbond message: the layout of WatchtowerBond.unbondMessage", () => {
  const amount = 7n * 10n ** 18n;
  const m = unbondMessage({ chainId: "qorechain-diana", bondContract: "0x" + "11".repeat(20), watcher: "0x" + "22".repeat(20), amountWei: amount, nonce: 3n });
  assert.equal(
    bytesToHex(m),
    hex("SETOFF/v1/unbond") + "0f" + hex("qorechain-diana") + "11".repeat(20) + "22".repeat(20) + amount.toString(16).padStart(64, "0") + "0000000000000003",
  );
});

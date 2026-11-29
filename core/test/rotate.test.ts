// Key re-pinning (docs/PROTOCOL.md §3.14): the rotation message MemberKeys checks, signed by the OLD ML-DSA-87 key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePqcKeypair } from "@qorechain/sdk";
import { keccak_256 } from "@noble/hashes/sha3";
import {
  addr, bytesToHex, concat, decodeRotateMessage, keyHash, rotateMessage, signRotation, verify, ROTATE_MESSAGE_LEN, ROTATE_TAG,
} from "../src/index.ts";

const COURT = "0x5110226596f0365961902737a0cd34f43e4176d5";
const MEMBER = "qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts";
const h = (n: number) => keccak_256(Uint8Array.of(n));

test("rotation message: exact 128 bytes, the layout MemberKeys.rotateMessage builds", () => {
  const m = rotateMessage({ court: COURT, member: MEMBER, oldKeyHash: h(1), newKeyHash: h(2), effectiveEpoch: 0x0102n });
  assert.equal(m.length, ROTATE_MESSAGE_LEN);
  assert.deepEqual(m, concat(ROTATE_TAG, addr(COURT), addr(MEMBER), h(1), h(2), Uint8Array.of(0, 0, 0, 0, 0, 0, 1, 2)));
  assert.equal(new TextDecoder().decode(m.subarray(0, 16)), "SETOFF/v1/rotate");
  // The same vector as contracts/test/MemberKeys.t.sol test_rotateMessageVector.
  assert.equal(
    bytesToHex(rotateMessage({ court: "0x0000000000000000000000000000000000000011", member: "0x0000000000000000000000000000000000000022", oldKeyHash: new Uint8Array(32).fill(3), newKeyHash: new Uint8Array(32).fill(4), effectiveEpoch: 5n })),
    "5345544f46462f76312f726f74617465" + "00".repeat(19) + "11" + "00".repeat(19) + "22" + "03".repeat(32) + "04".repeat(32) + "0000000000000005",
  );
});

test("rotation message round-trips and is decoded strictly", () => {
  const m = rotateMessage({ court: COURT, member: MEMBER, oldKeyHash: h(1), newKeyHash: h(2), effectiveEpoch: 42n });
  const d = decodeRotateMessage(m);
  assert.deepEqual(d.court, addr(COURT));
  assert.deepEqual(d.member, addr(MEMBER));
  assert.deepEqual(d.oldKeyHash, h(1));
  assert.deepEqual(d.newKeyHash, h(2));
  assert.equal(d.effectiveEpoch, 42n);
  assert.throws(() => decodeRotateMessage(m.subarray(0, 127)));
  assert.throws(() => decodeRotateMessage(concat(m, Uint8Array.of(0))));
  const bad = m.slice();
  bad[0] ^= 1;
  assert.throws(() => decodeRotateMessage(bad));
});

test("rotation message refuses a non-rotation, epoch 0 and short hashes", () => {
  assert.throws(() => rotateMessage({ court: COURT, member: MEMBER, oldKeyHash: h(1), newKeyHash: h(1), effectiveEpoch: 1n }));
  assert.throws(() => rotateMessage({ court: COURT, member: MEMBER, oldKeyHash: h(1), newKeyHash: h(2), effectiveEpoch: 0n }));
  assert.throws(() => rotateMessage({ court: COURT, member: MEMBER, oldKeyHash: h(1).subarray(0, 31), newKeyHash: h(2), effectiveEpoch: 1n }));
});

test("keyHash is keccak256 of the 2,592-byte ML-DSA-87 key (what the courts pin)", () => {
  const k = generatePqcKeypair();
  assert.deepEqual(keyHash(k.publicKey), keccak_256(k.publicKey));
  assert.throws(() => keyHash(k.publicKey.subarray(1)));
});

test("signRotation: the OLD key signs; the new key's signature does not verify under the old key", () => {
  const oldK = generatePqcKeypair();
  const newK = generatePqcKeypair();
  const { message, signature } = signRotation({
    court: COURT, member: MEMBER, oldPublicKey: oldK.publicKey, oldSecretKey: oldK.secretKey, newPublicKey: newK.publicKey, effectiveEpoch: 20n,
  });
  assert.equal(signature.length, 4627);
  assert.ok(verify(oldK.publicKey, message, signature));
  assert.ok(!verify(newK.publicKey, message, signature));
  const d = decodeRotateMessage(message);
  assert.deepEqual(d.oldKeyHash, keyHash(oldK.publicKey));
  assert.deepEqual(d.newKeyHash, keyHash(newK.publicKey));
  // A signature by the new key over the same message (the refused case on chain) is not the old key's.
  const forged = signRotation({
    court: COURT, member: MEMBER, oldPublicKey: oldK.publicKey, oldSecretKey: newK.secretKey, newPublicKey: newK.publicKey, effectiveEpoch: 20n,
  });
  assert.deepEqual(forged.message, message);
  assert.ok(!verify(oldK.publicKey, message, forged.signature));
});

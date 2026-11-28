import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EMPTY_INBOX_ACC, inboxRangeHash, qledgerAccumulate } from "@qorechain/rdk";
import { bytesToHex } from "@setoff/core";
import { decodeArchive, encodeArchive, verifyArchive, type BatchRange } from "../src/archive.ts";

const env = { chainId: "qorechain-diana", rollupId: "setoff-1" };
const archived = decodeArchive(readFileSync(new URL("../../evidence/inbox/setoff-1.jsonl", import.meta.url), "utf8"));

// Commitments as the chain would hold them for the first 20 entries (batch 0 of setoff-1 covers inbox 0..20).
function commitments(entries = archived.slice(0, 20)) {
  const acc = qledgerAccumulate({ ...env, from: 0, accFrom: EMPTY_INBOX_ACC, entries });
  const batch: BatchRange = { batchIndex: 0, inboxStart: 0, inboxEnd: entries.length, dataHash: bytesToHex(inboxRangeHash({ ...env, from: 0, to: entries.length, accFrom: EMPTY_INBOX_ACC, accTo: acc })) };
  return { batch, head: { sequence: entries.length, acc: bytesToHex(acc) } };
}

test("the committed archive round-trips and matches the recorded batch 0 data hash", () => {
  assert.equal(decodeArchive(encodeArchive(archived)).length, archived.length);
  const { batch, head } = commitments();
  assert.equal(batch.dataHash, "91ddaf616492fb8d4407c9bba6d43a0e4a84618ff05406c732fe1d38c317095f"); // batch 0 on chain
  assert.deepEqual(verifyArchive(env, archived.slice(0, 20), [batch], head), { batches: 1, head: true });
});

test("a tampered archive line fails the accumulator check", () => {
  const { batch, head } = commitments();
  const tampered = archived.slice(0, 20).map((e) => ({ ...e }));
  const p = tampered[7].payload.slice();
  p[p.length - 1] ^= 1;
  tampered[7] = { ...tampered[7], payload: p };
  assert.throws(() => verifyArchive(env, tampered, [batch], head), /does not match/);
  const reposted = archived.slice(0, 20).map((e, i) => (i === 3 ? { ...e, poster: archived[0].poster === e.poster ? "qor1someoneelse" : archived[0].poster } : e));
  assert.throws(() => verifyArchive(env, reposted, [batch], head), /does not match/);
});

test("lines out of order are refused", () => {
  const lines = encodeArchive(archived.slice(0, 3)).trim().split("\n");
  assert.throws(() => decodeArchive([lines[1], lines[0], lines[2]].join("\n")), /sequence/);
});

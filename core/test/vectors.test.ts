import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeStatement, encodeStatement, decodePaid, encodePaid, bytesToHex, hexToBytes } from "../src/index.ts";

// The vectors the Solidity codec is tested against (contracts/test/Vectors.t.sol) must still be what core produces.
const v = JSON.parse(readFileSync(new URL("./vectors/protocol.json", import.meta.url), "utf8"));

test("shared vectors: statement and payment attestation round-trip in core", () => {
  const s = decodeStatement(hexToBytes(v.statement));
  assert.equal(s.epoch, BigInt(v.epoch));
  assert.equal(s.payments[1].amount, BigInt(v.payment1.amount));
  assert.equal("0x" + bytesToHex(encodeStatement(s)), v.statement);
  assert.equal("0x" + bytesToHex(encodePaid(decodePaid(hexToBytes(v.paid)))), v.paid);
});

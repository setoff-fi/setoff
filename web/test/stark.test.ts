import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decodeOpening, hexToBytes, sha256, type EpochView } from "@setoff/core";
import { checkAgainstChain } from "../src/stark.ts";

// The shared vector of core and the Rust relation (core/test/vectors/stark.json).
const v = JSON.parse(readFileSync(new URL("../../core/test/vectors/stark.json", import.meta.url), "utf8"));

function epochs(statement: Uint8Array, validSig = true): Map<bigint, EpochView> {
  const view = {
    epoch: 7n, opening: decodeOpening(hexToBytes(v.opening)), proofs: [],
    statements: [{ seq: 1n, statement: {}, bytes: statement, hash: sha256(statement), sig: new Uint8Array(), validSig }],
  } as unknown as EpochView;
  return new Map([[7n, view]]);
}
const keyOf = async (a: string) => hexToBytes(v.keys[v.parties.indexOf(a)]);

describe("netting STARK journal against the outsider replay", () => {
  it("accepts the journal of the operator's signed statement", async () => {
    const { check } = await checkAgainstChain(v.journal, epochs(hexToBytes(v.statement)), keyOf);
    expect(check.ok).toBe(true);
    expect(check.signatures).toBe(true);
  });
  it("refuses it when the statement on chain is another one, or not signed by the operator", async () => {
    expect((await checkAgainstChain(v.journal, epochs(hexToBytes(v.lyingStatement)), keyOf)).check.ok).toBe(false);
    expect((await checkAgainstChain(v.journal, epochs(hexToBytes(v.statement), false), keyOf)).check.ok).toBe(false);
  });
  it("refuses it when the registered keys differ from the ones the proof checked", async () => {
    const other = async (a: string) => hexToBytes(v.keys[(v.parties.indexOf(a) + 1) % v.keys.length]);
    expect((await checkAgainstChain(v.journal, epochs(hexToBytes(v.statement)), other)).check.ok).toBe(false);
  });
});

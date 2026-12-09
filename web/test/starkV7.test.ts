// NettingVerifierV7 (court v12): V6's proof verified over a `begin` transaction (V6's proveStaged arguments) and `queries`
// transactions. The page checks the proof with the begin calldata and the staged words, under v6's parameters, bound to
// the verifier's own address (the committed v6 vectors are bound to 0x7e57…0006, where the Foundry tests also put V7).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { encodeFunctionData, keccak256, toEventSelector, toFunctionSelector, type AbiEvent, type AbiFunction, type Hex } from "viem";
import { generatePqcKeypair } from "@qorechain/sdk";
import { hexToBytes, sha256, sign } from "@setoff/core";
import { cosign6Message } from "@setoff/core/stark";
import { nettingVerifierV7Abi } from "../../ops/src/abi/NettingVerifierV7.ts";
import { ABI, TOPIC, assembleStaged, decodeProveCall, decodeQueriesCall, type RawLog, type RawTx } from "../src/stark-chain.ts";
import { checksFor, runChecks, type ProofCase } from "../src/stark-verify.ts";
import { recordedStrip, type ProofRecord } from "../src/landing.ts";

const vec = (f: string) => JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${f}`, import.meta.url), "utf8"));
const small = vec("stark-v6-small.json");
const COURT = "0x5110226596f0365961902737a0cd34f43e4176d5";
const VERIFIER = "0x7e57000000000000000000000000000000000006";
const IMAGE = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e");
const RELAYER = "0x00000000000000000000000000000000000000aa";
const ID = `0x${"0".repeat(63)}9` as Hex;

const args = (v = small) => [
  v.statement, v.members, (v.nets as string[]).map(BigInt), [BigInt(v.commitment), BigInt(v.commitment1)], "0x01", new Array(8).fill("0x"),
  (v.roots as string[]).map((r) => BigInt(r)), ID,
];

describe("v7 on chain: calldata, events", () => {
  it("decodes begin as V6's proveStaged, and beginFrom with its uploader", () => {
    const b = decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "begin", args: args() as never }));
    const p = decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "proveStaged", args: args() as never }));
    expect({ ...b, via: "proveStaged" }).toEqual(p);
    expect(b).toMatchObject({ via: "begin", version: 6, id: ID });
    const f = decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "beginFrom", args: [RELAYER, ...args()] as never }));
    expect(f).toMatchObject({ via: "beginFrom", uploader: RELAYER, commitment1: BigInt(small.commitment1) });
  });
  it("decodes queries and queriesFrom (the session: uploader, id, range)", () => {
    const sender = "0x00000000000000000000000000000000000000BB";
    expect(decodeQueriesCall(encodeFunctionData({ abi: ABI, functionName: "queries", args: [ID, 60n, 120n] }), sender)).toEqual({ uploader: sender.toLowerCase(), id: ID, from: 60, to: 120 });
    expect(decodeQueriesCall(encodeFunctionData({ abi: ABI, functionName: "queriesFrom", args: [RELAYER, ID, 0n, 60n] }), sender)).toEqual({ uploader: RELAYER, id: ID, from: 0, to: 60 });
    expect(() => decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "queries", args: [ID, 0n, 1n] }))).toThrow(/not a prove call/);
  });
  it("uses the contract's selectors and event topics (ops/src/abi/NettingVerifierV7.ts)", () => {
    const ours = (ABI as readonly AbiFunction[]).filter((x) => x.type === "function").map((x) => toFunctionSelector(x));
    for (const name of ["begin", "beginFrom", "queries", "queriesFrom", "stage"]) {
      const f = nettingVerifierV7Abi.find((x) => x.type === "function" && x.name === name) as unknown as AbiFunction;
      expect(ours).toContain(toFunctionSelector(f));
    }
    const ev = (name: string) => toEventSelector(nettingVerifierV7Abi.find((x) => x.type === "event" && x.name === name) as unknown as AbiEvent);
    expect(TOPIC.provenV6).toBe(ev("NettingProven"));
    expect(TOPIC.staged).toBe(ev("ProofStaged"));
    expect(TOPIC.begun).toBe(ev("VerificationBegun"));
    expect(TOPIC.queries).toBe(ev("QueriesVerified"));
  });
  it("rebuilds the proof from the stage transactions before a begin (or another uploader's, for beginFrom)", () => {
    const words = (small.proof as string[]).map((w) => BigInt(w));
    const hx = (i: number) => `0x${i.toString(16).padStart(64, "0")}` as Hex;
    const tx = (input: Hex, from: string, i: number): RawTx => ({ from, to: VERIFIER, input, blockNumber: hx(100 + i), transactionIndex: "0x0", hash: hx(i + 1) });
    const stages = [] as { log: RawLog; tx: RawTx }[];
    for (let i = 0, k = 0; i < words.length; i += 1534, k++) {
      const part = words.slice(i, i + 1534);
      const t = tx(encodeFunctionData({ abi: ABI, functionName: "stage", args: [ID, part] }), RELAYER, k);
      stages.push({ tx: t, log: { address: VERIFIER, topics: [TOPIC.staged, `0x${"0".repeat(24)}${RELAYER.slice(2)}`, ID], data: hx(i + part.length), blockNumber: t.blockNumber, transactionHash: t.hash, transactionIndex: "0x0", logIndex: "0x0" } });
    }
    const beginTx = tx(encodeFunctionData({ abi: ABI, functionName: "begin", args: args() as never }), RELAYER, 99);
    const r = assembleStaged({ tx: beginTx, call: decodeProveCall(beginTx.input), verifier: VERIFIER, proofWords: 31030 }, stages);
    expect(r.words).toEqual(words);
    const other = tx(encodeFunctionData({ abi: ABI, functionName: "beginFrom", args: [RELAYER, ...args()] as never }), "0x00000000000000000000000000000000000000cc", 99);
    expect(assembleStaged({ tx: other, call: decodeProveCall(other.input), verifier: VERIFIER, proofWords: 31030 }, stages).slot.uploader).toBe(RELAYER);
  });
});

describe("v7 in the browser verifier: v6's checks on the begin calldata", () => {
  it("accepts the v6 vector as a v7 case, every v6 check in order", () => {
    const op = generatePqcKeypair();
    const k8 = Array.from({ length: 8 }, () => generatePqcKeypair());
    const statement = hexToBytes(small.statement);
    const members = (small.members as string[]).map(hexToBytes);
    const commitment = BigInt(small.commitment), commitment1 = BigInt(small.commitment1);
    const roots = (small.roots as string[]).map((r) => BigInt(r));
    const msg = cosign6Message(hexToBytes(COURT.slice(2)), sha256(statement), [commitment, commitment1], members, roots, IMAGE);
    const c: ProofCase = {
      version: 7, statement, members, nets: (small.nets as string[]).map(BigInt), commitment, commitment1, roots,
      operatorSignature: sign(op.secretKey, statement),
      memberSigs: members.map((m, i) => (m.every((b) => b === 0) ? new Uint8Array() : sign(k8[i].secretKey, msg))),
      words: (small.proof as string[]).map((w) => BigInt(w)), scope: { chainId: "qorechain-diana", rollupId: "setoff-1" }, imageId: IMAGE, court: COURT,
      operatorKey: op.publicKey, operatorKeyHash: keccak256(op.publicKey), memberKeys: k8.map((k) => k.publicKey), memberKeyHashes: k8.map((k) => keccak256(k.publicKey)),
      verifier: VERIFIER, evmChainId: 31337n,
    };
    const passed: string[] = [];
    expect(runChecks(c, (e) => e.kind === "pass" && passed.push(e.id))).toMatchObject({ ok: true });
    expect(passed).toEqual(checksFor(6).map((x) => x.id));
    expect(checksFor(7).map((x) => x.id)).toEqual(checksFor(6).map((x) => x.id));
    // bound to the verifier's address: another one refuses
    expect(runChecks({ ...c, verifier: "0x7e57000000000000000000000000000000000007" })).toMatchObject({ ok: false, failedAt: "constraints" });
  });
});

describe("the landing strip for a proof verified over several transactions", () => {
  it("shows the largest transaction's gas and the total, not one transaction of the sum", () => {
    const base = { epoch: 113, count: 12, verifier: VERIFIER, verifyTx: "0xbb", verifyBlock: "500" };
    const s = recordedStrip([{ ...base, verifyGas: "27000000", verifyTxs: ["0xaa", "0xab", "0xbb"], verifyGasMax: "10300000" } as ProofRecord]);
    expect(s.latest).toMatchObject({ tx: "0xbb", gas: 10_300_000n, split: { txs: 3, maxGas: 10_300_000n, totalGas: 27_000_000n } });
    expect(recordedStrip([{ ...base, verifyGas: "25319401" }]).latest.split).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { encodeFunctionData, keccak256, type Hex } from "viem";
import { generatePqcKeypair } from "@qorechain/sdk";
import { cosign2Message, cosign3Message, decodeStatement, hexToBytes, leafMessage, sha256, sign } from "@setoff/core";
import { netproofMessage } from "@setoff/core/stark";
import { ABI, TOPIC, assembleStaged, decodeProveCall, probeStagingKey, type RawLog, type RawTx, type StageInput } from "../src/stark-chain.ts";
import { CHECKS, flipOneByte, runChecks, type CheckEvent, type CheckId, type ProofCase } from "../src/stark-verify.ts";

// Vectors shared with the Foundry tests: epoch 19's proof as NettingVerifier read it on chain, the v2 parameters'
// vector and the malicious prover's v2 proof (contracts/test/vectors).
const vec = (f: string) => JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${f}`, import.meta.url), "utf8"));
const e19 = vec("onchain-epoch-19.json");
const v2 = vec("stark-v2.json");
const mal = vec("stark-malicious-v2.json");

const VERIFIER = "0x49e3f5bddb228d510a94b7311426dc5302b9d4b1";
const RELAYER = "0x00000000000000000000000000000000000000aa";
const hx = (n: number | bigint) => `0x${n.toString(16)}` as Hex;
const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const topicOf = (a: string) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}` as Hex;

function staging(words: bigint[], id: Hex, opts: { chunk?: number; uploader?: string; to?: string; from?: string; startBlock?: number } = {}): StageInput[] {
  const size = opts.chunk ?? 1200;
  const out: StageInput[] = [];
  let length = 0;
  for (let i = 0, k = 0; i < words.length; i += size, k++) {
    const part = words.slice(i, i + size);
    length += part.length;
    const block = (opts.startBlock ?? 100) + k;
    const hash = word(BigInt(1000 + k + (opts.startBlock ?? 0)));
    out.push({
      tx: { from: opts.from ?? RELAYER, to: opts.to ?? VERIFIER, input: encodeFunctionData({ abi: ABI, functionName: "stage", args: [id, part] }), blockNumber: hx(block), transactionIndex: "0x0", hash },
      log: { address: VERIFIER, topics: [TOPIC.staged, topicOf(opts.uploader ?? RELAYER), id], data: word(BigInt(length)), blockNumber: hx(block), transactionHash: hash, transactionIndex: "0x0", logIndex: "0x0" },
    });
  }
  return out;
}

const e19Words = (e19.proof as string[]).map((w) => BigInt(w));
const e19Id = e19.statementHash as Hex;
const e19Call = encodeFunctionData({
  abi: ABI, functionName: "proveStaged",
  args: [e19.statement, e19.members, e19.nets.map(BigInt), BigInt(e19.commitment), "0x01", e19Id] as never,
});
const e19Prove: RawTx = { from: RELAYER, to: VERIFIER, input: e19Call, blockNumber: hx(200), transactionIndex: "0x0", hash: word(1n) };

describe("rebuilding a proof from the chain's staging calldata", () => {
  const prove = { tx: e19Prove, call: decodeProveCall(e19Call), verifier: VERIFIER, proofWords: 5991 };
  it("gives back exactly the words the verifier read (epoch 19, 5 chunks)", () => {
    const r = assembleStaged(prove, staging(e19Words, e19Id));
    expect(r.words).toEqual(e19Words);
    expect(r.stageTxs.map((s) => s.words)).toEqual([1200, 1200, 1200, 1200, 1191]);
  });
  it("orders the chunks by block, whatever order the node lists them in", () => {
    expect(assembleStaged(prove, staging(e19Words, e19Id).reverse()).words).toEqual(e19Words);
  });
  it("refuses a missing chunk, a chunk of another id, another sender, and ignores stages after the proof", () => {
    const s = staging(e19Words, e19Id);
    expect(() => assembleStaged(prove, [s[0], s[1], s[3], s[4]])).toThrow(/staged length/);
    const other = staging(e19Words, word(7n));
    expect(() => assembleStaged(prove, [...s.slice(0, 4), other[4]])).toThrow(/another \(uploader, id\)/);
    const byOther = staging(e19Words, e19Id, { from: "0x00000000000000000000000000000000000000bb" });
    expect(() => assembleStaged(prove, byOther)).toThrow(/prover's sender/);
    const late = staging(e19Words, e19Id, { startBlock: 300 });
    expect(() => assembleStaged(prove, late)).toThrow(/rebuilt 0 words/);
  });
  it("starts over after an unstage (a chunk whose length is its own size)", () => {
    const botched = staging(e19Words.slice(0, 2400), e19Id, { startBlock: 10 });
    const r = assembleStaged(prove, [...botched, ...staging(e19Words, e19Id)]);
    expect(r.words).toEqual(e19Words);
    expect(r.stageTxs).toHaveLength(5);
  });
  it("reads a probe's staging under keccak256(abi.encode(sender, id)) of the probe's address", () => {
    const PROBE = "0x7ebb1a18c9af5a2b34c7a21a55d75041ce8089f6";
    const id = word(42n);
    const sigs = ["0x02", "0x03", "0x04", "0x"] as Hex[];
    const input = encodeFunctionData({ abi: ABI, functionName: "probe", args: [mal.statement, mal.members, mal.nets.map(BigInt), BigInt(mal.commitment), "0x01", sigs, id] as never });
    const call = decodeProveCall(input);
    expect(call).toMatchObject({ via: "probe", version: 2 });
    expect(call.memberSigs.map((s) => s.length)).toEqual([1, 1, 1, 0]);
    const words = (mal.proof as string[]).map((w) => BigInt(w));
    const key = probeStagingKey(RELAYER, id);
    const stages = staging(words, id, { chunk: 1534, uploader: PROBE, to: PROBE }).map((s) => ({ ...s, log: { ...s.log, topics: [TOPIC.staged, topicOf(PROBE), key] as Hex[] } }));
    const r = assembleStaged({ tx: { ...e19Prove, to: PROBE, input }, call, verifier: VERIFIER, proofWords: 13163 }, stages);
    expect(r.words).toEqual(words);
    expect(r.slot.key).toBe(key);
  });
});

// Keys are fresh for the tests (the vectors' statements are fictional or the operator's real one): what is tested is
// that every check runs, in order, and that one changed byte is caught at the step that checks it.
const op = generatePqcKeypair();
const keys = [generatePqcKeypair(), generatePqcKeypair(), generatePqcKeypair()];
const kh = (k: Uint8Array) => keccak256(k);

function caseV1(): ProofCase {
  const statement = hexToBytes(e19.statement);
  const imageId = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e");
  const commitment = BigInt(e19.commitment);
  return {
    version: 1, statement, members: e19.members.map(hexToBytes), nets: e19.nets.map(BigInt), commitment,
    operatorSignature: sign(op.secretKey, netproofMessage(sha256(statement), commitment, imageId)), memberSigs: [], words: e19Words,
    scope: { chainId: "qorechain-diana", rollupId: "setoff-1" }, imageId, operatorKey: op.publicKey, operatorKeyHash: kh(op.publicKey),
    memberKeys: [], memberKeyHashes: [],
  };
}

const COURT = "0x815ccb6498c58b9ef67ea8bec1a542cd9ded1a37";
function caseV2(v = v2): ProofCase {
  const statement = hexToBytes(v.statement);
  const imageId = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e");
  const members = (v.members as string[]).map(hexToBytes);
  const commitment = BigInt(v.commitment);
  const msg = cosign2Message(sha256(statement), COURT, commitment, members, imageId);
  return {
    version: 2, statement, members, nets: v.nets.map(BigInt), commitment,
    operatorSignature: sign(op.secretKey, statement),
    memberSigs: members.map((m, i) => (m.every((b) => b === 0) ? new Uint8Array() : sign(keys[i].secretKey, msg))),
    words: (v.proof as string[]).map((w) => BigInt(w)), scope: { chainId: "qorechain-diana", rollupId: "setoff-1" }, imageId, court: COURT,
    operatorKey: op.publicKey, operatorKeyHash: kh(op.publicKey),
    memberKeys: [...keys.map((k) => k.publicKey), undefined], memberKeyHashes: [...keys.map((k) => kh(k.publicKey)), undefined],
  };
}

function run(c: ProofCase) {
  const events: CheckEvent[] = [];
  const out = runChecks(c, (e) => events.push(e));
  return { out, passed: events.filter((e) => e.kind === "pass").map((e) => e.id) };
}

describe("every check, in the verifier's order", () => {
  it("accepts epoch 19's on-chain proof (v1: binding, the operator's netproof signature, the STARK)", () => {
    const { out, passed } = run(caseV1());
    expect(out).toMatchObject({ ok: true });
    expect(passed).toEqual(CHECKS.filter((c) => !c.v2only && !c.v5only).map((c) => c.id));
  });
  it("accepts the v2 vector with every member's cosign2", () => {
    const { out, passed } = run(caseV2());
    expect(out).toMatchObject({ ok: true });
    expect(passed).toEqual(CHECKS.filter((c) => !c.v5only).map((c) => c.id));
  });
  it("refuses the malicious prover's v2 proof at the constraints at z, everything before it passing", () => {
    const { out, passed } = run(caseV2(mal));
    expect(out).toMatchObject({ ok: false, failedAt: "constraints", reason: "out-of-domain constraint check" });
    expect(passed).toEqual(["binding", "operator", "members", "format", "transcript"]);
  });
  it("refuses a rotated operator key and a statement of another scope", () => {
    expect(run({ ...caseV1(), operatorKeyHash: kh(keys[0].publicKey) }).out).toMatchObject({ ok: false, failedAt: "operator" });
    expect(run({ ...caseV1(), scope: { chainId: "qorechain-diana", rollupId: "setoff-2" } }).out).toMatchObject({ ok: false, failedAt: "binding" });
  });
});

describe("one flipped byte is caught at the step that checks it", () => {
  const expected: [Parameters<typeof flipOneByte>[1], CheckId][] = [
    ["root", "constraints"], ["ood", "constraints"], ["nonce", "pow"], ["trace", "merkle"], ["statement", "binding"], ["operatorSig", "operator"],
  ];
  for (const [target, at] of expected) {
    it(`${target} → ${at}`, () => {
      const f = flipOneByte(caseV1(), target, () => 0.5);
      expect(run(f.case).out).toMatchObject({ ok: false, failedAt: at });
    });
  }
  it("a member's cosign2 → members (v2)", () => {
    expect(run(flipOneByte(caseV2(), "memberSig").case).out).toMatchObject({ ok: false, failedAt: "members" });
  });
  it("a random byte of the proof is always refused", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 3; i++) expect(run(flipOneByte(caseV1(), "random", rand).case).out.ok).toBe(false);
  });
});

// v3 and v4: eight member slots and cosign3; v4 also salted leaves, distinct queries and the deployment in the seed
// (its vectors are bound to the tests' verifier 0x7e57…0004 on chain 31337).
const COURT8 = "0x5110226596f0365961902737a0cd34f43e4176d5";
function case8(file: string, version: 3 | 4): ProofCase {
  const v = vec(file);
  const statement = hexToBytes(v.statement);
  const imageId = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e");
  const members = (v.members as string[]).map(hexToBytes);
  const commitment = BigInt(v.commitment);
  const msg = cosign3Message(sha256(statement), COURT8, commitment, members, imageId);
  const k8 = members.map(() => generatePqcKeypair());
  return {
    version, statement, members, nets: v.nets.map(BigInt), commitment, operatorSignature: sign(op.secretKey, statement),
    memberSigs: members.map((m, i) => (m.every((b) => b === 0) ? new Uint8Array() : sign(k8[i].secretKey, msg))),
    words: (v.proof as string[]).map((w) => BigInt(w)), scope: { chainId: "qorechain-diana", rollupId: "setoff-1" }, imageId, court: COURT8,
    operatorKey: op.publicKey, operatorKeyHash: kh(op.publicKey), memberKeys: k8.map((k) => k.publicKey), memberKeyHashes: k8.map((k) => kh(k.publicKey)),
    ...(version === 4 ? { verifier: "0x7e57000000000000000000000000000000000004", evmChainId: 31337n } : {}),
  };
}

describe("v3 and v4 (8 members, 64 obligations)", () => {
  it("accepts a v3 vector (eight slots, cosign3) with every listed member's signature", () => {
    const { out, passed } = run(case8("stark-v3-small.json", 3));
    expect(out).toMatchObject({ ok: true });
    expect(passed).toEqual(CHECKS.filter((c) => !c.v5only).map((c) => c.id));
  });
  it("accepts the v4 vector bound to its verifier, and refuses it for another verifier or chain", () => {
    expect(run(case8("stark-v4-small.json", 4)).out).toMatchObject({ ok: true });
    expect(run({ ...case8("stark-v4-small.json", 4), verifier: "0x7e57000000000000000000000000000000000005" }).out).toMatchObject({ ok: false, failedAt: "constraints" });
    expect(run({ ...case8("stark-v4-small.json", 4), evmChainId: 9800n }).out.ok).toBe(false);
  });
  it("a changed trace value (after the v4 salt) is caught at the Merkle paths", () => {
    expect(run(flipOneByte(case8("stark-v4-small.json", 4), "trace", () => 0.5).case).out).toMatchObject({ ok: false, failedAt: "merkle" });
  });
});

// v5: every obligation slot's leaf and debtor are public inputs; each debtor signs
// "SETOFF/v2/leaf" | chain | rollup | epoch | L (the vectors are bound to the tests' verifier 0x7e57…0005 on chain 31337).
const V5_VERIFIER = "0x7e57000000000000000000000000000000000005";
function case5(file: string): { c: ProofCase; k8: ReturnType<typeof generatePqcKeypair>[] } {
  const v = vec(file);
  const statement = hexToBytes(v.statement);
  const st = decodeStatement(statement);
  const imageId = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e");
  const members = (v.members as string[]).map(hexToBytes);
  const commitment = BigInt(v.commitment);
  const msg = cosign3Message(sha256(statement), COURT8, commitment, members, imageId);
  const k8 = members.map(() => generatePqcKeypair());
  const leaves = (v.leaves as string[]).map((x) => BigInt(x));
  const debtors = v.debtors as number[];
  const c: ProofCase = {
    version: 5, statement, members, nets: v.nets.map(BigInt), commitment, operatorSignature: sign(op.secretKey, statement),
    memberSigs: members.map((m, i) => (m.every((b) => b === 0) ? new Uint8Array() : sign(k8[i].secretKey, msg))),
    words: (v.proof as string[]).map((w) => BigInt(w)), scope: { chainId: "qorechain-diana", rollupId: "setoff-1" }, imageId, court: COURT8,
    operatorKey: op.publicKey, operatorKeyHash: kh(op.publicKey), memberKeys: k8.map((k) => k.publicKey), memberKeyHashes: k8.map((k) => kh(k.publicKey)),
    verifier: V5_VERIFIER, evmChainId: 31337n, leaves, debtors,
    debtorSigs: leaves.map((l, i) => (debtors[i] ? sign(k8[debtors[i] - 1].secretKey, leafMessage(st, st.epoch, l)) : undefined)),
  };
  return { c, k8 };
}

describe("v5 (every obligation's debtor signature, MemberKeys)", () => {
  const { c, k8 } = case5("stark-v5-small.json");
  it("accepts the v5 vector with every debtor's leaf signature, every check in order", () => {
    const { out, passed } = run(c);
    expect(out).toMatchObject({ ok: true });
    expect(passed).toEqual(CHECKS.map((x) => x.id));
  });
  it("refuses a missing debtor signature, one by another member's key, one over another leaf", () => {
    const i = c.debtors!.findIndex((d) => d > 0);
    const st = decodeStatement(c.statement);
    const missing = c.debtorSigs!.slice();
    missing[i] = undefined;
    expect(run({ ...c, debtorSigs: missing }).out).toMatchObject({ ok: false, failedAt: "debtors", reason: expect.stringMatching(/MissingDebtorSignature/) });
    const other = c.debtorSigs!.slice();
    other[i] = sign(k8[c.debtors![i] % 3].secretKey, leafMessage(st, st.epoch, c.leaves![i]));
    expect(run({ ...c, debtorSigs: other }).out).toMatchObject({ ok: false, failedAt: "debtors", reason: expect.stringMatching(/BadDebtorSignature/) });
    const j = c.debtors!.findIndex((d, k) => k !== i && d === c.debtors![i]);
    const swapped = c.debtorSigs!.slice();
    swapped[i] = c.debtorSigs![j];
    expect(run({ ...c, debtorSigs: swapped }).out).toMatchObject({ ok: false, failedAt: "debtors" });
    expect(run(flipOneByte(c, "debtorSig").case).out).toMatchObject({ ok: false, failedAt: "debtors" });
  });
  it("refuses a leaf the STARK did not prove (re-signed by its debtor) at the constraints", () => {
    const i = c.debtors!.findIndex((d) => d > 0);
    const st = decodeStatement(c.statement);
    const leaves = c.leaves!.slice();
    leaves[i] = 12345n;
    const sigs = c.debtorSigs!.slice();
    sigs[i] = sign(k8[c.debtors![i] - 1].secretKey, leafMessage(st, st.epoch, 12345n));
    expect(run({ ...c, leaves, debtorSigs: sigs }).out).toMatchObject({ ok: false, failedAt: "constraints" });
  });
  it("decodes v5's proveStaged and proveStagedFrom calldata (the Slots struct before the id)", () => {
    const v = vec("stark-v5-small.json");
    const slots = { leaves: (v.leaves as string[]).map(BigInt), debtors: (v.debtors as number[]).map(BigInt) };
    const args = [v.statement, v.members, v.nets.map(BigInt), BigInt(v.commitment), "0x01", new Array(8).fill("0x"), slots, word(9n)];
    const d = decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "proveStaged", args: args as never }));
    expect(d).toMatchObject({ via: "proveStaged", version: 5, id: word(9n) });
    expect(d.leaves).toEqual(slots.leaves);
    expect(d.debtors).toEqual(v.debtors);
    const f = decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "proveStagedFrom", args: [RELAYER, ...args] as never }));
    expect(f).toMatchObject({ via: "proveStagedFrom", version: 5, uploader: RELAYER });
  });
});

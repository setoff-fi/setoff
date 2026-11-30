// NettingVerifierV6 (court v11) in the browser verifier: no obligation's debtor is a public input; C is two elements; every
// listed member signs one cosign6 over C, the member order and every member slot's debt-set root. Checked on the committed
// vectors shared with the Foundry tests (contracts/test/vectors/stark-v6*.json, bound to the tests' verifier 0x7e57…0006 on
// chain 31337), with fresh keys for the signatures.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { encodeFunctionData, keccak256, toEventSelector, toFunctionSelector, type AbiEvent, type AbiFunction } from "viem";
import { generatePqcKeypair } from "@qorechain/sdk";
import { bytesToHex, hexToBytes, sha256, sign } from "@setoff/core";
import { COSIGN6_TAG, cosign6Message, feBytes } from "@setoff/core/stark";
import { nettingVerifierV6Abi } from "../../ops/src/abi/NettingVerifierV6.ts";
import { ABI, TOPIC, decodeProveCall } from "../src/stark-chain.ts";
import { checksFor, flipOneByte, flipsFor, runChecks, type CheckEvent, type ProofCase } from "../src/stark-verify.ts";
import { cosignFormOf, hidesDebtorsOf } from "../src/deployment.ts";

const vec = (f: string) => JSON.parse(readFileSync(new URL(`../../contracts/test/vectors/${f}`, import.meta.url), "utf8"));
const small = vec("stark-v6-small.json");

const COURT = "0x5110226596f0365961902737a0cd34f43e4176d5";
const V6_VERIFIER = "0x7e57000000000000000000000000000000000006";
const IMAGE = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e");
const op = generatePqcKeypair();
const k8 = Array.from({ length: 8 }, () => generatePqcKeypair());
const kh = (k: Uint8Array) => keccak256(k);
const isZero = (m: Uint8Array) => m.every((b) => b === 0);

/** The vector as the page would rebuild it, every listed member's cosign6 signed under its fresh key. */
function case6(v = small, over: { commitment1?: bigint; roots?: bigint[] } = {}): ProofCase {
  const statement = hexToBytes(v.statement);
  const members = (v.members as string[]).map(hexToBytes);
  const commitment = BigInt(v.commitment), commitment1 = over.commitment1 ?? BigInt(v.commitment1);
  const roots = over.roots ?? (v.roots as string[]).map((r) => BigInt(r));
  const msg = cosign6Message(hexToBytes(COURT.slice(2)), sha256(statement), [commitment, commitment1], members, roots, IMAGE);
  return {
    version: 6, statement, members, nets: (v.nets as string[]).map(BigInt), commitment, commitment1, roots,
    operatorSignature: sign(op.secretKey, statement),
    memberSigs: members.map((m, i) => (isZero(m) ? new Uint8Array() : sign(k8[i].secretKey, msg))),
    words: (v.proof as string[]).map((w) => BigInt(w)), scope: { chainId: "qorechain-diana", rollupId: "setoff-1" }, imageId: IMAGE, court: COURT,
    operatorKey: op.publicKey, operatorKeyHash: kh(op.publicKey), memberKeys: k8.map((k) => k.publicKey), memberKeyHashes: k8.map((k) => kh(k.publicKey)),
    verifier: V6_VERIFIER, evmChainId: 31337n,
  };
}

function run(c: ProofCase) {
  const events: CheckEvent[] = [];
  const out = runChecks(c, (e) => events.push(e));
  return { out, passed: events.filter((e) => e.kind === "pass").map((e) => e.id), events };
}

describe("cosign6: the message every member signs", () => {
  it("is \"SETOFF/v6/cosign\" | court | H(statement) | C0 | C1 | members[8] | roots[16] | imageId, 836 bytes", () => {
    const statement = hexToBytes(small.statement);
    const members = (small.members as string[]).map(hexToBytes);
    const roots = (small.roots as string[]).map((r) => BigInt(r));
    const c: [bigint, bigint] = [BigInt(small.commitment), BigInt(small.commitment1)];
    const m = cosign6Message(hexToBytes(COURT.slice(2)), sha256(statement), c, members, roots, IMAGE);
    expect(m.length).toBe(836);
    expect(new TextDecoder().decode(m.subarray(0, 16))).toBe("SETOFF/v6/cosign");
    expect(bytesToHex(m.subarray(0, 16))).toBe(bytesToHex(COSIGN6_TAG));
    expect(`0x${bytesToHex(m.subarray(16, 36))}`).toBe(COURT);
    expect(`0x${bytesToHex(m.subarray(36, 68))}`).toBe(small.statementHash);
    expect(bytesToHex(m.subarray(68, 100))).toBe(bytesToHex(feBytes(c[0])));
    expect(bytesToHex(m.subarray(100, 132))).toBe(bytesToHex(feBytes(c[1])));
    expect(bytesToHex(m.subarray(132, 292))).toBe(members.map(bytesToHex).join(""));
    expect(bytesToHex(m.subarray(292, 804))).toBe(roots.map((r) => bytesToHex(feBytes(r))).join(""));
    expect(bytesToHex(m.subarray(804))).toBe(bytesToHex(IMAGE));
  });
});

describe("v6 (hidden debtors, two-element C, cosign6)", () => {
  const c = case6();
  it("accepts the v6 vector, every check in order, with no per-obligation debtor check", () => {
    const { out, passed, events } = run(c);
    expect(out).toMatchObject({ ok: true });
    expect(passed).toEqual(checksFor(6).map((x) => x.id));
    expect(passed).not.toContain("debtors");
    const members = events.find((e) => e.kind === "pass" && e.id === "members");
    expect(members && "detail" in members ? members.detail : "").toMatch(/3 of 3 listed members signed "SETOFF\/v6\/cosign".*836 bytes/);
    const constraints = events.find((e) => e.kind === "pass" && e.id === "constraints");
    expect(constraints && "detail" in constraints ? constraints.detail : "").toMatch(/^108 transition \+ 49 boundary/);
  });
  it("offers the v6 flips (a debt-set root) and not v5's debtor signature", () => {
    expect(flipsFor(6).map((f) => f.id)).toContain("debtRoot");
    expect(flipsFor(6).map((f) => f.id)).not.toContain("debtorSig");
    expect(flipsFor(5).map((f) => f.id)).not.toContain("debtRoot");
    expect(checksFor(5).map((x) => x.id)).toContain("debtors");
  });
  it("a missing, forged or other-key cosign6 → members", () => {
    const missing = c.memberSigs.slice();
    missing[1] = new Uint8Array();
    expect(run({ ...c, memberSigs: missing }).out).toMatchObject({ ok: false, failedAt: "members", reason: expect.stringMatching(/MissingMemberSignature/) });
    expect(run(flipOneByte(c, "memberSig").case).out).toMatchObject({ ok: false, failedAt: "members", reason: expect.stringMatching(/BadMemberSignature/) });
    const other = c.memberSigs.slice();
    other[0] = c.memberSigs[1];
    expect(run({ ...c, memberSigs: other }).out).toMatchObject({ ok: false, failedAt: "members" });
  });
  it("a debt-set root or C1 changed after co-signing → members (every cosign6 covers them)", () => {
    expect(run(flipOneByte(c, "debtRoot").case).out).toMatchObject({ ok: false, failedAt: "members", reason: expect.stringMatching(/BadMemberSignature/) });
    expect(run({ ...c, commitment1: c.commitment1! ^ 1n }).out).toMatchObject({ ok: false, failedAt: "members" });
    expect(run({ ...c, roots: c.roots!.slice(0, 15) }).out).toMatchObject({ ok: false, failedAt: "members", reason: expect.stringMatching(/BadRoots/) });
  });
  it("a root or C1 the STARK did not prove, co-signed by every member, → constraints", () => {
    const roots = c.roots!.slice();
    roots[2] ^= 1n;
    expect(run(case6(small, { roots })).out).toMatchObject({ ok: false, failedAt: "constraints" });
    const swapped = c.roots!.slice();
    [swapped[0], swapped[1], swapped[2], swapped[3]] = [swapped[2], swapped[3], swapped[0], swapped[1]];
    expect(run(case6(small, { roots: swapped })).out).toMatchObject({ ok: false, failedAt: "constraints" });
    expect(run(case6(small, { commitment1: BigInt(small.commitment1) ^ 1n })).out).toMatchObject({ ok: false, failedAt: "constraints" });
  });
  it("refuses the forged wrong-member proof (a slot charged to another member's set) even with every co-signature", () => {
    expect(run(case6(vec("stark-v6-wrong-member.json"))).out).toMatchObject({ ok: false, failedAt: "constraints" });
  });
  it("is bound to its verifier and chain", () => {
    expect(run({ ...c, verifier: "0x7e57000000000000000000000000000000000005" }).out).toMatchObject({ ok: false, failedAt: "constraints" });
  });
  it("one flipped proof byte is caught at the step that checks it (v6's proof layout: 10 FRI layers, 72 columns)", () => {
    const at: [Parameters<typeof flipOneByte>[1], string][] = [["root", "constraints"], ["ood", "constraints"], ["nonce", "pow"], ["trace", "merkle"], ["statement", "binding"], ["operatorSig", "operator"]];
    for (const [target, step] of at) expect(run(flipOneByte(c, target, () => 0.5).case).out, target).toMatchObject({ ok: false, failedAt: step });
  });
});

describe("v6 on chain: calldata, event and deployment", () => {
  const args = (v = small) => [
    v.statement, v.members, (v.nets as string[]).map(BigInt), [BigInt(v.commitment), BigInt(v.commitment1)], "0x01", new Array(8).fill("0x"),
    (v.roots as string[]).map((r) => BigInt(r)), `0x${"0".repeat(63)}9`,
  ];
  it("decodes proveStaged and proveStagedFrom with C[2] and the 16 root elements", () => {
    const d = decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "proveStaged", args: args() as never }));
    expect(d).toMatchObject({ via: "proveStaged", version: 6, commitment: BigInt(small.commitment), commitment1: BigInt(small.commitment1) });
    expect(d.roots).toEqual((small.roots as string[]).map((r) => BigInt(r)));
    expect(d.leaves).toBeUndefined();
    const relayer = "0x00000000000000000000000000000000000000aa";
    const f = decodeProveCall(encodeFunctionData({ abi: ABI, functionName: "proveStagedFrom", args: [relayer, ...args()] as never }));
    expect(f).toMatchObject({ via: "proveStagedFrom", version: 6, uploader: relayer });
  });
  it("uses the contract's selectors and NettingProven topic (ops/src/abi/NettingVerifierV6.ts)", () => {
    const fns = nettingVerifierV6Abi.filter((x) => x.type === "function" && (x.name === "proveStaged" || x.name === "proveStagedFrom")) as unknown as AbiFunction[];
    const ours = (ABI as readonly AbiFunction[]).filter((x) => x.type === "function").map((x) => toFunctionSelector(x));
    for (const f of fns) expect(ours).toContain(toFunctionSelector(f));
    const ev = nettingVerifierV6Abi.find((x) => x.type === "event" && x.name === "NettingProven") as unknown as AbiEvent;
    expect(TOPIC.provenV6).toBe(toEventSelector(ev));
    expect(TOPIC.provenV6).not.toBe(TOPIC.proven);
  });
  it("names cosign6 and hidden debtors for v6, and keeps v1–v5's forms", () => {
    expect(cosignFormOf(6)).toBe("cosign6");
    expect(cosignFormOf(5)).toBe("cosign3");
    expect(hidesDebtorsOf(6)).toBe(true);
    expect(hidesDebtorsOf(5)).toBe(false);
  });
});

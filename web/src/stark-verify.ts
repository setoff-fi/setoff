// Every check NettingVerifier ran before marking a statement netting proven (docs/PROTOCOL.md §3.13), re-run here in
// the order the contract runs them, reporting each as it passes: the statement binding, the operator's ML-DSA-87
// signature, every member's cosign2 (v2), cosign3 (v3, v4, v5: eight member slots) or cosign6 (v6: over C's two
// elements and every member slot's debt-set root), v5's debtor signature on every obligation's leaf (v6 has no
// per-obligation debtor), then the STARK with core's TypeScript verifier (core/src/stark), step by step.
// Pure and synchronous: the page runs it in a Web Worker (stark-worker.ts); the tests run it directly.
import { keccak256 } from "viem";
import {
  bytesToHex, cosign2Message, cosign3Message, decodeStatement, hexToBytes, leafMessage, paymentPlan, qorAddress, sha256, verify as mlDsaVerify,
} from "@setoff/core";
import {
  PARAMS_V1, PARAMS_V2, PARAMS_V3, PARAMS_V4, PARAMS_V5, PARAMS_V6, cosign6Message, domainOf, netproofMessage, proofFromWords, proofWordCount, verify as starkVerify,
  type PublicInputs, type VerifyStep,
} from "@setoff/core/stark";

export type CheckId = "binding" | "operator" | "members" | "debtors" | "format" | "transcript" | "constraints" | "pow" | "merkle" | "fri";

/** v2only: from v2 on (the members' co-signatures); v5only: v5 alone (per-obligation debtor signatures); v6only: v6 on. */
type Scoped = { v2only?: boolean; v5only?: boolean; v6only?: boolean };
/** Whether a check or a flip applies to a proof of `version`. */
export const appliesTo = (x: Scoped, version: number): boolean =>
  (version >= 2 || !x.v2only) && (version === 5 || !x.v5only) && (version >= 6 || !x.v6only);

export const CHECKS: ({ id: CheckId; label: string; why: string } & Scoped)[] = [
  { id: "binding", label: "Statement binding", why: "scope qorechain-diana / setoff-1, H(statement), the proven count, and the payment plan recomputed from the proven nets (§3.3)" },
  { id: "operator", label: "Operator's ML-DSA-87 signature", why: "under the key the verifier pinned at deployment (v5, v6: the key MemberKeys assigns for the epoch)" },
  { id: "members", label: "Every member's co-signature (ML-DSA-87)", why: "each listed member signed C and the member order (cosign2 for court v7, cosign3 for courts v8 to v10, cosign6 with every debt-set root from court v11), under the key the verifier pinned (v5, v6: MemberKeys)", v2only: true },
  { id: "debtors", label: "Every debtor's signature on its obligation (ML-DSA-87)", why: "v5: for every proven obligation slot, its debtor signed \"SETOFF/v2/leaf\" | chain | rollup | epoch | L, L the slot's leaf the STARK exposes, under the key MemberKeys assigns", v2only: true, v5only: true },
  { id: "format", label: "Proof well formed", why: "the verifier's proof length, every value a canonical Stark252 element" },
  { id: "transcript", label: "Fiat–Shamir transcript", why: "Keccak-256 seeded with the public inputs (since v2 the parameter digest; v4 also the chain id and the verifier's address): challenges α, z, γ and the FRI β" },
  { id: "constraints", label: "Constraints at z", why: "the AIR's transition and boundary constraints (78 + 13 for v1/v2, 114 + 23 for v3/v4, 142 + 27 + 4 leaf constraints for v5, 108 + 49 for v6) at the out-of-domain point equal H(z)" },
  { id: "pow", label: "Proof of work", why: "keccak256(transcript ‖ nonce) starts with the required zero bits" },
  { id: "merkle", label: "Merkle paths", why: "per query: the trace row, (H, R) (v4: salted leaves, distinct positions) and the FRI layers open against their committed roots" },
  { id: "fri", label: "FRI layers", why: "per query: the DEEP value, the folds by 2 (7 for v1/v2, 9 for v3/v4) and the remainder polynomial (degree < 32) agree" },
];

/** What each check covers for a V5 proof (epochs 43–54), without the earlier versions' variants. */
const WHY_V5: Partial<Record<CheckId, string>> = {
  operator: "under the key MemberKeys assigns the operator for the epoch",
  members: "each listed member signed cosign3 over C and the member order, under the key MemberKeys assigns for the epoch",
  debtors: "for every proven obligation slot, its debtor signed \"SETOFF/v2/leaf\" | chain | rollup | epoch | L, L the slot's leaf the STARK exposes, under the key MemberKeys assigns",
  transcript: "Keccak-256 seeded with the public inputs, the parameter digest, the chain id and the verifier's address: challenges α, z, γ and the FRI β",
  constraints: "the AIR's 142 transition, 27 boundary and 4 leaf constraints at the out-of-domain point equal H(z)",
  merkle: "per query: the trace row, (H, R) with salted leaves at distinct positions, and the FRI layers open against their committed roots",
  fri: "per query: the DEEP value, the folds by 2 and the remainder polynomial (degree < 32) agree",
};

/**
 * What each check covers for a V6 proof: no obligation slot's debtor is a public input; every listed member signs one
 * cosign6 over C's two elements and every member slot's salted debt-set root, and the STARK proves each slot was
 * absorbed into its debtor's root (docs/V6-DESIGN.md).
 */
const WHY_V6: Partial<Record<CheckId, string>> = {
  ...WHY_V5,
  members: "each listed member signed cosign6 over C (two elements), the member order and every member slot's debt-set root R_m, under the key MemberKeys assigns for the epoch; no obligation's debtor is revealed",
  constraints: "the AIR's 108 transition and 49 boundary constraints at the out-of-domain point equal H(z): the nets and count of the 64 slots C commits to, each slot absorbed into its debtor's root R_m",
  fri: "per query: the DEEP value, the 10 folds by 2 and the remainder polynomial (degree < 32) agree",
};

/** What a check covers for a proof of `version`. */
export const whyOf = (c: { id: CheckId; why: string }, version: number): string => (version >= 6 ? WHY_V6[c.id] : version >= 5 ? WHY_V5[c.id] : undefined) ?? c.why;

/** The checks a proof of `version` goes through, in the contract's order. */
export const checksFor = (version: number) => CHECKS.filter((c) => appliesTo(c, version));

export interface ProofCase {
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  statement: Uint8Array;
  members: Uint8Array[]; // 4 (v1, v2) or 8 (v3 to v6) × 20 bytes
  nets: bigint[];
  commitment: bigint; // C (v6: C0)
  /** v6: C's second element. */
  commitment1?: bigint;
  /** v6: every member slot's debt-set root, two elements each (16), as every member co-signed them in cosign6. */
  roots?: bigint[];
  operatorSignature: Uint8Array;
  memberSigs: Uint8Array[]; // v2
  words: bigint[];
  /** What the verifier contract is configured with (read from it). */
  scope: { chainId: string; rollupId: string };
  imageId: Uint8Array;
  court?: string; // v2+: 0x
  /** v4: the verifier contract (0x) the proof is bound to, on chain 9800. */
  verifier?: string;
  /** v4: the EVM chain id in the seed (9800 by default; the test vectors use 31337). */
  evmChainId?: bigint;
  operatorKey?: Uint8Array; // registered ML-DSA-87 key
  operatorKeyHash: string; // pinned (0x)
  memberKeys: (Uint8Array | undefined)[]; // per slot
  memberKeyHashes: (string | undefined)[]; // pinned per slot (0x)
  /** v5: per obligation slot, its leaf and its debtor's member slot + 1 (0: inactive), as proven. */
  leaves?: bigint[];
  debtors?: number[];
  /** v5: per obligation slot, the debtor's attested ML-DSA-87 signature over its leaf (from the attestLeaves calldata). */
  debtorSigs?: (Uint8Array | undefined)[];
}

export type CheckEvent =
  | { kind: "pass"; id: CheckId; detail: string; ms: number }
  | { kind: "fail"; id: CheckId; reason: string; ms: number }
  | { kind: "progress"; id: CheckId; done: number; total: number };

export interface Outcome {
  ok: boolean;
  failedAt?: CheckId;
  reason?: string;
  ms: number;
}

class Refused extends Error {
  constructor(readonly id: CheckId, reason: string) {
    super(reason);
  }
}

const ZERO = (m: Uint8Array) => m.every((b) => b === 0);
const U64 = (1n << 64n) - 1n;
const kHash = (b: Uint8Array) => keccak256(b).toLowerCase();

/** Where core's verifier stopped, as one of the page's steps. */
export function stepOfReason(reason: string): CheckId {
  if (/shape|non-canonical|public input range/.test(reason)) return "format";
  if (/trace domain/.test(reason)) return "transcript";
  if (/out-of-domain/.test(reason)) return "constraints";
  if (/proof of work/.test(reason)) return "pow";
  if (/path/.test(reason)) return "merkle";
  return "fri";
}

function binding(c: ProofCase): string {
  const st = decodeStatement(c.statement);
  if (st.chainId !== c.scope.chainId || st.rollupId !== c.scope.rollupId) throw new Refused("binding", `WrongScope: ${st.chainId}/${st.rollupId}`);
  const slots = c.version >= 3 ? 8 : 4;
  if (c.members.length !== slots || c.nets.length !== slots) throw new Refused("binding", `BadMembers: ${slots} member slots expected`);
  const seen = new Set<string>();
  const positions = new Map<string, bigint>();
  c.members.forEach((m, i) => {
    const net = c.nets[i];
    if (net > U64 || net < -U64) throw new Refused("binding", "BadMembers: a net does not fit u64");
    if (ZERO(m)) {
      if (net !== 0n) throw new Refused("binding", "BadMembers: an unused slot has a non-zero net");
      return;
    }
    const a = qorAddress(m);
    if (seen.has(a)) throw new Refused("binding", "BadMembers: a member is listed twice");
    seen.add(a);
    positions.set(a, net);
  });
  const plan = paymentPlan(positions);
  const same = plan.length === st.payments.length && plan.every((p, i) => p.debtor === st.payments[i].debtor && p.creditor === st.payments[i].creditor && p.amount === st.payments[i].amount);
  if (!same) throw new Refused("binding", "PlanMismatch: the statement's payments are not the deterministic plan of the proven nets");
  return `epoch ${st.epoch}, ${st.count} obligations, ${st.payments.length} payment${st.payments.length === 1 ? "" : "s"} = the plan of ${seen.size} members' nets`;
}

function operator(c: ProofCase): string {
  if (!c.operatorKey) throw new Refused("operator", "the operator's registered key could not be read");
  if (kHash(c.operatorKey) !== c.operatorKeyHash.toLowerCase()) throw new Refused("operator", c.version >= 5 ? "KeyChanged: the key is not the one MemberKeys assigns for the epoch" : "KeyChanged: the registered key is not the one the verifier pinned");
  const h = sha256(c.statement);
  const msg = c.version >= 2 ? c.statement : netproofMessage(h, c.commitment, c.imageId);
  if (!mlDsaVerify(c.operatorKey, msg, c.operatorSignature)) throw new Refused("operator", c.version >= 2 ? "BadOperatorSignature: not over these statement bytes" : "BadOperatorSignature: not over SETOFF/v1/netproof | H(statement) | C | imageId");
  return c.version >= 2 ? "over the statement bytes, as posted in the inbox" : `over "SETOFF/v1/netproof" | H(statement) | C | image ${bytesToHex(c.imageId).slice(0, 8)}…`;
}

function members(c: ProofCase): string {
  if (!c.court) throw new Refused("members", "the court the verifier names could not be read");
  const v3 = c.version >= 3, v6 = c.version >= 6;
  let msg: Uint8Array;
  if (v6) {
    if (c.commitment1 === undefined || c.roots?.length !== 16) throw new Refused("members", "BadRoots: C's second element and 16 debt-set root elements expected");
    if (c.roots.some((r) => r < 0n || r >= 1n << 256n)) throw new Refused("members", "BadRoots: a root element is not a uint256");
    msg = cosign6Message(hexToBytes(c.court.replace(/^0x/, "")), sha256(c.statement), [c.commitment, c.commitment1], c.members, c.roots, c.imageId);
  } else {
    msg = (v3 ? cosign3Message : cosign2Message)(sha256(c.statement), c.court, c.commitment, c.members, c.imageId);
  }
  let n = 0;
  for (let i = 0; i < c.members.length; i++) {
    const m = c.members[i], sig = c.memberSigs[i] ?? new Uint8Array();
    if (ZERO(m)) {
      if (sig.length) throw new Refused("members", `UnexpectedSignature: slot ${i} is unused`);
      continue;
    }
    const who = qorAddress(m);
    if (!sig.length) throw new Refused("members", `MissingMemberSignature: ${who}`);
    const key = c.memberKeys[i];
    if (!key) throw new Refused("members", `${who}: registered key could not be read`);
    if (c.memberKeyHashes[i] && kHash(key) !== c.memberKeyHashes[i]!.toLowerCase()) throw new Refused("members", `KeyChanged: ${who}`);
    if (!mlDsaVerify(key, msg, sig)) throw new Refused("members", `BadMemberSignature: ${who}`);
    n++;
  }
  if (v6) return `${n} of ${n} listed members signed "SETOFF/v6/cosign" | court | H(statement) | C0 | C1 | members | 8 debt-set roots | image (${msg.length} bytes)`;
  return `${n} of ${n} listed members signed "SETOFF/v1/${v3 ? "cosign3" : "cosign2"}" | court | H(statement) | C | members | image`;
}

/** v5: every active slot's debtor signed its leaf, under its member slot's key (the key MemberKeys assigns). */
function debtors(c: ProofCase): string {
  const st = decodeStatement(c.statement);
  const leaves = c.leaves ?? [], ds = c.debtors ?? [];
  if (leaves.length !== 64 || ds.length !== 64) throw new Refused("debtors", "BadSlots: a leaf and a debtor per obligation slot expected");
  const seen = new Set<bigint>();
  let n = 0;
  for (let i = 0; i < 64; i++) {
    const d = ds[i];
    if (d === 0) {
      if (leaves[i] !== 0n) throw new Refused("debtors", `BadSlots: slot ${i} is inactive with a leaf`);
      continue;
    }
    const m = c.members[d - 1];
    if (!m || ZERO(m)) throw new Refused("debtors", `BadSlots: slot ${i} names an unused member slot`);
    if (seen.has(leaves[i])) throw new Refused("debtors", `DuplicateLeaf: slot ${i}`);
    seen.add(leaves[i]);
    const who = qorAddress(m);
    const sig = c.debtorSigs?.[i];
    if (!sig?.length) throw new Refused("debtors", `MissingDebtorSignature: slot ${i} (${who})`);
    const key = c.memberKeys[d - 1];
    if (!key) throw new Refused("debtors", `${who}: key could not be read`);
    if (!mlDsaVerify(key, leafMessage(st, st.epoch, leaves[i]), sig)) throw new Refused("debtors", `BadDebtorSignature: slot ${i} (${who})`);
    n++;
  }
  if (n !== st.count) throw new Refused("debtors", `BadSlots: ${n} active slots, the statement counts ${st.count}`);
  return `${n} of ${st.count} obligations carry their debtor's signature over "SETOFF/v2/leaf" | chain | rollup | epoch ${st.epoch} | L`;
}

// v7 (NettingVerifierV7) checks v6's proofs: the same parameters, over several transactions on chain
const PARAMS_BY_VERSION = [PARAMS_V1, PARAMS_V2, PARAMS_V3, PARAMS_V4, PARAMS_V5, PARAMS_V6, PARAMS_V6];
const paramsOf = (version: number) => PARAMS_BY_VERSION[version - 1];

/** Runs every check in the contract's order; `emit` sees each one pass (or the one that fails). */
export function runChecks(c: ProofCase, emit: (e: CheckEvent) => void = () => {}): Outcome {
  const t0 = performance.now();
  let t = t0;
  const lap = () => {
    const now = performance.now(), ms = now - t;
    t = now;
    return ms;
  };
  const pass = (id: CheckId, detail: string) => emit({ kind: "pass", id, detail, ms: lap() });
  try {
    pass("binding", binding(c));
    pass("operator", operator(c));
    if (c.version >= 2) pass("members", members(c));
    if (c.version === 5) pass("debtors", debtors(c));

    const params = paramsOf(c.version);
    const pub: PublicInputs = {
      statementHash: sha256(c.statement), commitment: c.commitment, count: decodeStatement(c.statement).count, nets: c.nets, members: c.members,
      ...(c.version >= 4 && c.verifier ? { domain: { chainId: c.evmChainId ?? 9800n, verifier: hexToBytes(c.verifier.replace(/^0x/, "")) } } : {}),
      ...(c.version === 5 ? { leaves: c.leaves ?? [], debtors: c.debtors ?? [] } : {}),
      ...(c.version >= 6 ? { commitment1: c.commitment1, roots: c.roots ?? [] } : {}),
    };
    const expectWords = proofWordCount(params);
    if (c.words.length !== expectWords) throw new Refused("format", `the proof has ${c.words.length} words, this verifier's have ${expectWords}`);
    if (c.words.some((w) => w < 0n || w >= 1n << 256n)) throw new Refused("format", "a word is not a uint256");
    const proof = proofFromWords(c.words, params);
    let formatDone = false, queries = 0, paths = 0, folds = 0;
    const onStep = (s: VerifyStep) => {
      if (!formatDone) {
        formatDone = true;
        pass("format", `${c.words.length.toLocaleString("en-US")} words, ${params.queries} queries`);
      }
      if (s.step === "transcript") pass("transcript", `z = 0x${s.z.toString(16).slice(0, 10)}…`);
      else if (s.step === "constraints") pass("constraints", `${s.transition} transition + ${s.boundary} boundary constraints, Σ αᵏ·Cₖ(z)/Zₖ(z) = H(z)`);
      else if (s.step === "proof-of-work") pass("pow", `${s.bits} bits, nonce ${s.nonce.toLocaleString("en-US")}`);
      else if (s.step === "query") {
        queries++;
        paths += s.merklePaths;
        folds += s.friFolds;
        emit({ kind: "progress", id: "merkle", done: queries, total: params.queries });
      }
    };
    const r = starkVerify(pub, proof, params, onStep);
    if (!r.ok) {
      const id = stepOfReason(r.reason);
      if (!formatDone && id !== "format") pass("format", `${c.words.length} words`);
      throw new Refused(id, r.reason);
    }
    // The two run together, query by query (as in the contract): one time for both.
    const both = lap();
    emit({ kind: "pass", id: "merkle", detail: `${paths.toLocaleString("en-US")} paths over ${params.queries} queries`, ms: both });
    emit({ kind: "pass", id: "fri", detail: `${folds.toLocaleString("en-US")} folds + ${params.queries} remainder evaluations, in the same pass over the queries`, ms: 0 });
    return { ok: true, ms: performance.now() - t0 };
  } catch (e) {
    const id = e instanceof Refused ? e.id : "binding";
    const reason = (e as Error).message;
    emit({ kind: "fail", id, reason, ms: lap() });
    return { ok: false, failedAt: id, reason, ms: performance.now() - t0 };
  }
}

// ---------------------------------------------------------------- one flipped byte

export type FlipTarget = "random" | "root" | "ood" | "nonce" | "trace" | "statement" | "operatorSig" | "memberSig" | "debtorSig" | "debtRoot";

export const FLIPS: ({ id: FlipTarget; label: string } & Scoped)[] = [
  { id: "random", label: "a random byte of the proof" },
  { id: "root", label: "the trace commitment (a Merkle root)" },
  { id: "ood", label: "an out-of-domain value T₀(z)" },
  { id: "nonce", label: "the proof-of-work nonce" },
  { id: "trace", label: "a trace value opened at query 0" },
  { id: "statement", label: "the statement (last payment's amount)" },
  { id: "operatorSig", label: "the operator's signature" },
  { id: "memberSig", label: "a member's co-signature (cosign2, cosign3 or cosign6)", v2only: true },
  { id: "debtorSig", label: "a debtor's signature on its obligation's leaf (v5)", v2only: true, v5only: true },
  { id: "debtRoot", label: "a member's debt-set root R_m (v6)", v2only: true, v6only: true },
];

/** The flips offered for a proof of `version`. */
export const flipsFor = (version: number) => FLIPS.filter((f) => appliesTo(f, version));

/** Where the proof's sections start (proofWords' layout): the FRI roots after the two commitments, then T(z), T(zω), H(z), the remainder, the nonce. */
function layoutOf(version: number): { ood: number; q0: number } {
  const d = domainOf(paramsOf(version));
  const ood = 2 + d.FRI_LAYERS;
  return { ood, q0: ood + 2 * d.air.WIDTH + 1 + 32 + 1 };
}

const flipWord = (w: bigint, byte: number) => w ^ (1n << BigInt(8 * byte)); // byte 0 = least significant

/**
 * A copy of the case with one bit of one byte changed, and where. Proof words flip a low byte (bit 0 of byte 0..3),
 * so the value stays a canonical field element and the change reaches the step that really checks it.
 */
export function flipOneByte(c: ProofCase, target: FlipTarget, rand: () => number = Math.random): { case: ProofCase; where: string } {
  const words = c.words.slice();
  const { ood, q0 } = layoutOf(c.version);
  const form = c.version >= 6 ? "cosign6" : c.version >= 3 ? "cosign3" : "cosign2";
  const salt = c.version >= 4 ? 1 : 0; // v4 and later: each query starts with its trace leaf's salt
  const pickByte = () => Math.floor(rand() * 4);
  const flipAt = (i: number, what: string) => {
    const b = pickByte();
    words[i] = flipWord(words[i], b);
    return { case: { ...c, words }, where: `${what}: proof word ${i.toLocaleString("en-US")}, byte ${31 - b} of 32` };
  };
  const bytesFlip = (src: Uint8Array, i: number) => {
    const out = src.slice();
    out[i] ^= 0x01;
    return out;
  };
  switch (target) {
    case "root": return flipAt(0, "trace Merkle root");
    case "ood": return flipAt(ood, "out-of-domain value T₀(z)");
    case "nonce": return flipAt(q0 - 1, "proof-of-work nonce");
    case "trace": return flipAt(q0 + salt, "trace value, query 0, column 0");
    case "statement": {
      const i = c.statement.length - 1;
      return { case: { ...c, statement: bytesFlip(c.statement, i) }, where: `statement byte ${i} (the last payment's amount, lowest byte)` };
    }
    case "operatorSig": {
      const i = 1000;
      return { case: { ...c, operatorSignature: bytesFlip(c.operatorSignature, i) }, where: `operator signature byte ${i} of ${c.operatorSignature.length}` };
    }
    case "memberSig": {
      const slot = c.memberSigs.findIndex((s) => s.length > 0);
      const sigs = c.memberSigs.slice();
      sigs[slot] = bytesFlip(sigs[slot], 1000);
      return { case: { ...c, memberSigs: sigs }, where: `member slot ${slot}'s ${form}, byte 1000 of ${sigs[slot].length}` };
    }
    case "debtRoot": {
      // v6: the root of the first listed member, its lowest byte: every cosign6 covers it, so the co-signatures stop it
      const slot = c.members.findIndex((m) => !ZERO(m));
      if (!c.roots?.length || slot < 0) return flipOneByte(c, "random", rand);
      const roots = c.roots.slice();
      roots[2 * slot] ^= 1n;
      return { case: { ...c, roots }, where: `member slot ${slot}'s debt-set root R_${slot},1, byte 31 of 32` };
    }
    case "debtorSig": {
      const ds = (c.debtorSigs ?? []).slice();
      const slot = ds.findIndex((s) => !!s?.length);
      if (slot < 0) return flipOneByte(c, "random", rand);
      ds[slot] = bytesFlip(ds[slot]!, 1000);
      return { case: { ...c, debtorSigs: ds }, where: `obligation slot ${slot}'s debtor signature, byte 1000 of ${ds[slot]!.length}` };
    }
    default: {
      const i = Math.floor(rand() * words.length);
      return flipAt(i, "random proof byte");
    }
  }
}

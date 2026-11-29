// Setoff's side of the netting STARK (docs/PROTOCOL.md §3.13): which obligations go into the proof, the salt, the
// commitment every member can recompute, the operator's "netproof" message and the proof's word layout for
// NettingVerifier.sol.
import { sha256 } from "@noble/hashes/sha2";
import { addr, bytesToHex, concat, enc, qorAddress } from "../bytes.ts";
import type { Opening, SignedObligation } from "../messages.ts";
import { nets as netsOf } from "../netting.ts";
import { P, bytesToBig, feBytes } from "./field.ts";
import { MEMBERS, SLOTS, packed, type SlotObligation } from "./air.ts";
import { saltedSponge } from "./poseidon.ts";
import { PARAMS, prove, verify, type Proof, type PublicInputs, type StarkParams } from "./stark.ts";

export * from "./stark.ts";
export { SLOTS, MEMBERS } from "./air.ts";
export { feBytes } from "./field.ts";

export const SALT_TAG = enc.encode("SETOFF/v1/stark-salt");
export const NETPROOF_TAG = enc.encode("SETOFF/v1/netproof");

/** The commitment salt: SHA-256("SETOFF/v1/stark-salt" ‖ epoch key) mod p. Every holder of the epoch key derives it. */
export function starkSalt(epochKey: Uint8Array): bigint {
  return bytesToBig(sha256(concat(SALT_TAG, epochKey))) % P;
}

/** The member slots: the opening's trading members (with a qledger account), in opening order, padded to 4. */
export function memberSlots(opening: Opening): string[] {
  const parties = opening.members.filter((m) => m.accountId.some((b) => b !== 0)).map((m) => m.member);
  if (parties.length > MEMBERS) throw new RangeError(`the netting proof covers at most ${MEMBERS} trading members`);
  return parties;
}

function slotObligations(slots: string[], obligations: Pick<SignedObligation, "debtor" | "creditor" | "amount">[]): SlotObligation[] {
  if (obligations.length > SLOTS) throw new RangeError(`the netting proof covers at most ${SLOTS} obligations`);
  return obligations.map((o) => {
    const debtor = slots.indexOf(o.debtor), creditor = slots.indexOf(o.creditor);
    if (debtor < 0 || creditor < 0) throw new Error("obligation party is not a trading member");
    return { debtor, creditor, amount: o.amount };
  });
}

/**
 * C = salted Poseidon sponge of the 16 slot values v = 16·amount + 4·debtorSlot + creditorSlot, the epoch's valid
 * obligations in inbox order, then zeros. What a member recomputes to check the operator's commitment.
 */
export function nettingCommitment(opening: Opening, obligations: Pick<SignedObligation, "debtor" | "creditor" | "amount">[], epochKey: Uint8Array): bigint {
  const slots = memberSlots(opening);
  const vals = slotObligations(slots, obligations).map((o) => packed(o.amount, o.debtor, o.creditor));
  while (vals.length < SLOTS) vals.push(0n);
  return saltedSponge(starkSalt(epochKey), vals);
}

/**
 * "SETOFF/v1/netproof" | H(statement) | C (32 bytes) | imageId (32 bytes): what the operator signs to stand behind a
 * commitment. `imageId` is the RISC Zero guest (prover/IMAGE_ID, §3.12) whose receipt shows, off chain, that C commits
 * to the debtor-signed obligations behind `obligationsHash`; NettingVerifier pins it at deployment.
 */
export function netproofMessage(statementHash: Uint8Array, commitment: bigint, imageId: Uint8Array): Uint8Array {
  if (statementHash.length !== 32 || imageId.length !== 32) throw new RangeError("netproof: 32-byte hashes expected");
  return concat(NETPROOF_TAG, statementHash, feBytes(commitment), imageId);
}

/** Inverse of netproofMessage (strict: exact tag and length). */
export function decodeNetproof(m: Uint8Array): { statementHash: Uint8Array; commitment: bigint; imageId: Uint8Array } {
  const n = NETPROOF_TAG.length;
  if (m.length !== n + 96 || NETPROOF_TAG.some((b, i) => m[i] !== b)) throw new Error("not a netproof message");
  return { statementHash: m.slice(n, n + 32), commitment: bytesToBig(m.subarray(n + 32, n + 64)), imageId: m.slice(n + 64, n + 96) };
}

const ZERO20 = new Uint8Array(20);

export interface EpochProof {
  pub: PublicInputs;
  proof: Proof;
  members: string[]; // qor1 per slot ("" for an unused slot)
  params?: StarkParams;
}

export function proveEpoch(args: {
  opening: Opening;
  obligations: SignedObligation[]; // the valid obligations, inbox order
  statementBytes: Uint8Array;
  epochKey: Uint8Array;
  onStep?: (s: string) => void;
  /** TESTS ONLY: claim these nets instead of the obligations' (a malicious prover, see ProveInput). */
  testOnlyForgedNets?: Map<string, bigint>;
  /** PARAMS_V2 (NettingVerifier v2) by default; PARAMS_V1 for the v1 verifier. */
  params?: StarkParams;
}): EpochProof {
  const slots = memberSlots(args.opening);
  const net = args.testOnlyForgedNets ?? netsOf(args.obligations);
  const members = [...slots, ...new Array(MEMBERS - slots.length).fill("")];
  const { proof, pub } = prove(
    {
      obligations: slotObligations(slots, args.obligations),
      salt: starkSalt(args.epochKey),
      statementHash: sha256(args.statementBytes),
      nets: members.map((m) => (m ? net.get(m) ?? 0n : 0n)),
      members: members.map((m) => (m ? addr(m) : ZERO20)),
      ...(args.testOnlyForgedNets ? { testOnlyForgeUnsatisfied: true } : {}),
    },
    args.onStep,
    args.params ?? PARAMS,
  );
  return { pub, proof, members, params: args.params ?? PARAMS };
}

/** The proof as NettingStark.sol's uint256[] layout. */
export function proofWords(p: Proof): bigint[] {
  const w = (b: Uint8Array) => bytesToBig(b);
  const out: bigint[] = [w(p.traceRoot), w(p.hrRoot), ...p.friRoots.map(w), ...p.oodZ, ...p.oodZw, p.oodH, ...p.remainder, p.nonce];
  for (const q of p.queries) {
    out.push(...q.trace, ...q.tracePath.map(w), ...q.hr, ...q.hrPath.map(w));
    for (const l of q.layers) out.push(...l.pair, ...l.path.map(w));
  }
  return out;
}

/** Inverse of proofWords (query positions are re-derived by the verifier; here they are left 0). */
export function proofFromWords(words: bigint[]): Proof {
  let i = 0;
  const take = (n: number) => words.slice(i, (i += n));
  const b = (v: bigint) => feBytes(v);
  const traceRoot = b(take(1)[0]), hrRoot = b(take(1)[0]);
  const friRoots = take(7).map(b);
  const oodZ = take(40), oodZw = take(40), oodH = take(1)[0], remainder = take(32), nonce = take(1)[0];
  const queries = [];
  while (i < words.length) {
    const trace = take(40), tracePath = take(15).map(b), hr = take(2), hrPath = take(15).map(b);
    const layers = [];
    for (let l = 0; l < 7; l++) layers.push({ pair: take(2), path: take(14 - l).map(b) });
    queries.push({ index: 0, trace, tracePath, hr, hrPath, layers });
  }
  return { traceRoot, hrRoot, friRoots, oodZ, oodZw, oodH, remainder, nonce, queries };
}

export function verifyEpochProof(e: EpochProof, params: StarkParams = e.params ?? PARAMS) {
  return verify(e.pub, e.proof, params);
}

export const evmMember = (m: string): `0x${string}` => (m ? `0x${bytesToHex(addr(m))}` : `0x${bytesToHex(ZERO20)}`);
export { qorAddress };

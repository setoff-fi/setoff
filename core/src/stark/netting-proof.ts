// Setoff's side of the netting STARK (docs/PROTOCOL.md §3.13): which obligations go into the proof, the salt, the
// commitment every member can recompute, the operator's "netproof" message and the proof's word layout for
// NettingVerifier.sol.
import { sha256 } from "@noble/hashes/sha2";
import { addr, bytesToHex, qorAddress } from "../bytes.ts";
import type { Opening, SignedObligation } from "../messages.ts";
import { nets as netsOf } from "../netting.ts";
import { bytesToBig, feBytes } from "./field.ts";
import { MEMBERS } from "./air.ts";
import { PARAMS, prove, verify, type Proof, type PublicInputs, type StarkParams } from "./stark.ts";
import { memberSlots, slotObligations, starkSalt } from "./commitment.ts";

export * from "./commitment.ts";

export * from "./stark.ts";
export { SLOTS, MEMBERS } from "./air.ts";
export { feBytes } from "./field.ts";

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

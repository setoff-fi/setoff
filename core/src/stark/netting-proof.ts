// Setoff's side of the netting STARK (docs/PROTOCOL.md §3.13): which obligations go into the proof, the salt, the
// commitment every member can recompute, the operator's "netproof" message and the proof's word layout for
// NettingVerifier.sol.
import { sha256 } from "@noble/hashes/sha2";
import { addr, bytesToHex, qorAddress } from "../bytes.ts";
import type { Opening, SignedObligation } from "../messages.ts";
import { nets as netsOf } from "../netting.ts";
import { bytesToBig, feBytes } from "./field.ts";
import { PARAMS, airOfParams, domainOf, isV4, isV6, prove, verify, type Proof, type PublicInputs, type StarkParams } from "./stark.ts";
import { debtSetSalts } from "./commitment-v6.ts";
import { leafBlind, leafX } from "./leaf.ts";
import { SIG_LEN } from "../messages.ts";
import { memberSlots, slotObligations, starkSalt } from "./commitment.ts";

export * from "./commitment.ts";
export * from "./commitment-v6.ts";
export { AIR_V6, airV6Of, isAirV6 } from "./air-v6.ts";

export * from "./stark.ts";
export { SLOTS, MEMBERS, SLOTS_V3, MEMBERS_V3, SMALL_SLOTS, AIR_V2, AIR_V3, AIR_V5 } from "./air.ts";
export * from "./leaf.ts";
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
  /** v4: the verifier contract (EVM chain id, address) the proof is for. */
  domain?: { chainId: bigint; verifier: Uint8Array };
  /** PARAMS_V3 (NettingVerifierV3) by default; PARAMS_V2 / PARAMS_V1 for the v2 / v1 verifiers (4 members, 16 slots). */
  params?: StarkParams;
}): EpochProof {
  const air = airOfParams(args.params ?? PARAMS);
  const slots = memberSlots(args.opening, air.MEMBERS);
  const net = args.testOnlyForgedNets ?? netsOf(args.obligations);
  const members = [...slots, ...new Array(air.MEMBERS - slots.length).fill("")];
  const { proof, pub } = prove(
    {
      // v5: each obligation's leaf input x, from its unsigned body and the epoch key (leaf.ts)
      obligations: slotObligations(slots, args.obligations, air.SLOTS, air.leaves ? args.obligations.map((o) => {
        const body = o.bytes.subarray(0, o.bytes.length - SIG_LEN);
        return leafX(leafBlind(args.epochKey, body), body);
      }) : undefined),
      salt: starkSalt(args.epochKey),
      // v6: each member slot's two debt-set salts (commitment-v6.ts), from the epoch key
      ...(isV6(args.params ?? PARAMS) ? { memberSalts: debtSetSalts(args.epochKey, air.MEMBERS) } : {}),
      statementHash: sha256(args.statementBytes),
      nets: members.map((m) => (m ? net.get(m) ?? 0n : 0n)),
      members: members.map((m) => (m ? addr(m) : ZERO20)),
      ...(args.domain ? { domain: args.domain } : {}),
      ...(args.testOnlyForgedNets ? { testOnlyForgeUnsatisfied: true } : {}),
    },
    args.onStep,
    args.params ?? PARAMS,
  );
  return { pub, proof, members, params: args.params ?? PARAMS };
}

/** The proof as NettingStark{,V2,V3}.sol's uint256[] layout. */
export function proofWords(p: Proof): bigint[] {
  const w = (b: Uint8Array) => bytesToBig(b);
  const out: bigint[] = [w(p.traceRoot), w(p.hrRoot), ...p.friRoots.map(w), ...p.oodZ, ...p.oodZw, p.oodH, ...p.remainder, p.nonce];
  for (const q of p.queries) {
    // v4: each salt sits right before the values it salts (the leaf hashes those consecutive words)
    const ts = q.traceSalt === undefined ? [] : [q.traceSalt], hs = q.hrSalt === undefined ? [] : [q.hrSalt];
    out.push(...ts, ...q.trace, ...q.tracePath.map(w), ...hs, ...q.hr, ...q.hrPath.map(w));
    for (const l of q.layers) out.push(...l.pair, ...l.path.map(w));
  }
  return out;
}

/** Words of a proof for these parameters: 3 + layers + 2W + 1 + 32 + 1, then per query W + 2·LOG_LDE + 2 + Σ (2 + depth). */
export function proofWordCount(params: StarkParams = PARAMS): number {
  const d = domainOf(params), w = d.air.WIDTH;
  let perQuery = w + 2 * d.LOG_LDE + 2 + (isV4(params) ? 2 : 0);
  for (let l = 0; l < d.FRI_LAYERS; l++) perQuery += 2 + d.LOG_LDE - 1 - l;
  return 2 + d.FRI_LAYERS + 2 * w + 1 + 32 + 1 + params.queries * perQuery;
}

/** Inverse of proofWords for these parameters' shape (query positions are re-derived by the verifier; here 0). */
export function proofFromWords(words: bigint[], params: StarkParams = PARAMS): Proof {
  const d = domainOf(params), w = d.air.WIDTH, salted = isV4(params);
  let i = 0;
  const take = (n: number) => words.slice(i, (i += n));
  const b = (v: bigint) => feBytes(v);
  const traceRoot = b(take(1)[0]), hrRoot = b(take(1)[0]);
  const friRoots = take(d.FRI_LAYERS).map(b);
  const oodZ = take(w), oodZw = take(w), oodH = take(1)[0], remainder = take(32), nonce = take(1)[0];
  const queries = [];
  while (i < words.length) {
    const traceSalt = salted ? take(1)[0] : undefined;
    const trace = take(w), tracePath = take(d.LOG_LDE).map(b);
    const hrSalt = salted ? take(1)[0] : undefined;
    const hr = take(2), hrPath = take(d.LOG_LDE).map(b);
    const layers = [];
    for (let l = 0; l < d.FRI_LAYERS; l++) layers.push({ pair: take(2), path: take(d.LOG_LDE - 1 - l).map(b) });
    queries.push({ index: 0, trace, tracePath, hr, hrPath, layers, ...(salted ? { traceSalt, hrSalt } : {}) });
  }
  return { traceRoot, hrRoot, friRoots, oodZ, oodZw, oodH, remainder, nonce, queries };
}

export function verifyEpochProof(e: EpochProof, params: StarkParams = e.params ?? PARAMS) {
  return verify(e.pub, e.proof, params);
}

export const evmMember = (m: string): `0x${string}` => (m ? `0x${bytesToHex(addr(m))}` : `0x${bytesToHex(ZERO20)}`);
export { qorAddress };

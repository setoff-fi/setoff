// Writes contracts/test/vectors/stark-v2.json (PARAMS_V2, NettingVerifierV2) or, with --v1, stark.json (PARAMS_V1,
// NettingVerifier v1): a statement, its netting STARK and the inputs the verifier takes, for the Foundry tests (proved
// here with the TypeScript prover, checked here with the TypeScript verifier first). The v2 run also writes
// stark-relabel-v2.json: the audit's H-1 relabelling (the same obligations, salt and C, the first two member slots'
// addresses swapped), a valid STARK that NettingVerifierV2 must refuse because the members co-signed the real order.
// With --v3 (PARAMS_V3, NettingVerifierV3): stark-v3.json at full capacity (8 trading members, 64 obligations, C over
// 64 slots), stark-v3-small.json (v2's vector epoch: 3 members, 8 obligations, so C is the 16-slot C of v2, equal to
// stark-v2.json's) and stark-relabel-v3.json (H-1 on the full vector). --only=small|full|relabel writes one of them.
// With --v4 (PARAMS_V4, NettingVerifierV4): the same three as stark-v4*.json / stark-relabel-v4.json, salted leaves and
// distinct queries, bound to the test verifier at VECTOR_VERIFIER on Foundry's chain 31337.
// With --v5 (PARAMS_V5, NettingVerifierV5): stark-v5.json (64 obligations) and stark-v5-small.json (8), whose obligations
// are real v2 obligation bodies (zero signature bytes: the STARK does not read them), with every slot's leaf and debtor
// public, bound to the test verifier at VECTOR_VERIFIER_V5 on chain 31337.
//   npx tsx scripts/stark-vectors.ts [--v1 | --v3 [--only=…] | --v4 [--only=…] | --v5 [--only=…]]
import { writeFileSync } from "node:fs";
import { bytesToHex, encodeStatement, hexToBytes, paymentPlan, qorAddress, sha256, type Opening, type SignedObligation } from "../src/index.ts";
import {
  nettingCommitment, netproofMessage, proofWords, proveEpoch, verifyEpochProof, evmMember, securityOf, PARAMS_V1, PARAMS_V2, PARAMS_V3, PARAMS_V4, PARAMS_V5, starkSalt,
  memberSlots, obligationLeaf,
  prove, verify, airOfParams, type EpochProof,
} from "../src/stark/netting-proof.ts";
import { addr, concat } from "../src/bytes.ts";
import { obligationBody, SIG_LEN } from "../src/messages.ts";

import { keccak_256 } from "@noble/hashes/sha3";
import { privateKeyToAddress } from "viem/accounts";

const member = (b: number) => qorAddress(hexToBytes(b.toString(16).padStart(2, "0").repeat(20)));
// Foundry's makeAddr(name): the address of private key keccak256(name), so the tests' court accepts this statement.
const makeAddr = (name: string) => qorAddress(hexToBytes(privateKeyToAddress(`0x${bytesToHex(keccak_256(new TextEncoder().encode(name)))}`)));
const [halden, corvid, tessel] = ["alice", "bob", "carol"].map(makeAddr);
const o = (debtor: string, creditor: string, amount: bigint) => ({ debtor, creditor, amount, bytes: sha256(new TextEncoder().encode(`${debtor}${creditor}${amount}`)) }) as unknown as SignedObligation;
const v2Opening: Opening = {
  chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 99n, settleBy: 1_800_000_000n,
  members: [
    { member: halden, accountId: new Uint8Array(32).fill(1) },
    { member: corvid, accountId: new Uint8Array(32).fill(2) },
    { member: tessel, accountId: new Uint8Array(32).fill(3) },
    { member: member(0x55), accountId: new Uint8Array(32) }, // a watchtower: no account, not a slot
  ],
};
const v2Obligations = [
  o(halden, corvid, 4_250_000n), o(corvid, tessel, 1_900_000n), o(tessel, halden, 3_100_000n), o(halden, tessel, 750_000n),
  o(corvid, halden, 2_000_000n), o(tessel, corvid, 1_000_000_000_000_000n), o(halden, corvid, 1n), o(corvid, tessel, 999_999_999_999_999n),
];
// v3 at capacity: eight trading members (Foundry's makeAddr of alice … heidi), 64 obligations in which every member
// slot is debtor and creditor, amounts from 1 uqor to 10^15.
export const EIGHT = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi"];
const eight = EIGHT.map(makeAddr);
const v3Opening: Opening = {
  chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 97n, settleBy: 1_800_000_000n,
  members: [
    ...eight.map((m, i) => ({ member: m, accountId: new Uint8Array(32).fill(i + 1) })),
    { member: member(0x55), accountId: new Uint8Array(32) },
  ],
};
const v3Obligations = Array.from({ length: 64 }, (_, i) => {
  const d = i % 8, c = (d + 1 + ((i >> 3) % 7)) % 8;
  const amount = i === 0 ? 1n : i === 63 ? 1_000_000_000_000_000n : BigInt(1_000_000 + 37_123 * i * i);
  return o(eight[d], eight[c], amount);
});

const v1 = process.argv.includes("--v1"), v5 = process.argv.includes("--v5"), v4 = v5 || process.argv.includes("--v4"), v3 = v4 || process.argv.includes("--v3");
const params = v1 ? PARAMS_V1 : v5 ? PARAMS_V5 : v4 ? PARAMS_V4 : v3 ? PARAMS_V3 : PARAMS_V2;
const tag = v5 ? "v5" : v4 ? "v4" : "v3";
/** v4 vectors are for the verifier the Foundry tests place at this address (deployCodeTo) on chain 31337. */
export const VECTOR_VERIFIER = v5 ? "0x7e57000000000000000000000000000000000005" : "0x7e57000000000000000000000000000000000004";
const domain = v4 ? { chainId: 31337n, verifier: hexToBytes(VECTOR_VERIFIER.slice(2)) } : undefined;
const epochKey = new Uint8Array(32).fill(9);
/** v5: the same obligations as real v2 bodies (seq per debtor, a memo), with zero signature bytes. */
const asV2 = (opening: Opening, list: SignedObligation[]): SignedObligation[] => {
  const seq = new Map<string, bigint>();
  return list.map((x, i) => {
    const s = (seq.get(x.debtor) ?? 0n) + 1n;
    seq.set(x.debtor, s);
    const body = obligationBody({ chainId: opening.chainId, rollupId: opening.rollupId, epoch: opening.epoch, seq: s, debtor: x.debtor, creditor: x.creditor, amount: x.amount, memo: `vector ${i}` }, 2);
    return { ...x, chainId: opening.chainId, rollupId: opening.rollupId, epoch: opening.epoch, seq: s, memo: `vector ${i}`, sig: new Uint8Array(SIG_LEN), bytes: concat(body, new Uint8Array(SIG_LEN)), version: 2 } as SignedObligation;
  });
};
const imageId = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e"); // prover/IMAGE_ID
const hex = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
const netsOf = (obligations: SignedObligation[]) => {
  const net = new Map<string, bigint>();
  for (const x of obligations) {
    net.set(x.debtor, (net.get(x.debtor) ?? 0n) - x.amount);
    net.set(x.creditor, (net.get(x.creditor) ?? 0n) + x.amount);
  }
  return net;
};
const statementOf = (opening: Opening, count: number, net: Map<string, bigint>) => encodeStatement({
  chainId: opening.chainId, rollupId: opening.rollupId, epoch: opening.epoch, settleBy: opening.settleBy,
  obligationsHash: sha256(new Uint8Array(0)), count, payments: paymentPlan(net),
});

function vector(file: string, opening: Opening, obligations: SignedObligation[]): EpochProof {
  const statementBytes = statementOf(opening, obligations.length, netsOf(obligations));
  const t0 = Date.now();
  const ep = proveEpoch({ opening, obligations, statementBytes, epochKey, params, domain, onStep: (s) => console.log(s, Date.now() - t0, "ms") });
  const provingMs = Date.now() - t0;
  const ok = verifyEpochProof(ep);
  if (!ok.ok) throw new Error(`proof does not verify: ${ok.reason}`);
  if (nettingCommitment(opening, obligations, epochKey) !== ep.pub.commitment) throw new Error("commitment mismatch");
  const words = proofWords(ep.proof);
  if (v5) {
    // every proven leaf is the obligation's leaf as a debtor computes it (leaf.ts)
    const slots = memberSlots(opening);
    obligations.forEach((x, i) => {
      if (obligationLeaf(x, x.bytes.subarray(0, x.bytes.length - SIG_LEN), { slots, epochKey }).leaf !== ep.pub.leaves![i]) throw new Error(`leaf ${i} differs`);
    });
  }
  const out = {
    note: "netting STARK vector (core/scripts/stark-vectors.ts); fictional members and amounts",
    params,
    ...(domain ? { domain: { chainId: Number(domain.chainId), verifier: VECTOR_VERIFIER } } : {}),
    security: securityOf(params),
    ...(v3 ? { provingMs } : {}),
    statement: "0x" + bytesToHex(statementBytes),
    statementHash: "0x" + bytesToHex(sha256(statementBytes)),
    members: ep.members.map(evmMember),
    nets: ep.pub.nets.map(String),
    count: ep.pub.count,
    commitment: hex(ep.pub.commitment),
    imageId: "0x" + bytesToHex(imageId),
    netproofMessage: "0x" + bytesToHex(netproofMessage(sha256(statementBytes), ep.pub.commitment, imageId)),
    ...(v5 ? { epoch: Number(opening.epoch), leaves: ep.pub.leaves!.map(hex), debtors: ep.pub.debtors } : {}),
    proof: words.map(hex),
  };
  const path = new URL(`../../contracts/test/vectors/${file}`, import.meta.url).pathname;
  writeFileSync(path, JSON.stringify(out) + "\n");
  console.log(`wrote ${path}: ${words.length} words (${words.length * 32} bytes), verified in TypeScript, proved in ${provingMs} ms`);
  return ep;
}

/** H-1: same slots and salt, member slots 0 and 1 swapped: slot 0's nets are now attributed to the second member. */
function relabel(file: string, opening: Opening, obligations: SignedObligation[], honest: EpochProof) {
  const air = airOfParams(params);
  const slots = opening.members.filter((m) => m.accountId.some((b) => b !== 0)).map((m) => m.member);
  const net = netsOf(obligations);
  const relabelled = [slots[1], slots[0], ...slots.slice(2)];
  const slotNets = Array.from({ length: air.MEMBERS }, (_, i) => (i < slots.length ? net.get(slots[i]) ?? 0n : 0n));
  const relNet = new Map(relabelled.map((m, i) => [m, slotNets[i]] as const));
  const relStatement = statementOf(opening, obligations.length, relNet);
  const { proof, pub } = prove({
    obligations: obligations.map((x) => ({ debtor: slots.indexOf(x.debtor), creditor: slots.indexOf(x.creditor), amount: x.amount })),
    salt: starkSalt(epochKey), statementHash: sha256(relStatement), nets: slotNets,
    members: Array.from({ length: air.MEMBERS }, (_, i) => (i < relabelled.length ? addr(relabelled[i]) : new Uint8Array(20))),
    ...(domain ? { domain } : {}),
  }, undefined, params);
  if (pub.commitment !== honest.pub.commitment) throw new Error("the relabelled proof should keep C");
  if (!verify(pub, proof, params).ok) throw new Error("the relabelled STARK should verify (that is the finding)");
  const rel = {
    note: "audit H-1: the same obligations, salt and C with member slots 0 and 1 relabelled; the STARK verifies, the members' co-signatures (over the real order) must not",
    statement: "0x" + bytesToHex(relStatement),
    statementHash: "0x" + bytesToHex(sha256(relStatement)),
    members: [...relabelled.map(evmMember), ...new Array(air.MEMBERS - relabelled.length).fill(evmMember(""))],
    honestMembers: honest.members.map(evmMember),
    nets: pub.nets.map(String),
    count: pub.count,
    commitment: hex(pub.commitment),
    proof: proofWords(proof).map(hex),
  };
  const relPath = new URL(`../../contracts/test/vectors/${file}`, import.meta.url).pathname;
  writeFileSync(relPath, JSON.stringify(rel) + "\n");
  console.log(`wrote ${relPath} (C unchanged, STARK verifies with relabelled members; ${air.SLOTS} slots)`);
}

if (v5) {
  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  if (!only || only === "small") vector(`stark-v5-small.json`, v2Opening, asV2(v2Opening, v2Obligations));
  if (!only || only === "full") vector(`stark-v5.json`, v3Opening, asV2(v3Opening, v3Obligations));
} else if (v3) {
  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  if (!only || only === "small") vector(`stark-${tag}-small.json`, v2Opening, v2Obligations);
  if (!only || only === "full") {
    const ep = vector(`stark-${tag}.json`, v3Opening, v3Obligations);
    if (!only) relabel(`stark-relabel-${tag}.json`, v3Opening, v3Obligations, ep);
  }
  if (only === "relabel") {
    const statementBytes = statementOf(v3Opening, v3Obligations.length, netsOf(v3Obligations));
    relabel(`stark-relabel-${tag}.json`, v3Opening, v3Obligations, proveEpoch({ opening: v3Opening, obligations: v3Obligations, statementBytes, epochKey, params, domain }));
  }
} else {
  const ep = vector(v1 ? "stark.json" : "stark-v2.json", v2Opening, v2Obligations);
  if (!v1) relabel("stark-relabel-v2.json", v2Opening, v2Obligations, ep);
}

// Writes contracts/test/vectors/stark-malicious.json: a MALICIOUS prover's proof. The obligations are those of
// stark-vectors.ts, but the public nets move 1 uqor from alice to bob, so the trace (built from the real obligations)
// violates exactly one AIR rule: the per-member sums at the last row no longer equal the nets. The prover does not
// refuse (ProveInput.testOnlyForgeUnsatisfied): it commits to the low-degree part of the composition, so every Merkle
// root, opening, FRI layer and the proof of work are consistent and well formed. The statement's plan is the plan of
// the forged nets, so NettingVerifier's plan and signature checks pass and only the STARK can refuse it.
// TypeScript (core/test/stark-air.test.ts) and Solidity (contracts/test/NettingVerifier.t.sol) must both reject it.
// Default: PARAMS_V2, stark-malicious-v2.json; --v1: PARAMS_V1, stark-malicious.json; --v3: PARAMS_V3 with 20
// obligations (C over 64 slots), stark-malicious-v3.json.
// --v4: PARAMS_V4 (salted leaves, distinct queries, bound to the tests' verifier address on chain 31337),
// stark-malicious-v4.json.
//   npx tsx scripts/stark-malicious-vector.ts [--v1 | --v3 | --v4]
import { writeFileSync } from "node:fs";
import { keccak_256 } from "@noble/hashes/sha3";
import { privateKeyToAddress } from "viem/accounts";
import { bytesToHex, encodeStatement, hexToBytes, paymentPlan, qorAddress, sha256, type Opening, type SignedObligation } from "../src/index.ts";
import { evmMember, netproofMessage, proofWords, proveEpoch, verifyEpochProof, PARAMS_V1, PARAMS_V2, PARAMS_V3, PARAMS_V4 } from "../src/stark/netting-proof.ts";
import { nets as netsOf } from "../src/netting.ts";

const member = (b: number) => qorAddress(hexToBytes(b.toString(16).padStart(2, "0").repeat(20)));
const makeAddr = (name: string) => qorAddress(hexToBytes(privateKeyToAddress(`0x${bytesToHex(keccak_256(new TextEncoder().encode(name)))}`)));
const [alice, bob, carol] = ["alice", "bob", "carol"].map(makeAddr);
const opening: Opening = {
  chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 98n, settleBy: 1_800_000_000n,
  members: [
    { member: alice, accountId: new Uint8Array(32).fill(1) },
    { member: bob, accountId: new Uint8Array(32).fill(2) },
    { member: carol, accountId: new Uint8Array(32).fill(3) },
    { member: member(0x55), accountId: new Uint8Array(32) },
  ],
};
const o = (debtor: string, creditor: string, amount: bigint) => ({ debtor, creditor, amount, bytes: sha256(new TextEncoder().encode(`${debtor}${creditor}${amount}`)) }) as unknown as SignedObligation;
const v4 = process.argv.includes("--v4"), v3 = v4 || process.argv.includes("--v3");
const four = [o(alice, bob, 4_250_000n), o(bob, carol, 1_900_000n), o(carol, alice, 3_100_000n), o(alice, carol, 750_000n)];
// v3: 20 obligations (five rounds of the four), so C is the 64-slot commitment and the large-epoch path is the one attacked
const obligations = v3 ? Array.from({ length: 20 }, (_, i) => ({ ...four[i % 4], amount: four[i % 4].amount + BigInt(i) })) : four;
const forged = netsOf(obligations);
forged.set(alice, forged.get(alice)! - 1n);
forged.set(bob, forged.get(bob)! + 1n);
const statementBytes = encodeStatement({
  chainId: opening.chainId, rollupId: opening.rollupId, epoch: opening.epoch, settleBy: opening.settleBy,
  obligationsHash: sha256(new Uint8Array(0)), count: obligations.length, payments: paymentPlan(forged),
});
const epochKey = new Uint8Array(32).fill(7);
const imageId = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e");
const t0 = Date.now();
const v1 = process.argv.includes("--v1");
const params = v1 ? PARAMS_V1 : v4 ? PARAMS_V4 : v3 ? PARAMS_V3 : PARAMS_V2;
const domain = v4 ? { chainId: 31337n, verifier: hexToBytes("7e57000000000000000000000000000000000004") } : undefined;
const ep = proveEpoch({ opening, obligations, statementBytes, epochKey, params, domain, testOnlyForgedNets: forged, onStep: (s) => console.log(s, Date.now() - t0, "ms") });
const res = verifyEpochProof(ep);
if (res.ok) throw new Error("the TypeScript verifier accepted the malicious proof");
console.log(`TypeScript verifier rejects it: ${res.reason}`);
const words = proofWords(ep.proof);
const hex = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
const out = {
  note: "MALICIOUS netting STARK (core/scripts/stark-malicious-vector.ts): nets forged by 1 uqor, trace violates the final-sum rule, everything else consistent; must be rejected",
  tsRejection: res.reason,
  params,
  ...(domain ? { domain: { chainId: 31337, verifier: "0x7e57000000000000000000000000000000000004" } } : {}),
  statement: "0x" + bytesToHex(statementBytes),
  statementHash: "0x" + bytesToHex(sha256(statementBytes)),
  members: ep.members.map(evmMember),
  nets: ep.pub.nets.map(String),
  count: ep.pub.count,
  commitment: hex(ep.pub.commitment),
  netproofMessage: "0x" + bytesToHex(netproofMessage(sha256(statementBytes), ep.pub.commitment, imageId)),
  proof: words.map(hex),
};
const path = new URL(`../../contracts/test/vectors/${v1 ? "stark-malicious.json" : v4 ? "stark-malicious-v4.json" : v3 ? "stark-malicious-v3.json" : "stark-malicious-v2.json"}`, import.meta.url).pathname;
writeFileSync(path, JSON.stringify(out) + "\n");
console.log(`wrote ${path}: ${words.length} words`);

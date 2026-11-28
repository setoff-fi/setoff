// Writes contracts/test/vectors/stark.json: a statement, its netting STARK and the inputs NettingVerifier.sol takes,
// for the Foundry tests (proved here with the TypeScript prover, checked here with the TypeScript verifier first).
//   npx tsx scripts/stark-vectors.ts
import { writeFileSync } from "node:fs";
import { bytesToHex, encodeStatement, hexToBytes, paymentPlan, qorAddress, sha256, type Opening, type SignedObligation } from "../src/index.ts";
import { nettingCommitment, netproofMessage, proofWords, proveEpoch, verifyEpochProof, evmMember, CONJECTURED_SECURITY_BITS } from "../src/stark/netting-proof.ts";

import { keccak_256 } from "@noble/hashes/sha3";
import { privateKeyToAddress } from "viem/accounts";

const member = (b: number) => qorAddress(hexToBytes(b.toString(16).padStart(2, "0").repeat(20)));
// Foundry's makeAddr(name): the address of private key keccak256(name), so the tests' court accepts this statement.
const makeAddr = (name: string) => qorAddress(hexToBytes(privateKeyToAddress(`0x${bytesToHex(keccak_256(new TextEncoder().encode(name)))}`)));
const [halden, corvid, tessel] = ["alice", "bob", "carol"].map(makeAddr);
const opening: Opening = {
  chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 99n, settleBy: 1_800_000_000n,
  members: [
    { member: halden, accountId: new Uint8Array(32).fill(1) },
    { member: corvid, accountId: new Uint8Array(32).fill(2) },
    { member: tessel, accountId: new Uint8Array(32).fill(3) },
    { member: member(0x55), accountId: new Uint8Array(32) }, // a watchtower: no account, not a slot
  ],
};
const o = (debtor: string, creditor: string, amount: bigint) => ({ debtor, creditor, amount, bytes: sha256(new TextEncoder().encode(`${debtor}${creditor}${amount}`)) }) as unknown as SignedObligation;
const obligations = [
  o(halden, corvid, 4_250_000n), o(corvid, tessel, 1_900_000n), o(tessel, halden, 3_100_000n), o(halden, tessel, 750_000n),
  o(corvid, halden, 2_000_000n), o(tessel, corvid, 1_000_000_000_000_000n), o(halden, corvid, 1n), o(corvid, tessel, 999_999_999_999_999n),
];
const net = new Map<string, bigint>();
for (const x of obligations) {
  net.set(x.debtor, (net.get(x.debtor) ?? 0n) - x.amount);
  net.set(x.creditor, (net.get(x.creditor) ?? 0n) + x.amount);
}
const statementBytes = encodeStatement({
  chainId: opening.chainId, rollupId: opening.rollupId, epoch: opening.epoch, settleBy: opening.settleBy,
  obligationsHash: sha256(new Uint8Array(0)), count: obligations.length, payments: paymentPlan(net),
});
const epochKey = new Uint8Array(32).fill(9);
const imageId = hexToBytes("f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e"); // prover/IMAGE_ID
const t0 = Date.now();
const ep = proveEpoch({ opening, obligations, statementBytes, epochKey, onStep: (s) => console.log(s, Date.now() - t0, "ms") });
const ok = verifyEpochProof(ep);
if (!ok.ok) throw new Error(`proof does not verify: ${ok.reason}`);
if (nettingCommitment(opening, obligations, epochKey) !== ep.pub.commitment) throw new Error("commitment mismatch");
const words = proofWords(ep.proof);
const hex = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
const out = {
  note: "netting STARK vector (core/scripts/stark-vectors.ts); fictional members and amounts",
  securityBits: CONJECTURED_SECURITY_BITS,
  statement: "0x" + bytesToHex(statementBytes),
  statementHash: "0x" + bytesToHex(sha256(statementBytes)),
  members: ep.members.map(evmMember),
  nets: ep.pub.nets.map(String),
  count: ep.pub.count,
  commitment: hex(ep.pub.commitment),
  imageId: "0x" + bytesToHex(imageId),
  netproofMessage: "0x" + bytesToHex(netproofMessage(sha256(statementBytes), ep.pub.commitment, imageId)),
  proof: words.map(hex),
};
const path = new URL("../../contracts/test/vectors/stark.json", import.meta.url).pathname;
writeFileSync(path, JSON.stringify(out) + "\n");
console.log(`wrote ${path}: ${words.length} words (${words.length * 32} bytes), verified in TypeScript`);

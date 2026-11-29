// PROTOTYPE (docs/V6-DESIGN.md). Writes the NettingVerifierV6 Foundry vectors, bound to the test verifier at
// VECTOR_VERIFIER_V6 on chain 31337, proved with the TypeScript prover (PARAMS_V6) and checked with its verifier first:
//   --only=full     stark-v6.json: 8 trading members, 64 obligations (stark-vectors.ts's v3 epoch at capacity)
//   --only=small    stark-v6-small.json: 3 trading members, 8 obligations (stark-vectors.ts's v2 epoch)
//   --only=forged   stark-v6-wrong-member.json: the full epoch's honest roots and nets, but a trace that charges slot 5's
//                   debt to another member (a malicious prover's low-degree forgery); NettingStarkV6 must refuse it
// Each run is one proof (≈ 10 minutes on a laptop); run the three in parallel.
//   node --max-old-space-size=8192 --import tsx scripts/stark-vectors-v6.ts --only=full
import { writeFileSync } from "node:fs";
import { bytesToHex, encodeStatement, hexToBytes, paymentPlan, qorAddress, sha256, type Opening } from "../src/index.ts";
import { PARAMS_V6, memberSlots, prove, securityOf, starkSalt, verify, proofWords } from "../src/stark/netting-proof.ts";
import { commitmentV6, debtSetRoots, debtSetSalts } from "../src/stark/commitment-v6.ts";
import type { SlotObligation } from "../src/stark/air.ts";
import { addr } from "../src/bytes.ts";
import { keccak_256 } from "@noble/hashes/sha3";
import { privateKeyToAddress } from "viem/accounts";

const makeAddr = (name: string) => qorAddress(hexToBytes(privateKeyToAddress(`0x${bytesToHex(keccak_256(new TextEncoder().encode(name)))}`)));
const member = (b: number) => qorAddress(hexToBytes(b.toString(16).padStart(2, "0").repeat(20)));
const EIGHT = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi"].map(makeAddr);
const full: Opening = {
  chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 97n, settleBy: 1_800_000_000n,
  members: [...EIGHT.map((m, i) => ({ member: m, accountId: new Uint8Array(32).fill(i + 1) })), { member: member(0x55), accountId: new Uint8Array(32) }],
};
const fullObligations = Array.from({ length: 64 }, (_, i) => {
  const d = i % 8, c = (d + 1 + ((i >> 3) % 7)) % 8;
  const amount = i === 0 ? 1n : i === 63 ? 1_000_000_000_000_000n : BigInt(1_000_000 + 37_123 * i * i);
  return { debtor: EIGHT[d], creditor: EIGHT[c], amount };
});
const [halden, corvid, tessel] = EIGHT;
const small: Opening = {
  chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 99n, settleBy: 1_800_000_000n,
  members: [
    { member: halden, accountId: new Uint8Array(32).fill(1) }, { member: corvid, accountId: new Uint8Array(32).fill(2) },
    { member: tessel, accountId: new Uint8Array(32).fill(3) }, { member: member(0x55), accountId: new Uint8Array(32) },
  ],
};
const o = (debtor: string, creditor: string, amount: bigint) => ({ debtor, creditor, amount });
const smallObligations = [
  o(halden, corvid, 4_250_000n), o(corvid, tessel, 1_900_000n), o(tessel, halden, 3_100_000n), o(halden, tessel, 750_000n),
  o(corvid, halden, 2_000_000n), o(tessel, corvid, 1_000_000_000_000_000n), o(halden, corvid, 1n), o(corvid, tessel, 999_999_999_999_999n),
];

export const VECTOR_VERIFIER_V6 = "0x7e57000000000000000000000000000000000006";
const domain = { chainId: 31337n, verifier: hexToBytes(VECTOR_VERIFIER_V6.slice(2)) };
const epochKey = new Uint8Array(32).fill(9);
const imageId = "0xf11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e";
const hex = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
const evm = (m: string) => (m ? "0x" + bytesToHex(addr(m)) : "0x" + "00".repeat(20));

function vector(file: string, opening: Opening, list: { debtor: string; creditor: string; amount: bigint }[], forge = false) {
  const slots = memberSlots(opening);
  const members = [...slots, ...new Array(8 - slots.length).fill("")];
  const net = new Map<string, bigint>();
  for (const x of list) {
    net.set(x.debtor, (net.get(x.debtor) ?? 0n) - x.amount);
    net.set(x.creditor, (net.get(x.creditor) ?? 0n) + x.amount);
  }
  const statementBytes = encodeStatement({
    chainId: opening.chainId, rollupId: opening.rollupId, epoch: opening.epoch, settleBy: opening.settleBy,
    obligationsHash: sha256(new Uint8Array(0)), count: list.length, payments: paymentPlan(net),
  });
  const obligations: SlotObligation[] = list.map((x) => ({ debtor: slots.indexOf(x.debtor), creditor: slots.indexOf(x.creditor), amount: x.amount }));
  const salt = starkSalt(epochKey), memberSalts = debtSetSalts(epochKey, 8);
  const roots = debtSetRoots(obligations, memberSalts);
  // forged: slot 5's debt is charged to the next member (its debtor bit and its debt set), nets and roots kept honest
  const traced = forge ? obligations.map((x, i) => (i === 5 ? { ...x, debtor: (x.debtor + 2) % 8 === x.creditor ? (x.debtor + 3) % 8 : (x.debtor + 2) % 8 } : x)) : obligations;
  const t0 = Date.now();
  const { proof, pub } = prove({
    obligations: traced, salt, memberSalts, statementHash: sha256(statementBytes),
    nets: members.map((m) => (m ? net.get(m) ?? 0n : 0n)), members: members.map((m) => (m ? addr(m) : new Uint8Array(20))), domain,
    ...(forge ? { testOnlyRoots: roots, testOnlyForgeUnsatisfied: true } : {}),
  }, (s) => console.log(file, s, Date.now() - t0, "ms"), PARAMS_V6);
  const provingMs = Date.now() - t0;
  const v0 = Date.now();
  const ok = verify(pub, proof, PARAMS_V6);
  const verifyMs = Date.now() - v0;
  if (forge ? ok.ok : !ok.ok) throw new Error(`unexpected verification result: ${JSON.stringify(ok)}`);
  if (!forge) {
    const [c0, c1] = commitmentV6(obligations, salt);
    if (c0 !== pub.commitment || c1 !== pub.commitment1) throw new Error("C differs from the members' recomputation");
    if (pub.roots!.some((r, i) => r !== roots[i])) throw new Error("roots differ from the members' recomputation");
  }
  const words = proofWords(proof);
  const out = {
    note: forge ? "V6 prototype: a forged proof (slot 5 charged to another member's debt set); must be refused" : "V6 prototype netting STARK vector; fictional members and amounts",
    params: PARAMS_V6, domain: { chainId: 31337, verifier: VECTOR_VERIFIER_V6 }, security: securityOf(PARAMS_V6), provingMs, verifyMs,
    statement: "0x" + bytesToHex(statementBytes), statementHash: "0x" + bytesToHex(sha256(statementBytes)),
    members: members.map(evm), nets: pub.nets.map(String), count: pub.count, epoch: Number(opening.epoch),
    commitment: hex(pub.commitment), commitment1: hex(pub.commitment1!), roots: pub.roots!.map(hex), imageId,
    proof: words.map(hex),
  };
  const path = new URL(`../../contracts/test/vectors/${file}`, import.meta.url).pathname;
  writeFileSync(path, JSON.stringify(out) + "\n");
  console.log(`wrote ${path}: ${words.length} words, proved in ${provingMs} ms, TypeScript verification ${verifyMs} ms (${ok.ok ? "accepted" : "refused: " + (ok as { reason: string }).reason})`);
}

const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
if (!only || only === "small") vector("stark-v6-small.json", small, smallObligations);
if (!only || only === "full") vector("stark-v6.json", full, fullObligations);
if (!only || only === "forged") vector("stark-v6-wrong-member.json", full, fullObligations, true);

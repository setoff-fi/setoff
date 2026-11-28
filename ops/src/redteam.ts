// Live red-team replay against the deployed ClearingCourt v4 and AnchorVerifier on qorechain-diana.
//
// Every attack is an eth_call (simulateContract / readContract): nothing is broadcast and no state changes. Each
// attack is paired with an honest control built from the same real data, which must succeed, so a refusal is shown to
// come from the rule under test and not from bad test data. The data is real: epoch statements, operator signatures
// and watchtower attestations from the setoff-1 inbox, members' registered keys. Signatures an attack needs (a
// co-signature for this court, a forged attestation) are made locally with the roles' own test keys and never posted.
// Synthetic statements use epochs ≥ 9000, which do not exist on chain.
//
//   tsx src/redteam.ts      → evidence/redteam.md, evidence/redteam.json; exits 1 on any unexpected outcome
import { readFileSync, writeFileSync } from "node:fs";
import { BaseError, ContractFunctionRevertedError, parseEther, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { deriveNativeAccount, derivePqcCanonical } from "@qorechain/sdk";
import {
  bytesToHex, cosignMessage, legacyCosignMessage, encodePaid, encodeStatement, evmAddress, sha256, sign, withdrawMessage,
  bondOutMessage, type Statement,
} from "@setoff/core";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { anchorVerifierAbi } from "./abi/AnchorVerifier.ts";
import { CHAIN_ID, getJson } from "./chain.ts";
import { pub } from "./court.ts";
import { relayerAccount } from "./evm.ts";
import { loadMnemonic, roleKeys, type Role } from "./keys.ts";
import { replayAs, ROLLUP_ID } from "./epoch.ts";
import { log } from "./util.ts";

import { hasMnemonic } from "./keys.ts";

if (!hasMnemonic()) {
  console.log("redteam: the testnet seed is not available (set SETOFF_MNEMONIC); skipping");
  process.exit(0);
}
const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const COURT = dep.clearingCourt as Hex;
const V3 = dep.clearingCourtV3?.address as Hex;
const VERIFIER = dep.anchorVerifier.address as Hex;
const relayer = privateKeyToAccount((await relayerAccount()).privateKey as Hex);
const mnemonic = loadMnemonic();
const hx = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;

async function role(r: Role) {
  const k = await roleKeys(r);
  return { address: k.address, evm: evmAddress(k.address), pqc: derivePqcCanonical(k.address, mnemonic), ecdsa: (await deriveNativeAccount(mnemonic, { accountIndex: k.index })).privateKey };
}
const [operator, w1, w2, A, B, C] = await Promise.all((["operator", "watchtower", "watchtower-2", "member-a", "member-b", "member-c"] as Role[]).map(role));

// ---------------------------------------------------------------- outcome of one simulated call
type Outcome = { ok: true } | { ok: false; error: string };
async function simulate(address: Hex, abi: unknown, functionName: string, args: unknown[]): Promise<Outcome> {
  try {
    await pub.simulateContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, account: relayer });
    return { ok: true };
  } catch (e) {
    if (e instanceof BaseError) {
      const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
      if (r instanceof ContractFunctionRevertedError) return { ok: false, error: r.data?.errorName ?? r.signature ?? "revert" };
    }
    return { ok: false, error: (e as Error).message.split("\n")[0].slice(0, 80) };
  }
}
const court = (fn: string, args: unknown[]) => simulate(COURT, clearingCourtAbi, fn, args);

interface Row { group: string; attack: string; expected: string; observed: string; control: string; controlObserved: string; result: "PASS" | "FAIL" | "SKIP" }
const rows: Row[] = [];
async function check(group: string, attack: string, expected: string, run: () => Promise<Outcome>, control?: { what: string; run: () => Promise<Outcome> }) {
  const o = await run();
  const observed = o.ok ? "accepted" : o.error;
  let controlObserved = "—";
  let controlOk = true;
  if (control) {
    const c = await control.run();
    controlObserved = c.ok ? "accepted" : `refused: ${c.error}`;
    controlOk = c.ok;
  }
  const result = !o.ok && o.error === expected && controlOk ? "PASS" : "FAIL";
  rows.push({ group, attack, expected, observed, control: control?.what ?? "—", controlObserved, result });
  log(`${result} ${attack}: ${observed}${control ? ` | control: ${controlObserved}` : ""}`);
}
function skip(group: string, attack: string, why: string) {
  rows.push({ group, attack, expected: "—", observed: why, control: "—", controlObserved: "—", result: "SKIP" });
  log(`SKIP ${attack}: ${why}`);
}

// ---------------------------------------------------------------- real data: epoch 5 on setoff-1
const r = await replayAs("watchtower");
const v5 = r.epochs.get(5n);
if (!v5?.agreed) throw new Error("epoch 5 statement not found in the setoff-1 inbox");
const st5 = v5.agreed;
const S = hx(st5.bytes), OPSIG = hx(st5.sig);
const pay = st5.statement.payments; // #0 member-c → member-b (unpaid), #1 member-a → member-b (paid)
const debtorOf = (i: number) => [A, B, C].find((m) => m.address === pay[i].debtor)!;
const cosign = (who: typeof A, hash: Uint8Array, court: Hex = COURT) => hx(sign(who.pqc.secretKey, cosignMessage(hash, court)));
const now = Math.floor(Date.now() / 1000);

/** A synthetic statement (epoch ≥ 9000, never posted) signed by the operator, with member-c owing member-b 1 QOR. */
function synthetic(epoch: bigint, settleBy: number, over: Partial<Statement> = {}) {
  const st: Statement = {
    chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch, settleBy: BigInt(settleBy), obligationsHash: sha256(new Uint8Array()), count: 1,
    payments: [{ debtor: C.address, creditor: B.address, amount: 1_000_000n }], ...over,
  };
  const bytes = encodeStatement(st);
  return { bytes: hx(bytes), sig: hx(sign(operator.pqc.secretKey, bytes)), cosign: cosign(C, sha256(bytes)) };
}

// ---------------------------------------------------------------- claims
const G1 = "Claims and locks";
const i0 = 0, d0 = debtorOf(i0);
const goodClaim = { what: "same claim with the operator's real signature and the debtor's co-signature for this court", run: () => court("claim", [S, OPSIG, cosign(d0, st5.hash), i0]) };
await check(G1, "Statement signed by a member instead of the operator", "BadOperatorSignature", () => court("claim", [S, hx(sign(B.pqc.secretKey, st5.bytes)), cosign(d0, st5.hash), i0]), goodClaim);
await check(G1, "Debtor's co-signature made for another court (v3)", "BadCosignature", () => court("claim", [S, OPSIG, cosign(d0, st5.hash, V3), i0]), goodClaim);
await check(G1, "Legacy co-signature (no court address)", "BadCosignature", () => court("claim", [S, OPSIG, hx(sign(d0.pqc.secretKey, legacyCosignMessage(st5.hash))), i0]), goodClaim);
await check(G1, "Co-signature by another member than the debtor", "BadCosignature", () => court("claim", [S, OPSIG, cosign(A, st5.hash), i0]), goodClaim);
const ecdsaCosig = secp256k1.sign(Buffer.from(keccak256(hx(cosignMessage(st5.hash, COURT))).slice(2), "hex"), d0.ecdsa, { prehash: false, format: "recovered" } as never) as unknown as Uint8Array;
await check(G1, "Co-signature made with the debtor's secp256k1 key (a stolen classical key)", "BadSignatureLength", () => court("claim", [S, OPSIG, hx(ecdsaCosig), i0]), goodClaim);
await check(G1, "Payment index outside the plan", "IndexOutOfRange", () => court("claim", [S, OPSIG, cosign(d0, st5.hash), 9]), goodClaim);
const early = synthetic(9001n, now + 3600), late = synthetic(9002n, now - 2 * 86400), fine = synthetic(9003n, now - 60);
const fineClaim = { what: "same synthetic statement with settleBy one minute ago", run: () => court("claim", [fine.bytes, fine.sig, fine.cosign, 0]) };
await check(G1, "Claim before settleBy", "TooEarly", () => court("claim", [early.bytes, early.sig, early.cosign, 0]), fineClaim);
await check(G1, "Claim after the 24 h claim window", "ClaimWindowClosed", () => court("claim", [late.bytes, late.sig, late.cosign, 0]), fineClaim);
const otherRollup = synthetic(9004n, now - 60, { rollupId: "setoff-2" }), otherChain = synthetic(9005n, now - 60, { chainId: "qorechain-vladi" });
await check(G1, "Statement for another rollup", "WrongRollup", () => court("claim", [otherRollup.bytes, otherRollup.sig, otherRollup.cosign, 0]), fineClaim);
await check(G1, "Statement for another chain (mainnet id)", "WrongChain", () => court("claim", [otherChain.bytes, otherChain.sig, otherChain.cosign, 0]), fineClaim);
await check(G1, "Lock the debtor's margin with a co-signature for another court", "BadCosignature", () => court("lock", [S, OPSIG, cosign(d0, st5.hash, V3), i0]), { what: "lock with the co-signature for this court", run: () => court("lock", [S, OPSIG, cosign(d0, st5.hash), i0]) });

// ---------------------------------------------------------------- disproofs (need an open claim on v4)
const G2 = "Disproofs (watchtower quorum)";
const i1 = 1;
const claimId = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "claimIdOf", args: [hx(st5.hash), i1] })) as Hex;
const claimState = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "getClaim", args: [claimId] })) as { status: number };
const posted = v5.paid.filter((p) => p.valid && p.paid.index === i1);
const att1 = posted.find((p) => p.by === w1.address), att2 = posted.find((p) => p.by === w2.address);
if (claimState.status !== 1) skip(G2, "All disproof attacks", "no open claim on court v4 for epoch 5 payment #1 at this time");
else if (!att1 || !att2) skip(G2, "All disproof attacks", "the two watchtowers have not both attested epoch 5 payment #1 yet");
else {
  const paid = hx(att1.message);
  const good = { what: "both watchtowers' real attestations", run: () => court("disprove", [claimId, paid, [w1.evm, w2.evm], [hx(att1.sig), hx(att2.sig)]]) };
  await check(G2, "One watchtower alone (quorum is 2)", "QuorumNotMet", () => court("disprove", [claimId, paid, [w2.evm], [hx(att2.sig)]]), good);
  await check(G2, "Second attester is not a watchtower (member-b signs the attestation)", "NotWatchtower", () => court("disprove", [claimId, paid, [w1.evm, B.evm], [hx(att1.sig), hx(sign(B.pqc.secretKey, att1.message))]]), good);
  await check(G2, "The same watchtower counted twice", "DuplicateSigner", () => court("disprove", [claimId, paid, [w1.evm, w1.evm], [hx(att1.sig), hx(att1.sig)]]), good);
  const wrong = encodePaid({ statementHash: st5.hash, index: 0, batchIndex: 9n });
  await check(G2, "Attestation for another payment of the statement", "AttestationMismatch", () => court("disprove", [claimId, hx(wrong), [w1.evm, w2.evm], [hx(sign(w1.pqc.secretKey, wrong)), hx(sign(w2.pqc.secretKey, wrong))]]), good);
  await check(G2, "Watchtower-2's slot carries a signature over other bytes", "BadAttestation", () => court("disprove", [claimId, paid, [w1.evm, w2.evm], [hx(att1.sig), hx(sign(w2.pqc.secretKey, wrong))]]), good);
}

// ---------------------------------------------------------------- margin and bond
const G3 = "Margin and bond";
const nonceA = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "withdrawNonce", args: [A.evm] })) as bigint;
const amt = parseEther("1");
const wmsg = (nonce: bigint) => withdrawMessage({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, court: COURT, member: A.evm, amountWei: amt, nonce });
const goodW = { what: "member-a's own ML-DSA-87 signature with the current nonce", run: () => court("requestWithdrawal", [A.evm, amt, nonceA, hx(sign(A.pqc.secretKey, wmsg(nonceA)))]) };
await check(G3, "Member-a's margin withdrawal signed with member-b's ML-DSA-87 key", "BadMemberSignature", () => court("requestWithdrawal", [A.evm, amt, nonceA, hx(sign(B.pqc.secretKey, wmsg(nonceA)))]), goodW);
await check(G3, "Withdrawal replayed with a stale or future nonce", "BadNonce", () => court("requestWithdrawal", [A.evm, amt, nonceA + 1n, hx(sign(A.pqc.secretKey, wmsg(nonceA + 1n)))]), goodW);
const ecdsaW = secp256k1.sign(Buffer.from(keccak256(hx(wmsg(nonceA))).slice(2), "hex"), A.ecdsa, { prehash: false, format: "recovered" } as never) as unknown as Uint8Array;
await check(G3, "Withdrawal signed with member-a's secp256k1 key", "BadSignatureLength", () => court("requestWithdrawal", [A.evm, amt, nonceA, hx(ecdsaW)]), goodW);
const bondNonce = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "bondNonce" })) as bigint;
const bmsg = bondOutMessage({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, court: COURT, amountWei: amt, nonce: bondNonce });
await check(G3, "Operator bond withdrawal signed by a watchtower", "BadOperatorSignature", () => court("requestBondWithdrawal", [amt, bondNonce, hx(sign(w1.pqc.secretKey, bmsg))]), { what: "signed by the operator", run: () => court("requestBondWithdrawal", [amt, bondNonce, hx(sign(operator.pqc.secretKey, bmsg))]) });

// ---------------------------------------------------------------- equivocation
const G4 = "Equivocation";
const v4ep = r.epochs.get(4n)?.agreed;
await check(G4, "The same statement submitted twice", "NotEquivocation", () => court("slashEquivocation", [S, OPSIG, S, OPSIG]));
if (v4ep) await check(G4, "Two statements of different epochs (4 and 5)", "NotEquivocation", () => court("slashEquivocation", [hx(v4ep.bytes), hx(v4ep.sig), S, OPSIG]));
const forgedSecond = synthetic(5n, Number(st5.statement.settleBy), { count: 9 });
await check(G4, "A second epoch-5 statement whose signature is not the operator's", "BadOperatorSignature", () => court("slashEquivocation", [S, OPSIG, forgedSecond.bytes, hx(sign(B.pqc.secretKey, Buffer.from(forgedSecond.bytes.slice(2), "hex")))]));

// ---------------------------------------------------------------- AnchorVerifier
const G5 = "AnchorVerifier";
const { anchors } = (await getJson<{ anchors: { layer_height: string; state_root: string; validator_set_hash: string | null; transaction_count: string; compressed_state_proof: string | null; pqc_aggregate_signature: string }[] }>(`/qorechain/multilayer/v1/anchors/${ROLLUP_ID}`)) ?? { anchors: [] };
const b64 = (s: string | null) => `0x${s ? Buffer.from(s, "base64").toString("hex") : ""}` as Hex;
const a0 = anchors[0];
if (!a0) skip(G5, "All anchor attacks", "no anchor found");
else {
  const args = (root: Hex, sig: Hex) => [BigInt(a0.layer_height), root, b64(a0.validator_set_hash), BigInt(a0.transaction_count), b64(a0.compressed_state_proof), sig];
  const real = b64(a0.state_root), sigA = b64(a0.pqc_aggregate_signature);
  const verify = async (root: Hex, sig: Hex): Promise<Outcome> => ((await pub.readContract({ address: VERIFIER, abi: anchorVerifierAbi, functionName: "verifyAnchor", args: args(root, sig) as never })) ? { ok: true } : { ok: false, error: "false" });
  const flipped = `${real.slice(0, -2)}${real.endsWith("00") ? "01" : "00"}` as Hex;
  const goodA = { what: "the real anchor", run: () => verify(real, sigA) };
  await check(G5, `Anchor ${a0.layer_height} with one state-root byte flipped`, "false", () => verify(flipped, sigA), goodA);
  const anchorBytes = (await pub.readContract({ address: VERIFIER, abi: anchorVerifierAbi, functionName: "signBytes", args: args(real, sigA).slice(0, 5) as never })) as Hex;
  const other = hx(sign(w1.pqc.secretKey, Buffer.from(anchorBytes.slice(2), "hex")));
  await check(G5, "Anchor signed by another registered key (a watchtower), not the rollup creator", "false", () => verify(real, other), goodA);
  await check(G5, `Recording anchor ${a0.layer_height} a second time`, "AlreadyRecorded", () => simulate(VERIFIER, anchorVerifierAbi, "recordAnchor", args(real, sigA)));
}

// ---------------------------------------------------------------- report
const pass = rows.filter((x) => x.result === "PASS").length, fail = rows.filter((x) => x.result === "FAIL").length, skipped = rows.filter((x) => x.result === "SKIP").length;
const when = new Date().toISOString();
writeFileSync(`${root}evidence/redteam.json`, JSON.stringify({ when, court: COURT, anchorVerifier: VERIFIER, pass, fail, skipped, rows }, null, 2) + "\n");
let md = `# Live red-team replay (${when.slice(0, 16)} UTC)\n\n\`npm run redteam\` in \`ops/\`. Every attack is an \`eth_call\` against the **deployed** ClearingCourt v4 \`${COURT}\` and AnchorVerifier \`${VERIFIER}\` on qorechain-diana, built from real setoff-1 data (epoch statements, the operator's signatures, the watchtowers' posted attestations, the members' registered keys). Nothing is broadcast. Each attack has an honest control on the same data that must be accepted, so a refusal comes from the rule under test. Synthetic statements use epochs ≥ 9000 and are never posted. The scheduled CI job \`verify-testnet\` re-runs it every 6 hours.\n\n**${pass} passed, ${fail} failed, ${skipped} skipped.**\n`;
for (const g of [...new Set(rows.map((x) => x.group))]) {
  md += `\n## ${g}\n\n| Attack | Expected | Observed | Honest control | Control | Result |\n|---|---|---|---|---|---|\n`;
  for (const x of rows.filter((y) => y.group === g)) md += `| ${x.attack} | \`${x.expected}\` | \`${x.observed}\` | ${x.control} | ${x.controlObserved} | ${x.result} |\n`;
}
md += `\nThe same rules are covered by the Foundry suite (\`contracts/test\`) against mock precompiles; this replay shows them holding against the real \`pqcVerify\` / \`pqcKeyStatus\` on testnet. Attacks that actually happened on chain are in [\`statement-drill.md\`](statement-drill.md), [\`court.md\`](court.md), [\`fraud-drill-3.md\`](fraud-drill-3.md) and [\`qday-twin.md\`](qday-twin.md).\n`;
writeFileSync(`${root}evidence/redteam.md`, md);
log(`${pass} passed, ${fail} failed, ${skipped} skipped → evidence/redteam.md`);
process.exit(fail ? 1 : 0);

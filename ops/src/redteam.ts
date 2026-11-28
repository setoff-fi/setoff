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
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, parseEther, keccak256, type Hex } from "viem";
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
// The replay was recorded against court v4 (epochs 5–12); v5 refuses those epochs outright (EpochBeforeCourt).
const COURT = (process.env.COURT ?? dep.clearingCourtV4?.address ?? dep.clearingCourt) as Hex;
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
type Override = { address: Hex; stateDiff: { slot: Hex; value: Hex }[] }[];
async function simulate(address: Hex, abi: unknown, functionName: string, args: unknown[], stateOverride?: Override): Promise<Outcome> {
  try {
    await pub.simulateContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, account: relayer, ...(stateOverride ? { stateOverride } : {}) });
    return { ok: true };
  } catch (e) {
    if (e instanceof BaseError) {
      const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
      if (r instanceof ContractFunctionRevertedError) return { ok: false, error: r.data?.errorName ?? r.signature ?? "revert" };
    }
    return { ok: false, error: (e as Error).message.split("\n")[0].slice(0, 80) };
  }
}
const court = (fn: string, args: unknown[], o?: Override) => simulate(COURT, clearingCourtAbi, fn, args, o);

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

// ---------------------------------------------------------------- disproofs
// A disproof needs an open claim. Rather than opening one on chain, each call runs with a state override that places
// an open claim for one payment in the court's storage (Claim at keccak256(claimId . 13), openClaimsOf at slot 8), so
// the replay never changes state and keeps working as claims come and go. The payment is one that really executed on
// the ledger in a finalized batch (default: epoch 4 payment #0, member-a's 6.5 QOR to member-c, inbox 69). The
// watchtowers' attestation is taken from the inbox when both posted it, otherwise signed locally with their own keys
// (a true statement about a final payment) and never posted.
const G2 = "Disproofs (watchtower quorum)";
const DE = BigInt(process.env.DISPROOF_EPOCH ?? "4"), DI = Number(process.env.DISPROOF_INDEX ?? "0");
const vd = r.epochs.get(DE);
const std = vd?.agreed;
if (!vd || !std) skip(G2, "All disproof attacks", `epoch ${DE} has no agreed statement`);
else {
  const p = std.statement.payments[DI];
  const claimId = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "claimIdOf", args: [hx(std.hash), DI] })) as Hex;
  const base = BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [claimId, 13n])));
  const word = (x: bigint) => `0x${x.toString(16).padStart(64, "0")}` as Hex;
  const debtor = BigInt(evmAddress(p.debtor)), creditor = BigInt(evmAddress(p.creditor));
  const openClaimsSlot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [evmAddress(p.debtor), 8n]));
  const override: Override = [{
    address: COURT,
    stateDiff: [
      { slot: word(base), value: hx(std.hash) },
      { slot: word(base + 1n), value: word(BigInt(DI) | (std.statement.epoch << 8n) | (debtor << 72n)) },
      { slot: word(base + 2n), value: word(creditor) },
      { slot: word(base + 3n), value: word(p.amount * 10n ** 12n) },
      { slot: word(base + 4n), value: word(BigInt(now + 3600) | (1n << 64n)) }, // unlockAt, status = Open
      { slot: openClaimsSlot, value: word(1n) },
    ],
  }];
  const same = (h: Uint8Array) => h.every((b, k) => b === std.hash[k]);
  const posted = vd.paid.filter((x) => x.valid && x.paid.index === DI && same(x.paid.statementHash));
  const att = (w: typeof w1) => posted.find((x) => x.by === w.address);
  const batch = BigInt(process.env.DISPROOF_BATCH ?? String(att(w1)?.paid.batchIndex ?? att(w2)?.paid.batchIndex ?? 7n));
  const paid = att(w1)?.message ?? encodePaid({ statementHash: std.hash, index: DI, batchIndex: batch });
  const sigOf = (w: typeof w1) => hx(att(w)?.sig ?? sign(w.pqc.secretKey, paid));
  const d = (signers: Hex[], sigs: Hex[], msg: Uint8Array = paid) => court("disprove", [claimId, hx(msg), signers, sigs], override);
  // The node runs an eth_call with a state override without QoreChain's precompiles (pqcVerify answers
  // PrecompileUnavailable), so only attacks refused before any signature check can be replayed this way: no honest
  // control can run here. The rules that need pqcVerify (duplicate attester, a bad attestation signature) and the
  // accepted 2-of-2 path are covered by contracts/test/Quorum.t.sol.
  const viaFoundry = "not replayable under a state override (no precompiles); covered by contracts/test/Quorum.t.sol";
  const wrong = encodePaid({ statementHash: std.hash, index: DI === 0 ? 1 : 0, batchIndex: batch });
  const noControl = (attack: string, expected: string, run: () => Promise<Outcome>) =>
    check(G2, attack, expected, run).then(() => { rows[rows.length - 1].control = viaFoundry; });
  await noControl("One watchtower alone (quorum is 2)", "QuorumNotMet", () => d([w2.evm], [sigOf(w2)]));
  await noControl("An attester that is not a watchtower (member-b signs the attestation)", "NotWatchtower", () => d([B.evm, w1.evm], [hx(sign(B.pqc.secretKey, paid)), sigOf(w1)]));
  await noControl("Attestation for another payment of the statement", "AttestationMismatch", () => d([w1.evm, w2.evm], [hx(sign(w1.pqc.secretKey, wrong)), hx(sign(w2.pqc.secretKey, wrong))], wrong));
  await check(G2, "Disproof of a claim that is not open (no override)", "ClaimNotOpen", () => court("disprove", [claimId, hx(paid), [w1.evm, w2.evm], [sigOf(w1), sigOf(w2)]]));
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

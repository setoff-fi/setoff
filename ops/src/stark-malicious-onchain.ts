// Soundness on chain (docs/PROTOCOL.md §3.13): a MALICIOUS prover's proof pushed through ProofProbeV2 to
// NettingVerifierV2, which must refuse it with InvalidProof.
//
// The proof is core/scripts/stark-malicious-vector.ts's construction on the v2 parameters, for the real members
// (member-a, member-b, member-c): the public nets move 1 uqor from the first member to the second, so the trace built
// from the obligations violates exactly one AIR rule (the final per-member sums), and the prover, instead of refusing,
// commits to the low-degree part of the composition: every Merkle root, opening, FRI layer and the proof of work are
// consistent. The statement (drill epoch 1,000,000, which no opening will reach; never posted to the inbox) has the
// plan of the forged nets, the operator signs it and every member signs cosign2 over its C and member order: the worst
// case, everyone colluding. So every check before the STARK passes and only the STARK can refuse it.
// With --v4: the same attack on NettingVerifierV4 through ProofProbeV4 (PARAMS_V4: salted leaves, 120 distinct queries,
// the proof bound to the deployed verifier's address), 20 obligations (the 64-slot commitment) and cosign3 for court
// v9. Before sending, the script checks that the forged proof's commitments are all consistent (every trace, (H, R) and
// FRI Merkle path opens against its root, the proof of work holds), so the only thing wrong is the AIR identity at z.
//   npm run stark:malicious [-- --v4]  (operator machine, between clearing cycles; relayer transactions only)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, decodeEventLog, defineChain, http, toFunctionSelector, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, cosign2Message, cosign3Message, encodeStatement, hexToBytes, paymentPlan, sha256, sign, type Opening, type SignedObligation } from "@setoff/core";
import { PARAMS_V2, PARAMS_V4, evmMember, proofWords, proveEpoch, securityOf, verifyEpochProof, type Proof } from "@setoff/core/stark";
import { leafHash, verifyPath } from "../../core/src/stark/merkle.ts";
import { nets as netsOf } from "@setoff/core";
import { proofProbeV2Abi } from "./abi/ProofProbeV2.ts";
import { nettingVerifierV2Abi } from "./abi/NettingVerifierV2.ts";
import { nettingVerifierV4Abi } from "./abi/NettingVerifierV4.ts";
import { proofProbeV4Abi } from "./abi/ProofProbeV4.ts";
import { connectRole, CHAIN_ID } from "./chain.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import type { Role } from "./keys.ts";
import { log } from "./util.ts";

if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) throw new Error("a clearing cycle is running (cycle.lock): run after it");
const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const V4 = process.argv.includes("--v4");
const probeDep = V4 ? dep.proofProbeV4 : dep.proofProbeV2, verifierDep = V4 ? dep.nettingVerifierV4 : dep.nettingVerifierV2;
if (!probeDep?.address || !verifierDep?.address) throw new Error(`no verifier / probe ${V4 ? "v4" : "v2"} in deployments`);
const probe = probeDep.address as Hex;
const verifier = verifierDep.address as Hex;
const probeAbi = (V4 ? proofProbeV4Abi : proofProbeV2Abi) as typeof proofProbeV2Abi;
const params = V4 ? PARAMS_V4 : PARAMS_V2;
const tag = V4 ? "v4" : "v2";
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const EPOCH = 1_000_000n;
const hx = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;

const roles: Role[] = ["member-a", "member-b", "member-c"];
const accs = await Promise.all(roles.map((r) => connectRole(r)));
const [a, b, c] = accs.map((x) => x.address);
const opening: Opening = {
  chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch: EPOCH, settleBy: 1_700_000_000n,
  members: accs.map((x, i) => ({ member: x.address, accountId: new Uint8Array(32).fill(i + 1) })),
};
const o = (debtor: string, creditor: string, amount: bigint) => ({ debtor, creditor, amount }) as unknown as SignedObligation;
const four = [o(a, b, 4_250_000n), o(b, c, 1_900_000n), o(c, a, 3_100_000n), o(a, c, 750_000n)];
// v4: 20 obligations (five rounds of the four), so C is the 64-slot commitment
const obligations = V4 ? Array.from({ length: 20 }, (_, i) => o(four[i % 4].debtor, four[i % 4].creditor, four[i % 4].amount + BigInt(i))) : four;
const forged = netsOf(obligations);
forged.set(a, forged.get(a)! - 1n);
forged.set(b, forged.get(b)! + 1n);
const statementBytes = encodeStatement({
  chainId: opening.chainId, rollupId: opening.rollupId, epoch: EPOCH, settleBy: opening.settleBy,
  obligationsHash: sha256(new Uint8Array(0)), count: obligations.length, payments: paymentPlan(forged),
});
const statementHash = sha256(statementBytes);
const t0 = Date.now();
const domain = V4 ? { chainId: 9800n, verifier: hexToBytes(verifier.slice(2)) } : undefined;
const ep = proveEpoch({ opening, obligations, statementBytes, epochKey: sha256(new TextEncoder().encode("malicious drill")), params, domain, testOnlyForgedNets: forged, onStep: (s) => log(`  ${s} (${((Date.now() - t0) / 1000).toFixed(1)} s)`) });
const local = verifyEpochProof(ep);
if (local.ok) throw new Error("the TypeScript verifier accepted the malicious proof");
log(`malicious proof built (${((Date.now() - t0) / 1000).toFixed(1)} s); TypeScript refuses it: ${local.reason}`);
if (!/out-of-domain/.test(local.reason)) throw new Error(`expected the out-of-domain check to refuse it, got ${local.reason}`);
/** Every opening of the forged proof against its committed root: all must hold (the forgery is consistently committed). */
function consistency(p: Proof) {
  let paths = 0;
  for (const q of p.queries) {
    const tl = leafHash(q.traceSalt === undefined ? q.trace : [q.traceSalt, ...q.trace]);
    const hl = leafHash(q.hrSalt === undefined ? q.hr : [q.hrSalt, ...q.hr]);
    if (!verifyPath(p.traceRoot, tl, q.index, q.tracePath) || !verifyPath(p.hrRoot, hl, q.index, q.hrPath)) throw new Error("trace/(H, R) path");
    paths += 2;
    let idx = q.index;
    q.layers.forEach((l, k) => {
      const leaf = idx % (1 << l.path.length);
      if (!verifyPath(p.friRoots[k], leafHash(l.pair), leaf, l.path)) throw new Error(`FRI layer ${k} path`);
      paths++;
      idx = leaf;
    });
  }
  return { queries: p.queries.length, merklePathsVerified: paths, distinctPositions: new Set(p.queries.map((q) => q.index)).size };
}
const consistent = consistency(ep.proof);
log(`the forged proof is consistently committed: ${consistent.merklePathsVerified} Merkle paths open against their roots over ${consistent.queries} queries (${consistent.distinctPositions} distinct positions); only the AIR identity at z fails`);
const words = proofWords(ep.proof);
const imageId = hexToBytes(readFileSync(`${root}prover/ONCHAIN_IMAGE_ID`, "utf8").trim());
const court = verifierDep.court as string;
const opAcc = await connectRole("operator");
const opSig = sign(opAcc.pqcKeypair.secretKey, statementBytes);
const msg = (V4 ? cosign3Message : cosign2Message)(statementHash, court, ep.pub.commitment, ep.members, imageId);
const onChainMsg = (await pub.readContract({ address: verifier, abi: (V4 ? nettingVerifierV4Abi : nettingVerifierV2Abi) as never, functionName: "cosignMessage" as never, args: [hx(statementHash), ep.pub.commitment, ep.members.map(evmMember)] as never })) as Hex;
if (onChainMsg !== hx(msg)) throw new Error("the co-signature bytes differ from the verifier's");
const memberSigs = ep.members.map((m) => (m ? hx(sign(accs[[a, b, c].indexOf(m)].pqcKeypair.secretKey, msg)) : ("0x" as Hex)));

const acc = await relayerAccount();
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const send = async (functionName: string, args: readonly unknown[], gas: bigint) => {
  const hash = await wallet.writeContract({ address: probe, abi: probeAbi, functionName: functionName as never, args: args as never, gas, chain, account: wallet.account } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${functionName} reverted ${hash}`);
  return { tx: hash, gasUsed: String(rc.gasUsed), block: String(rc.blockNumber) };
};
const id = hx(sha256(new TextEncoder().encode(`malicious-${tag}:${bytesToHex(statementHash)}`)));
const already = Number((await pub.readContract({ address: probe, abi: probeAbi, functionName: "stagedLength", args: [acc.evm as Hex, id] })) as bigint);
const stages = [];
const CHUNK = 1534;
for (let i = already; i < words.length; i += CHUNK) {
  const chunk = words.slice(i, i + CHUNK);
  const s = await send("stage", [id, chunk], BigInt(10_400 * chunk.length + 1_000_000));
  log(`  staged words ${i}..${Math.min(i + CHUNK, words.length)} ${s.tx} (gas ${s.gasUsed})`);
  stages.push(s);
}
const nets = ep.pub.nets;
const t = await send("probe", [hx(statementBytes), ep.members.map(evmMember), nets, ep.pub.commitment, hx(opSig), memberSigs, id], V4 ? 30_000_000n : 29_000_000n);
const rc = await pub.getTransactionReceipt({ hash: t.tx });
const refused = rc.logs.map((l) => { try { return decodeEventLog({ abi: probeAbi, data: l.data, topics: l.topics }); } catch { return undefined; } })
  .find((d) => d?.eventName === "ProveRefused") as { args: { selector: Hex; gasBefore: bigint } } | undefined;
const invalidProof = toFunctionSelector("InvalidProof()");
if (refused?.args.selector !== invalidProof) throw new Error(`expected ProveRefused(InvalidProof ${invalidProof}), got ${refused ? refused.args.selector : "no refusal"} (${t.tx})`);
log(`malicious proof refused by NettingVerifier${V4 ? "V4" : "V2"} with InvalidProof ${t.tx} (gas ${t.gasUsed}, ${refused.args.gasBefore} gas passed to the verifier)`);
const out = {
  what: `a malicious prover's proof (nets forged by 1 uqor; the trace violates the final-sum rule; every commitment, opening, FRI layer and the proof of work consistent), operator and all three members signing, through ProofProbe${V4 ? "V4" : "V2"}`,
  consistency: consistent, count: obligations.length,
  epoch: Number(EPOCH), statement: hx(statementBytes), statementHash: hx(statementHash), members: ep.members, nets: nets.map(String),
  commitment: "0x" + ep.pub.commitment.toString(16).padStart(64, "0"), proofWords: words.length, tsRejection: local.reason,
  verifier, probe, stagedId: id, stageTxs: stages, tx: t.tx, gasUsed: t.gasUsed, block: t.block, refusedWith: "InvalidProof", selector: invalidProof,
  gasBefore: String(refused.args.gasBefore), params, security: securityOf(params),
};
mkdirSync(`${root}evidence/stark`, { recursive: true });
writeFileSync(`${root}evidence/stark/onchain-malicious-${tag}.json`, JSON.stringify(out, null, 2) + "\n");
log(`wrote evidence/stark/onchain-malicious-${tag}.json`);

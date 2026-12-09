// Proves an epoch's netting with the zero-knowledge STARK (docs/PROTOCOL.md §3.13) and verifies it on chain:
//   npm run stark:onchain -- <epoch>            prove, stage the proof, NettingVerifier.proveStaged
// Epochs of court v12 go to NettingVerifierV7 (docs/V7-DESIGN.md): V6's proof, transcript and checks, verified over
// several transactions because the chain refuses any transaction asking for more than 16,777,216 gas (since 8 Dec):
// `begin` (every signature, the transcript, the out-of-domain check, the query indices), then `queries` in batches of
// QUERY_BATCH (60), the last of which writes the record. A run that stopped half way resumes the open session.
//   … --tamper (V7)   FIRST stage the proof with one trace value of the first query flipped under another id, `begin`
//                     it (the header is honest, so it opens), and RevertProbe records `queriesFrom` refused: InvalidProof
// Epochs of court v11 go to NettingVerifierV6 with PARAMS_V6 (docs/V6-DESIGN.md): no slot's debtor is public; the proof
// exposes C (two elements) and each member slot's debt-set root, and proveStaged checks every listed member's cosign6
// over C and the eight roots (one ML-DSA-87 signature per member, pqcVerify through DebtorSignatures.verifyAt); no
// attestLeaves. The script refuses to submit unless C and the roots equal its own recomputation and every member's
// cosign6 (from the inbox) signed exactly them. Refusals go through RevertProbe:
//   … --forge-set      before the honest proof: the same staged proof with two members' debt-set roots swapped, every
//                      member co-signing the swapped set (signatures made here, not posted), refused (InvalidProof)
// Epochs of court v10 go to NettingVerifierV5 with PARAMS_V5: the proof also exposes every obligation slot's leaf and
// debtor, and before proveStaged every debtor's ML-DSA-87 signature over its obligation's leaf (the v2 obligation's own
// signature, §3.2) is checked on chain by DebtorSignatures.attestLeaves, ten per transaction. Court v10's refusal before the proof and
// the refused forgeries are recorded through RevertProbe, whose event carries the decoded revert reason:
//   … --forge-debtor   before the honest attestations: a forged debtor signature (another member's key over the
//                      debtor's leaf) refused by attestLeaves (BadDebtorSignature), and the staged proof submitted
//                      without the debtors' signatures refused (MissingDebtorSignature)
//   … --old-key <role> before the honest attestations: <role>'s leaf signed with its previous (rotated-out) key,
//                      refused by attestLeaves (BadDebtorSignature: MemberKeys assigns the new key for this epoch)
// Epochs of court v9 go to NettingVerifierV4 with PARAMS_V4 (v3's AIR, salted leaves, distinct queries, the proof bound
// to the verifier's chain id and address). Epochs of court v8 (from its firstEpoch) go to NettingVerifierV3 with PARAMS_V3 (8 members, 64 obligations, 80
// queries, 26 bits) and every listed member's cosign3 (kind 12); epochs of court v7 to NettingVerifierV2 with PARAMS_V2
// (4 members, 16 obligations) and cosign2 (kind 10). For both, the proof is staged as data contracts and proveStaged
// carries the operator's statement signature and EVERY listed member's co-signature over (court, H(statement), C,
// members, imageId), read from the inbox; the script refuses to submit unless each member signed exactly the C and
// member order of this proof. Earlier epochs keep v1 (36, 22).
//   npm run stark:onchain -- <epoch> --dry      prove and verify locally only
//   … --tamper   FIRST stage the proof with one word flipped through ProofProbe; the probe must record InvalidProof
//   … --gate     also lock payment 0 through NettingGate (proven) and try the previous epoch (unproven: reverts)
//   … --refuse-first  first send court v6 `lock` for payment 0 before the proof exists (must revert NettingNotProven)
// The operator reads the epoch (it holds every epoch key), signs "SETOFF/v1/netproof" | H(statement) | C with its
// ML-DSA-87 key (locally, no operator transaction), and the relayer submits. Nothing about the obligations is
// written anywhere: the evidence file holds the public statement, the nets (public in the plan), the commitment and
// the transactions.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, decodeErrorResult, decodeEventLog, defineChain, http, toFunctionSelector, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveNativeAccount, derivePqcCanonical } from "@qorechain/sdk";
import { bytesToHex, concat, hexToBytes, keyHash, leafMessage, leafOfObligation, sha256, sign } from "@setoff/core";
import {
  LOG_BLOWUP, PARAMS_V1, PARAMS_V2, PARAMS_V3, PARAMS_V4, PARAMS_V5, PARAMS_V6, commitmentV6, cosign6Message, debtSetRoots, debtSetSalts, domainOf, evmMember, memberSlots,
  nettingCommitment, netproofMessage, proofWords, proveEpoch, securityOf, slotObligations, starkSalt, verifyEpochProof,
} from "@setoff/core/stark";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { nettingVerifierV2Abi } from "./abi/NettingVerifierV2.ts";
import { nettingVerifierV3Abi } from "./abi/NettingVerifierV3.ts";
import { nettingVerifierV4Abi } from "./abi/NettingVerifierV4.ts";
import { nettingVerifierV5Abi } from "./abi/NettingVerifierV5.ts";
import { nettingVerifierV6Abi } from "./abi/NettingVerifierV6.ts";
import { nettingVerifierV7Abi } from "./abi/NettingVerifierV7.ts";
import { revertProbeAbi } from "./abi/RevertProbe.ts";
import { debtorSignaturesAbi } from "./abi/DebtorSignatures.ts";
import { proofProbeV2Abi } from "./abi/ProofProbeV2.ts";
import { proofProbeV3Abi } from "./abi/ProofProbeV3.ts";
import { proofProbeV4Abi } from "./abi/ProofProbeV4.ts";
import { nettingGateAbi } from "./abi/NettingGate.ts";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { proofProbeAbi } from "./abi/ProofProbe.ts";
import { replayAs } from "./epoch.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import { roleSeed } from "./keys.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const epochArg = BigInt(process.argv[2] ?? NaN);
/** Court v12's epochs: NettingVerifierV7 (V6's proof and checks, over begin + queries transactions under the gas cap). */
const V7 = !!dep.clearingCourtV12?.address && !!dep.nettingVerifierV7?.address && epochArg >= BigInt(dep.clearingCourtV12.firstEpoch);
/** Court v11's epochs, and v12's: PARAMS_V6, debtors hidden behind the members' debt-set roots, cosign6. */
const V6 = V7 || (!!dep.clearingCourtV11?.address && !!dep.nettingVerifierV6?.address && epochArg >= BigInt(dep.clearingCourtV11.firstEpoch));
/** Court v10's epochs: NettingVerifierV5 (PARAMS_V5, every debtor's leaf signature checked on chain, keys from MemberKeys). */
const V5 = !V6 && !!dep.clearingCourtV10?.address && !!dep.nettingVerifierV5?.address && epochArg >= BigInt(dep.clearingCourtV10.firstEpoch);
/** Court v8's epochs are proven by NettingVerifierV3 (PARAMS_V3, cosign3), court v7's by V2 (PARAMS_V2, cosign2); earlier ones by v1. */
const V4 = V6 || V5 || (!!dep.clearingCourtV9?.address && !!dep.nettingVerifierV4?.address && epochArg >= BigInt(dep.clearingCourtV9.firstEpoch));
/** v3 or v4: eight member slots and cosign3. */
const V3 = V4 || (!!dep.clearingCourtV8?.address && !!dep.nettingVerifierV3?.address && epochArg >= BigInt(dep.clearingCourtV8.firstEpoch));
const V2 = !V3 && !!dep.clearingCourtV7?.address && !!dep.nettingVerifierV2?.address && epochArg >= BigInt(dep.clearingCourtV7.firstEpoch)
  && (dep.clearingCourtV7.lastEpoch === undefined || epochArg <= BigInt(dep.clearingCourtV7.lastEpoch));
/** v2 or v3: the members' co-signatures, the operator's statement signature, data-contract staging. */
const COSIGNED = V2 || V3;
const version = V7 ? 7 : V6 ? 6 : V5 ? 5 : V4 ? 4 : V3 ? 3 : V2 ? 2 : 1;
const params = V6 ? PARAMS_V6 : V5 ? PARAMS_V5 : V4 ? PARAMS_V4 : V3 ? PARAMS_V3 : V2 ? PARAMS_V2 : PARAMS_V1;
const abi = (V7 ? nettingVerifierV7Abi : V6 ? nettingVerifierV6Abi : V5 ? nettingVerifierV5Abi : V4 ? nettingVerifierV4Abi : V3 ? nettingVerifierV3Abi : V2 ? nettingVerifierV2Abi : nettingVerifierAbi) as readonly unknown[];
const liveCourt = V7 ? dep.clearingCourtV12 : V6 ? dep.clearingCourtV11 : V5 ? dep.clearingCourtV10 : V4 ? dep.clearingCourtV9 : V3 ? dep.clearingCourtV8 : dep.clearingCourtV7;
const courtName = V7 ? "v12" : V6 ? "v11" : V5 ? "v10" : V4 ? "v9" : V3 ? "v8" : V2 ? "v7" : "v6";
const verifierAddress = (V7 ? dep.nettingVerifierV7?.address : V6 ? dep.nettingVerifierV6?.address : V5 ? dep.nettingVerifierV5?.address : V4 ? dep.nettingVerifierV4?.address : V3 ? dep.nettingVerifierV3?.address : V2 ? dep.nettingVerifierV2?.address : dep.nettingVerifier?.address) as Hex;
const cosignForm = V6 ? "cosign6" : V3 ? "cosign3" : "cosign2";
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
/** Words per staging transaction: the public RPC refuses request bodies past ~128 KB (≈ 64 KB of calldata) and a
 *  transaction may ask for at most 30M gas (1200 words ≈ 28M). */
const CHUNK = COSIGNED ? 1534 : 1200; // v2/v3: two data contracts of 767 words per transaction (≈ 49 KB of calldata)
/**
 * The RPC caps eth_call / eth_estimateGas at 5M gas, below what staging (≈ 22.7k gas per new storage word) and
 * proveStaged need, so those are sent unsimulated with explicit limits; the chain charges at least half the limit, so
 * the limits are kept close to the measured costs.
 */
const stageGas = (words: number) => BigInt((COSIGNED ? 10_000 : 23_000) * words + (COSIGNED ? 600_000 : 400_000));
/** v3's proveStaged executes ≈ 17.7M with 8 members (Foundry 16.3M + ≈ 0.15M per pqcVerify on chain). */
const PROVE_GAS = V6 ? 30_000_000n : V5 ? 30_000_000n : V4 ? 30_000_000n : V3 ? 28_000_000n : V2 ? 26_000_000n : 30_000_000n; // v4: 120 queries, ≈ 25M
/**
 * V7: `begin` executes ≈ 7.1M in Foundry (pqcVerify mocked) and 60 queries ≈ 9.5M (10.3M for the batch that writes the
 * record); every limit stays under the chain's 16,777,216 per transaction.
 */
const TX_CAP = 16_777_216n;
const BEGIN_GAS = 12_000_000n;
const QUERY_BATCH = Number(process.env.QUERY_BATCH ?? 60);
const QUERIES_GAS = BigInt(process.env.QUERIES_GAS ?? 14_000_000);
if (V7 && (BEGIN_GAS > TX_CAP || QUERIES_GAS > TX_CAP)) throw new Error("a V7 gas limit over the chain's transaction cap");
/** In the tampered run: trace value 12 of the first query (Q0 + 12; Q0 = 123 in v1/v2, 165 in v3). */
const Q0 = 2 + domainOf(params).FRI_LAYERS + 2 * domainOf(params).air.WIDTH + 1 + 32 + 1;
const TAMPERED_WORD = Q0 + 12 + (V4 ? 1 : 0); // v4: the leaf salt comes first
/** Debtor signatures per attestLeaves transaction (10 × 4,627 bytes ≈ 47 KB of calldata, under the RPC's request size). */
const ATTEST_BATCH = 10;

const epoch = epochArg;
const dry = process.argv.includes("--dry");
if (process.argv[2] === undefined) throw new Error("usage: npm run stark:onchain -- <epoch> [--dry]");

const r = await replayAs("operator");
const v = r.epochs.get(epoch);
if (!v?.opening || !v.readable) throw new Error(`epoch ${epoch}: not readable by the operator`);
const st = v.agreed;
if (!st) throw new Error(`epoch ${epoch}: no statement equal to the one its obligations imply`);
const obligations = v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation);
const key = r.epochKeys.find((k) => k.epoch === epoch)?.key;
if (!key) throw new Error(`epoch ${epoch}: no epoch key`);

const t0 = Date.now();
// v4: the proof is for this verifier on this chain only
const domain = V4 ? { chainId: 9800n, verifier: hexToBytes(verifierAddress.slice(2)) } : undefined;
const ep = proveEpoch({ opening: v.opening, obligations, statementBytes: st.bytes, epochKey: key, params, domain, onStep: (s) => log(`  ${s} (${((Date.now() - t0) / 1000).toFixed(1)} s)`) });
const provingMs = Date.now() - t0;
const local = verifyEpochProof(ep);
if (!local.ok) throw new Error(`the proof does not verify locally: ${local.reason}`);
const slots = memberSlots(v.opening);
if (V6) {
  // C (two elements) and every member slot's debt-set root, as each member recomputes them from the inbox and the key
  const so = slotObligations(slots, obligations);
  const [c0, c1] = commitmentV6(so, starkSalt(key));
  if (c0 !== ep.pub.commitment || c1 !== ep.pub.commitment1) throw new Error("C differs from the members' recomputation");
  if (debtSetRoots(so, debtSetSalts(key)).some((x, i) => x !== ep.pub.roots![i])) throw new Error("the debt-set roots differ from the members' recomputation");
} else if (nettingCommitment(v.opening, obligations, key) !== ep.pub.commitment) throw new Error("commitment differs from the members' recomputation");
if (ep.members.some((m, i) => m !== (slots[i] ?? ""))) throw new Error("proof members differ from the opening's trading members (audit H-1)");
const words = proofWords(ep.proof);
const statementHash = sha256(st.bytes);
log(`epoch ${epoch}: ${obligations.length} obligations, ${slots.length} members, proof ${words.length * 32} bytes (v${version}: ${params.queries} queries, ${params.grindingBits} bits), proved in ${(provingMs / 1000).toFixed(1)} s, verified locally`);

const hx = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;
// v5: every active slot i is obligation i; its proven leaf must be the leaf its debtor signed (the v2 obligation)
const slotsArg = V5 ? { leaves: ep.pub.leaves!, debtors: ep.pub.debtors!.map(BigInt) } : undefined;
if (V5) {
  const ctx = { slots, epochKey: key };
  obligations.forEach((o, i) => {
    if (o.version !== 2) throw new Error(`epoch ${epoch}: obligation ${i} is not a v2 obligation (court v10 needs the debtor's leaf signature)`);
    if (leafOfObligation(o, ctx) !== ep.pub.leaves![i]) throw new Error(`epoch ${epoch}: obligation ${i}'s leaf differs from the proof's`);
    if (slots[ep.pub.debtors![i] - 1] !== o.debtor) throw new Error(`epoch ${epoch}: slot ${i}'s debtor differs`);
  });
}
const args = {
  statement: hx(st.bytes),
  members: ep.members.map(evmMember),
  nets: ep.pub.nets,
  commitment: ep.pub.commitment,
};
const out: Record<string, unknown> = {
  epoch: Number(epoch),
  confidential: !v.members.includes(dep.observer),
  statementHash: hx(statementHash),
  obligationsHash: hx(st.statement.obligationsHash),
  count: obligations.length,
  members: ep.members,
  nets: ep.pub.nets.map(String),
  commitment: "0x" + ep.pub.commitment.toString(16).padStart(64, "0"),
  proofBytes: words.length * 32,
  provingSeconds: Math.round(provingMs / 100) / 10,
  verifierVersion: version,
  ...(V6 ? { commitment1: "0x" + ep.pub.commitment1!.toString(16).padStart(64, "0"), roots: ep.pub.roots!.map((x) => "0x" + x.toString(16).padStart(64, "0")), debtorsPublic: false } : {}),
  ...(V5 ? { leaves: ep.pub.leaves!.map((l) => "0x" + l.toString(16).padStart(64, "0")), debtors: ep.pub.debtors, debtorSignatures: obligations.length } : {}),
  security: { ...securityOf(params), conjecturedBits: securityOf(params).conjectured, queries: params.queries, blowup: 1 << LOG_BLOWUP, grindingBits: params.grindingBits, field: "Stark252 (p = 2^251 + 17·2^192 + 1)", hash: "Keccak-256" },
};

/** The relayer sends; `expectRevert` sends with a fixed gas limit (no simulation) and requires the revert. */
async function sender() {
  const acc = await relayerAccount();
  const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
  const send = async (address: Hex, a: readonly unknown[], functionName: string, contract: readonly unknown[] = abi, gas?: bigint) => {
    const hash = gas
      ? await wallet.writeContract({ address, abi: contract as never, functionName: functionName as never, args: a as never, gas, chain, account: wallet.account } as never)
      : await wallet.writeContract((await pub.simulateContract({ address, abi: contract as never, functionName: functionName as never, args: a as never, account: wallet.account })).request);
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`${functionName} reverted ${hash}`);
    return { tx: hash, gasUsed: String(rc.gasUsed), block: String(rc.blockNumber) };
  };
  const expectRevert = async (address: Hex, a: readonly unknown[], functionName: string, contract: readonly unknown[], gas: bigint) => {
    const hash = await wallet.writeContract({ address, abi: contract as never, functionName: functionName as never, args: a as never, gas, chain, account: wallet.account } as never);
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== "reverted") throw new Error(`${functionName} did not revert ${hash}`);
    return { tx: hash, gasUsed: String(rc.gasUsed), block: String(rc.blockNumber), status: "reverted" };
  };
  return { acc, send, expectRevert };
}

if (!dry) {
  if (!dep.nettingVerifier?.address) throw new Error("no NettingVerifier in deployments (npm run stark:deploy)");
  const address = verifierAddress;
  const imageId = hexToBytes(readFileSync(`${root}prover/ONCHAIN_IMAGE_ID`, "utf8").trim());
  let opSig: Uint8Array;
  let memberSigs: Hex[] = [];
  if (COSIGNED) {
    // v2/v3: the operator's signature over the statement (posted in the inbox) and every listed member's cosign2/cosign3.
    opSig = st.sig;
    const live = String(liveCourt.address).toLowerCase();
    memberSigs = ep.members.map((m) => {
      if (!m) return "0x" as Hex;
      const c = v.cosigns.get(m);
      if (!c?.valid || c.form !== cosignForm || c.court?.toLowerCase() !== live) throw new Error(`epoch ${epoch}: ${m} has no ${cosignForm} naming court ${courtName} ${live}`);
      if (c.statementHash !== bytesToHex(statementHash)) throw new Error(`epoch ${epoch}: ${m} co-signed another statement`);
      if (c.commitment !== ep.pub.commitment) throw new Error(`epoch ${epoch}: ${m} attested another commitment than the proof's`);
      if (V6 && (c.commitment1 !== ep.pub.commitment1 || c.roots?.length !== 16 || c.roots.some((x, i) => x !== ep.pub.roots![i]))) throw new Error(`epoch ${epoch}: ${m} co-signed another C or other debt-set roots than the proof's`);
      if (JSON.stringify(c.members) !== JSON.stringify(ep.members)) throw new Error(`epoch ${epoch}: ${m} co-signed another member order`);
      if (c.imageId !== bytesToHex(imageId)) throw new Error(`epoch ${epoch}: ${m} co-signed another image ID`);
      return hx(c.sig);
    });
    out.cosignatures = ep.members.filter(Boolean).map((m) => ({ member: m, seq: String(v.cosigns.get(m)!.seq), sigSha256: hx(sha256(v.cosigns.get(m)!.sig)) }));
  } else {
    const { mnemonic, index } = roleSeed("operator");
    const opAcc = await deriveNativeAccount(mnemonic, { accountIndex: index });
    const opSecret = derivePqcCanonical(opAcc.address, mnemonic).secretKey;
    opSig = sign(opSecret, netproofMessage(statementHash, ep.pub.commitment, imageId));
  }
  const { acc, send, expectRevert } = await sender();
  const id = hx(statementHash);
  const stageAll = async (key: Hex, ws: bigint[]) => {
    const already = Number((await pub.readContract({ address, abi, functionName: "stagedLength", args: [acc.evm as Hex, key] })) as bigint);
    const txs = [];
    for (let i = already; i < ws.length; i += CHUNK) {
      const chunk = ws.slice(i, i + CHUNK);
      const s = await send(address, [key, chunk], "stage", abi, stageGas(chunk.length));
      log(`  staged words ${i}..${Math.min(i + CHUNK, ws.length)} ${s.tx} (gas ${s.gasUsed})`);
      txs.push(s);
    }
    return txs;
  };
  const proveArgs = (key: Hex, roots: bigint[] = ep.pub.roots ?? [], sigs: Hex[] = memberSigs) => (V6
    ? [args.statement, args.members, args.nets, [ep.pub.commitment, ep.pub.commitment1!], hx(opSig), sigs, roots, key]
    : V5
    ? [args.statement, args.members, args.nets, args.commitment, hx(opSig), memberSigs, slotsArg, key]
    : COSIGNED
    ? [args.statement, args.members, args.nets, args.commitment, hx(opSig), memberSigs, key]
    : [args.statement, args.members, args.nets, args.commitment, hx(opSig), key]) as readonly unknown[];
  const recBefore = (await pub.readContract({ address, abi, functionName: "proven", args: [id] })) as readonly [boolean, bigint, bigint, number, bigint];
  if (recBefore[0]) throw new Error(`epoch ${epoch} is already proven on chain`);
  // --refuse-first: court v6 is shown refusing this very statement before its proof exists. The call is simulated
  // first (the revert must be NettingNotProven, not anything else), then sent so the refusal is a transaction.
  const court = dep.clearingCourt as Hex;
  const courtCosig = () => {
    const debtor = st.statement.payments[0]?.debtor;
    const c = debtor ? v.cosigns.get(debtor) : undefined;
    if (!c?.valid || c.form !== (COSIGNED ? cosignForm : "court") || c.court?.toLowerCase() !== court.toLowerCase()) throw new Error(`epoch ${epoch}: no co-signature of payment 0's debtor naming court ${court}`);
    return hx(c.sig);
  };
  // v5: a refusal goes through RevertProbe, whose CallRefused event keeps the revert data, decoded here against the
  // target's ABI (a plain reverted transaction keeps none).
  const probeCall = async (target: Hex, data: Hex, targetAbi: readonly unknown[], minGas: bigint, gas: bigint) => {
    const probeAddr = dep.revertProbe?.address as Hex | undefined;
    if (!probeAddr) throw new Error("no RevertProbe in deployments");
    const t = await send(probeAddr, [target, data, minGas], "probe", revertProbeAbi as readonly unknown[], gas);
    const rc = await pub.getTransactionReceipt({ hash: t.tx });
    const ev = rc.logs.map((l) => { try { return decodeEventLog({ abi: revertProbeAbi as never, data: l.data, topics: l.topics }); } catch { return undefined; } })
      .find((d) => d?.eventName === "CallRefused" || d?.eventName === "CallAccepted") as { eventName: string; args: { revertData?: Hex } } | undefined;
    if (ev?.eventName !== "CallRefused") throw new Error(`probe: the call was not refused (${t.tx})`);
    const err = decodeErrorResult({ abi: targetAbi as never, data: ev.args.revertData! }) as { errorName: string; args?: readonly unknown[] };
    return { ...t, probe: probeAddr, revertData: ev.args.revertData!, error: err.errorName, errorArgs: (err.args ?? []).map(String) };
  };
  const { encodeFunctionData } = await import("viem");
  if ((V5 || V6) && process.argv.includes("--refuse-first")) try {
    const lockArgs = [args.statement, hx(st.sig), courtCosig(), 0] as const;
    const data = encodeFunctionData({ abi: clearingCourtAbi, functionName: "lock", args: lockArgs });
    const u = await probeCall(court, data, clearingCourtAbi as readonly unknown[], 1_000_000n, 3_000_000n);
    if (u.error !== "NettingNotProven" || u.errorArgs[0]?.toLowerCase() !== id.toLowerCase()) throw new Error(`court lock before the proof: expected NettingNotProven(${id}), got ${u.error}(${u.errorArgs})`);
    log(`court ${courtName} lock (epoch ${epoch}, payment 0) before the proof: RevertProbe recorded ${u.error}(${u.errorArgs[0]}) ${u.tx}`);
    out.refusedBeforeProof = { court, function: "lock", index: 0, via: "RevertProbe", ...u };
  } catch (e) {
    log(`  ! refusal before the proof not recorded: ${(e as Error).message.slice(0, 200)}`);
  }
  else if (process.argv.includes("--refuse-first")) try {
    const lockArgs = [args.statement, hx(st.sig), courtCosig(), 0] as const;
    const reason = await pub.simulateContract({ address: court, abi: clearingCourtAbi, functionName: "lock", args: lockArgs, account: acc.evm as Hex })
      .then(() => "accepted", (e: unknown) => `${(e as { cause?: { data?: { errorName?: string } } }).cause?.data?.errorName ?? ""} ${(e as Error).message}`);
    if (!reason.includes("NettingNotProven")) throw new Error(`court lock before the proof: expected NettingNotProven, got ${reason.slice(0, 200)}`);
    const u = await expectRevert(court, lockArgs, "lock", clearingCourtAbi, 600_000n);
    log(`court ${courtName} lock (epoch ${epoch}, payment 0) before the proof: reverted NettingNotProven ${u.tx} gas ${u.gasUsed}`);
    out.refusedBeforeProof = { court, function: "lock", index: 0, error: "NettingNotProven", ...u };
  } catch (e) {
    // The refusal is evidence, not a step of the proof: the proof still goes on chain.
    log(`  ! refusal before the proof not recorded: ${(e as Error).message.slice(0, 200)}`);
  }
  /** V7: the open verification session of (relayer, key), if any: its statement and next query. */
  const sessionOf = async (key: Hex) => {
    const [statement, next, open] = (await pub.readContract({ address, abi, functionName: "sessionOf", args: [acc.evm as Hex, key] })) as readonly [Hex, bigint, boolean];
    return { statement, next: Number(next), open };
  };
  /** V7: the transaction that began (relayer, key)'s session, when an earlier run began it (its VerificationBegun event). */
  const beginTxOf = async (key: Hex) => {
    const tip = await pub.getBlockNumber();
    const logs = await pub.getContractEvents({ address, abi: nettingVerifierV7Abi, eventName: "VerificationBegun", args: { statementHash: id, uploader: acc.evm as Hex, id: key }, fromBlock: tip > 9_999n ? tip - 9_999n : 0n, toBlock: tip });
    const l = logs[logs.length - 1];
    if (!l) return undefined;
    const rc = await pub.getTransactionReceipt({ hash: l.transactionHash });
    return { tx: l.transactionHash, gasUsed: String(rc.gasUsed), block: String(rc.blockNumber), resumed: true };
  };
  if (V7 && process.argv.includes("--tamper")) {
    // FIRST, while the statement is not proven yet: the same proof with one trace value of the first query flipped,
    // staged under another id. Its header is honest, so `begin` opens a session for it; then RevertProbe calls
    // `queriesFrom` on that session and records why it was refused. Only InvalidProof (a query of the STARK failed)
    // counts. The session stays open at query 0: no call can get past the tampered query.
    const bad = words.slice();
    bad[TAMPERED_WORD] ^= 1n;
    const badId = hx(sha256(concat(new TextEncoder().encode("tampered"), statementHash)));
    const badStages = await stageAll(badId, bad);
    const sess = await sessionOf(badId);
    const b = sess.open ? await beginTxOf(badId) : await send(address, proveArgs(badId), "begin", abi, BEGIN_GAS);
    if (b) log(`tampered proof (word ${TAMPERED_WORD} flipped): begin ${b.tx} (gas ${b.gasUsed}): its header is honest, the session opens`);
    const to = BigInt(Math.min(120, QUERY_BATCH));
    const data = encodeFunctionData({ abi: nettingVerifierV7Abi, functionName: "queriesFrom", args: [acc.evm as Hex, badId, 0n, to] });
    const t = await probeCall(address, data, abi, QUERIES_GAS - 2_000_000n, QUERIES_GAS);
    if (t.error !== "InvalidProof") throw new Error(`tampered proof: expected queriesFrom refused with InvalidProof, got ${t.error} (${t.tx})`);
    const after = await sessionOf(badId);
    if (!after.open || after.next !== 0) throw new Error(`tampered proof: the session moved to query ${after.next}`);
    log(`tampered proof: queriesFrom(0, ${to}) refused with ${t.error} ${t.tx} (gas ${t.gasUsed}); the session stays at query 0`);
    out.tampered = {
      word: TAMPERED_WORD, what: "trace value of column 12 at the first query", id: badId, stageTxs: badStages, beginTx: b,
      queries: { from: 0, to: Number(to) }, ...t, refusedWith: "InvalidProof", selector: toFunctionSelector("InvalidProof()"), sessionNextAfter: after.next, beforeHonestProof: true,
    };
  } else if (process.argv.includes("--tamper")) {
    // FIRST, while the statement is not proven yet: the same proof with one trace value of the first query flipped,
    // staged through ProofProbe, which calls proveStaged in try/catch and emits the revert selector. Only InvalidProof
    // (the STARK itself refused it) counts; any other reason (AlreadyProven, a signature, the plan) fails loudly.
    const probeAddr = V4 ? dep.proofProbeV4?.address : V3 ? dep.proofProbeV3?.address : V2 ? dep.proofProbeV2?.address : dep.proofProbe?.address;
    if (!probeAddr) throw new Error("no ProofProbe in deployments for this verifier");
    const probe = probeAddr as Hex;
    const probeAbi = (V4 ? proofProbeV4Abi : V3 ? proofProbeV3Abi : V2 ? proofProbeV2Abi : proofProbeAbi) as readonly unknown[];
    const bad = words.slice();
    bad[TAMPERED_WORD] ^= 1n;
    const badId = hx(sha256(concat(new TextEncoder().encode("tampered"), statementHash)));
    const already = Number((await pub.readContract({ address: probe, abi: probeAbi as never, functionName: "stagedLength" as never, args: [acc.evm as Hex, badId] as never })) as bigint);
    const badStages = [];
    // Through the probe the inner call gets only 63/64 of the gas and the words are copied once more: smaller chunks.
    const PROBE_CHUNK = COSIGNED ? 1534 : 1000;
    for (let i = already; i < bad.length; i += PROBE_CHUNK) {
      const chunk = bad.slice(i, i + PROBE_CHUNK);
      const s1 = await send(probe, [badId, chunk], "stage", probeAbi, (stageGas(chunk.length) * 104n) / 100n + 600_000n);
      log(`  staged tampered words ${i}..${Math.min(i + PROBE_CHUNK, bad.length)} ${s1.tx} (gas ${s1.gasUsed})`);
      badStages.push(s1);
    }
    const t = await send(probe, proveArgs(badId), "probe", probeAbi, V4 ? 30_000_000n : COSIGNED ? 29_000_000n : PROVE_GAS);
    const rc = await pub.getTransactionReceipt({ hash: t.tx });
    const refused = rc.logs.map((l) => { try { return decodeEventLog({ abi: probeAbi as never, data: l.data, topics: l.topics }); } catch { return undefined; } })
      .find((d) => d?.eventName === "ProveRefused") as { args: { selector: Hex } } | undefined;
    const invalidProof = toFunctionSelector("InvalidProof()");
    if (refused?.args.selector !== invalidProof) throw new Error(`tampered proof: expected ProveRefused(InvalidProof ${invalidProof}), got ${refused ? refused.args.selector : "no refusal"} (${t.tx})`);
    log(`tampered proof (word ${TAMPERED_WORD} flipped), statement not yet proven: refused with InvalidProof ${t.tx} gas ${t.gasUsed}`);
    out.tampered = { word: TAMPERED_WORD, what: "trace value of column 12 at the first query", probe, id: badId, stageTxs: badStages, ...t, refusedWith: "InvalidProof", selector: invalidProof, beforeHonestProof: true };
  }
  const stages = await stageAll(id, words);
  if (V6 && process.argv.includes("--forge-set")) try {
    // A forged debt-set assignment: two debtor members' roots swapped (each member's set given to the other), every
    // listed member co-signing the swapped set (their keys sign it here; nothing is posted), against the honest
    // staged proof. The signatures pass, so only the STARK can refuse it: InvalidProof.
    const owes = (m: number) => obligations.some((o) => o.debtor === slots[m]);
    const a = slots.findIndex((_, m) => owes(m)), b = slots.findIndex((_, m) => m > a && owes(m));
    if (a < 0 || b < 0) throw new Error("fewer than two debtor members");
    const forged = ep.pub.roots!.slice();
    [forged[2 * a], forged[2 * a + 1], forged[2 * b], forged[2 * b + 1]] = [forged[2 * b], forged[2 * b + 1], forged[2 * a], forged[2 * a + 1]];
    const { ROLES, roleKeys } = await import("./keys.ts");
    const { connectRole } = await import("./chain.ts");
    const imageIdBytes = imageId;
    const msg = cosign6Message(hexToBytes(String(liveCourt.address).slice(2)), statementHash, [ep.pub.commitment, ep.pub.commitment1!], ep.members.map((m) => hexToBytes(evmMember(m).slice(2))), forged, imageIdBytes);
    const forgedSigs: Hex[] = [];
    for (const m of ep.members) {
      if (!m) { forgedSigs.push("0x"); continue; }
      let role: (typeof ROLES)[number] | undefined;
      for (const r of ROLES) if ((await roleKeys(r)).address === m) role = r;
      if (!role) throw new Error(`no local role for ${m}`);
      forgedSigs.push(hx(sign((await connectRole(role)).pqcKeypair.secretKey, msg)));
    }
    // V7: refused at `begin` (the out-of-domain check binds the roots); V6 in its single proveStagedFrom
    const fdata = V7
      ? encodeFunctionData({ abi: nettingVerifierV7Abi, functionName: "beginFrom", args: [acc.evm as Hex, ...proveArgs(id, forged, forgedSigs)] as never })
      : encodeFunctionData({ abi: nettingVerifierV6Abi, functionName: "proveStagedFrom", args: [acc.evm as Hex, ...proveArgs(id, forged, forgedSigs)] as never });
    const f = V7 ? await probeCall(address, fdata, abi, BEGIN_GAS, BEGIN_GAS + 2_000_000n) : await probeCall(address, fdata, abi, 20_000_000n, 30_000_000n);
    if (f.error !== "InvalidProof") throw new Error(`swapped debt-set roots: expected InvalidProof, got ${f.error}`);
    log(`swapped debt-set roots (member slots ${a} and ${b}), co-signed by every member: refused ${f.error} ${f.tx} (gas ${f.gasUsed})`);
    out.forgedSet = { what: `the debt-set roots of member slots ${a} and ${b} swapped, every listed member's cosign6 over the swapped set`, slots: [a, b], cosignedBy: ep.members.filter(Boolean).length, ...f };
  } catch (e) {
    log(`  ! forged-set evidence not recorded: ${(e as Error).message.slice(0, 200)}`);
  }
  if (V5) {
    const sigAddr = dep.debtorSignatures?.address as Hex;
    if (!sigAddr) throw new Error("no DebtorSignatures in deployments");
    const debtorEvm = (i: number) => evmMember(slots[ep.pub.debtors![i] - 1]);
    if (process.argv.includes("--forge-debtor")) try {
      // 1. a forged debtor signature: slot 0's leaf signed with ANOTHER member's key, claimed as the debtor's
      const victim = slots[ep.pub.debtors![0] - 1];
      const { ROLES, roleKeys } = await import("./keys.ts");
      const otherAddr = slots.find((m) => m !== victim)!;
      let otherRole: (typeof ROLES)[number] | undefined;
      for (const r of ROLES) if ((await roleKeys(r)).address === otherAddr) otherRole = r;
      if (!otherRole) throw new Error(`no local role for ${otherAddr}`);
      const { connectRole } = await import("./chain.ts");
      const other = await connectRole(otherRole);
      const forged = sign(other.pqcKeypair.secretKey, leafMessage(st.statement, epoch, ep.pub.leaves![0]));
      const fdata = encodeFunctionData({ abi: debtorSignaturesAbi, functionName: "attestLeaves", args: [epoch, [debtorEvm(0)], [ep.pub.leaves![0]], [hx(forged)]] });
      const f = await probeCall(sigAddr, fdata, debtorSignaturesAbi as readonly unknown[], 1_000_000n, 3_000_000n);
      if (f.error !== "BadDebtorSignature") throw new Error(`forged debtor signature: expected BadDebtorSignature, got ${f.error}`);
      log(`forged debtor signature (slot 0 of ${victim}, signed by ${otherRole}): refused ${f.error}(${f.errorArgs.join(", ")}) ${f.tx}`);
      // 2. the staged proof, every other check passing, without the debtors' signatures
      const pdata = encodeFunctionData({ abi: nettingVerifierV5Abi, functionName: "proveStagedFrom", args: [acc.evm as Hex, ...proveArgs(id)] as never });
      const m = await probeCall(address, pdata, abi, 25_000_000n, 30_000_000n);
      if (m.error !== "MissingDebtorSignature") throw new Error(`proof without debtor signatures: expected MissingDebtorSignature, got ${m.error}`);
      log(`staged proof without the debtors' signatures: refused ${m.error}(${m.errorArgs.join(", ")}) ${m.tx}`);
      out.forgedDebtor = { slot: 0, debtor: victim, signedBy: otherRole, ...f };
      out.missingDebtorSignatures = m;
    } catch (e) {
      log(`  ! forged-debtor evidence not recorded: ${(e as Error).message.slice(0, 200)}`);
    }
    const oldIdx = process.argv.indexOf("--old-key");
    if (oldIdx > 0) try {
      const role = process.argv[oldIdx + 1] as never;
      const { roleKeys, roleSeed, pqcGeneration, pqcKeyGeneration } = await import("./keys.ts");
      const who = (await roleKeys(role)).address;
      const g = pqcGeneration(role);
      if (g < 1) throw new Error(`--old-key ${role}: its key was never rotated`);
      const i = obligations.findIndex((o) => o.debtor === who);
      if (i < 0) throw new Error(`--old-key ${role}: not a debtor in epoch ${epoch}`);
      const old = pqcKeyGeneration(who, roleSeed(role).mnemonic, g - 1);
      const sig = sign(old.secretKey, leafMessage(st.statement, epoch, ep.pub.leaves![i]));
      const odata = encodeFunctionData({ abi: debtorSignaturesAbi, functionName: "attestLeaves", args: [epoch, [debtorEvm(i)], [ep.pub.leaves![i]], [hx(sig)]] });
      const o = await probeCall(sigAddr, odata, debtorSignaturesAbi as readonly unknown[], 1_000_000n, 3_000_000n);
      if (o.error !== "BadDebtorSignature") throw new Error(`old key: expected BadDebtorSignature, got ${o.error}`);
      log(`${role}'s leaf signed with its rotated-out key (generation ${g - 1}): refused ${o.error} ${o.tx}`);
      out.oldKeyRefused = { role, member: who, slot: i, oldGeneration: g - 1, oldKeyHash: hx(keyHash(old.publicKey)), ...o };
    } catch (e) {
      log(`  ! old-key evidence not recorded: ${(e as Error).message.slice(0, 200)}`);
    }
    // every debtor's signature over its obligation's leaf, checked on chain (pqcVerify through MemberKeys.verifyAt)
    const attestTxs = [];
    for (let i = 0; i < obligations.length; i += ATTEST_BATCH) {
      const idx = Array.from({ length: Math.min(ATTEST_BATCH, obligations.length - i) }, (_, k) => i + k);
      const pending = [];
      for (const j of idx) {
        const at = (await pub.readContract({ address: sigAddr, abi: debtorSignaturesAbi, functionName: "attestedKeyHash", args: [(await pub.readContract({ address: sigAddr, abi: debtorSignaturesAbi, functionName: "attestationId", args: [epoch, debtorEvm(j), ep.pub.leaves![j]] })) as Hex] })) as Hex;
        if (/^0x0+$/.test(at)) pending.push(j);
      }
      if (!pending.length) continue;
      const a = await send(sigAddr, [epoch, pending.map(debtorEvm), pending.map((j) => ep.pub.leaves![j]), pending.map((j) => hx(obligations[j].sig))], "attestLeaves", debtorSignaturesAbi as readonly unknown[], BigInt(1_200_000 * pending.length + 1_000_000));
      log(`  attestLeaves slots ${pending[0]}..${pending[pending.length - 1]} (${pending.length} debtor signatures) ${a.tx} (gas ${a.gasUsed})`);
      attestTxs.push({ ...a, slots: pending });
    }
    out.attestTxs = attestTxs;
  }
  let p: { tx: Hex; gasUsed: string; block: string };
  let split: Record<string, unknown> | undefined;
  if (V7) {
    // begin (or resume the open session), then the queries in order; the last writes the record
    const sess = await sessionOf(id);
    if (sess.open && sess.statement.toLowerCase() !== id.toLowerCase()) throw new Error(`a session for another statement is open under id ${id}`);
    const b = sess.open ? await beginTxOf(id) : await send(address, proveArgs(id), "begin", abi, BEGIN_GAS);
    log(sess.open ? `NettingVerifierV7 session already open at query ${sess.next} (begun ${b?.tx ?? "earlier"})` : `NettingVerifierV7.begin ${b!.tx} block ${b!.block} gas ${b!.gasUsed}`);
    const queryTxs: { from: number; to: number; tx: Hex; gasUsed: string; block: string }[] = [];
    for (let from = sess.open ? sess.next : 0; from < 120; from += QUERY_BATCH) {
      const to = Math.min(120, from + QUERY_BATCH);
      const q = await send(address, [id, BigInt(from), BigInt(to)], "queries", abi, QUERIES_GAS);
      log(`NettingVerifierV7.queries(${from}, ${to}) ${q.tx} block ${q.block} gas ${q.gasUsed}`);
      queryTxs.push({ from, to, ...q });
    }
    const last = queryTxs[queryTxs.length - 1];
    const txs = [...(b ? [Number(b.gasUsed)] : []), ...queryTxs.map((q) => Number(q.gasUsed))];
    p = { tx: last.tx, block: last.block, gasUsed: String(txs.reduce((a, x) => a + x, 0)) };
    split = { beginTx: b?.tx, beginGas: b?.gasUsed, beginBlock: b?.block, queryTxs, verifyTxs: [...(b ? [b.tx] : []), ...queryTxs.map((q) => q.tx)], verifyGasMax: String(Math.max(...txs)), txCap: Number(TX_CAP) };
    log(`NettingVerifierV7: ${txs.length} transactions, ${p.gasUsed} gas in all, at most ${split.verifyGasMax} in one (cap ${TX_CAP})`);
  } else {
    p = await send(address, proveArgs(id), "proveStaged", abi, PROVE_GAS);
    log(`NettingVerifier.proveStaged ${p.tx} block ${p.block} gas ${p.gasUsed}`);
  }
  const rec = (await pub.readContract({ address, abi, functionName: "proven", args: [id] })) as readonly [boolean, bigint, bigint, number, bigint];
  if (!rec[0] || rec[1] !== ep.pub.commitment) throw new Error("not recorded as proven");
  // --old-key <role>, after the proof: the court refuses the role's payment lock co-signed with its rotated-out key
  // (court v10 judges the cosign3 by MemberKeys: the new key from the rotation's epoch on)
  const oldIdx2 = process.argv.indexOf("--old-key");
  if (V5 && oldIdx2 > 0) try {
    const role = process.argv[oldIdx2 + 1] as never;
    const { roleKeys, roleSeed, pqcGeneration, pqcKeyGeneration } = await import("./keys.ts");
    const who = (await roleKeys(role)).address;
    const k = st.statement.payments.findIndex((p) => p.debtor === who);
    if (k < 0) throw new Error(`${role} is no debtor of the plan`);
    const old = pqcKeyGeneration(who, roleSeed(role).mnemonic, pqcGeneration(role) - 1);
    const msg = (await pub.readContract({ address, abi, functionName: "cosignMessageOf", args: [id] })) as Hex;
    const oldCosig = sign(old.secretKey, hexToBytes(msg.slice(2)));
    const data = encodeFunctionData({ abi: clearingCourtAbi, functionName: "lock", args: [args.statement, hx(st.sig), hx(oldCosig), k] });
    const c = await probeCall(court, data, clearingCourtAbi as readonly unknown[], 1_000_000n, 3_000_000n);
    if (c.error !== "BadCosignature") throw new Error(`court lock with the old key: expected BadCosignature, got ${c.error}`);
    log(`court v10 lock of payment ${k} (debtor ${role}) co-signed with its rotated-out key: refused ${c.error} ${c.tx}`);
    out.courtOldKeyRefused = { role, payment: k, ...c };
  } catch (e) {
    log(`  ! court old-key evidence not recorded: ${(e as Error).message.slice(0, 200)}`);
  }
  Object.assign(out, {
    verifier: address, imageId: hx(imageId), stageTxs: stages, verifyTx: p.tx, verifyBlock: p.block, verifyGas: p.gasUsed, ...(split ?? {}),
    operatorSignatureSha256: hx(sha256(opSig)),
  });

  if (process.argv.includes("--gate")) {
    if (!dep.nettingGate?.address) throw new Error("no NettingGate in deployments");
    const gate = dep.nettingGate.address as Hex;
    const cosigOf = (view: typeof v, i: number) => {
      const debtor = view.agreed!.statement.payments[i].debtor;
      const c = view.cosigns.get(debtor);
      if (!c?.valid || c.form !== "court" || c.court?.toLowerCase() !== String(dep.nettingGate.court).toLowerCase()) throw new Error(`epoch ${view.epoch}: no co-signature of ${debtor} naming the gated court`);
      return hx(c.sig);
    };
    const g = await send(gate, [args.statement, hx(st.sig), cosigOf(v, 0), 0], "lock", nettingGateAbi);
    log(`NettingGate.lock (proven epoch ${epoch}, payment 0) ${g.tx} gas ${g.gasUsed}`);
    const prev = r.epochs.get(epoch - 1n);
    if (!prev?.agreed) throw new Error(`epoch ${epoch - 1n}: no agreed statement`);
    const u = await expectRevert(gate, [hx(prev.agreed.bytes), hx(prev.agreed.sig), cosigOf(prev, 0), 0], "lock", nettingGateAbi, 2_000_000n);
    log(`NettingGate.lock (unproven epoch ${epoch - 1n}) reverted ${u.tx}`);
    out.gate = { address: gate, court: dep.nettingGate.court, provenLock: g, unprovenLock: { epoch: Number(epoch - 1n), statementHash: hx(prev.agreed.hash), ...u } };
  }
}

mkdirSync(`${root}evidence/stark`, { recursive: true });
const file = `${root}evidence/stark/onchain-epoch-${epoch}${dry ? "-dry" : ""}.json`;
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
log(`wrote ${file.replace(root, "")}`);
if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) log("(a clearing cycle was running meanwhile; only relayer transactions were sent)");

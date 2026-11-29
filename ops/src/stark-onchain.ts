// Proves an epoch's netting with the zero-knowledge STARK (docs/PROTOCOL.md §3.13) and verifies it on chain:
//   npm run stark:onchain -- <epoch>            prove, stage the proof, NettingVerifier.proveStaged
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
import { createPublicClient, createWalletClient, decodeEventLog, defineChain, http, toFunctionSelector, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveNativeAccount, derivePqcCanonical } from "@qorechain/sdk";
import { bytesToHex, concat, hexToBytes, sha256, sign } from "@setoff/core";
import {
  CONJECTURED_SECURITY_BITS, GRINDING_BITS, QUERIES, LOG_BLOWUP, evmMember, nettingCommitment, netproofMessage, proofWords,
  proveEpoch, verifyEpochProof,
} from "@setoff/core/stark";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { nettingGateAbi } from "./abi/NettingGate.ts";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { proofProbeAbi } from "./abi/ProofProbe.ts";
import { replayAs } from "./epoch.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import { roleSeed } from "./keys.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const abi = nettingVerifierAbi;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
/** Words per staging transaction: the public RPC refuses request bodies past ~128 KB (≈ 64 KB of calldata) and a
 *  transaction may ask for at most 30M gas (1200 words ≈ 28M). */
const CHUNK = 1200;
/**
 * The RPC caps eth_call / eth_estimateGas at 5M gas, below what staging (≈ 22.7k gas per new storage word) and
 * proveStaged need, so those are sent unsimulated with explicit limits; the chain charges at least half the limit, so
 * the limits are kept close to the measured costs.
 */
const stageGas = (words: number) => BigInt(23_000 * words + 400_000);
const PROVE_GAS = 30_000_000n;
/** In the tampered run: trace value 12 of the first query (NettingStark.Q0 + 12). */
const TAMPERED_WORD = 123 + 12;

const epoch = BigInt(process.argv[2] ?? NaN);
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
const ep = proveEpoch({ opening: v.opening, obligations, statementBytes: st.bytes, epochKey: key, onStep: (s) => log(`  ${s} (${((Date.now() - t0) / 1000).toFixed(1)} s)`) });
const provingMs = Date.now() - t0;
const local = verifyEpochProof(ep);
if (!local.ok) throw new Error(`the proof does not verify locally: ${local.reason}`);
if (nettingCommitment(v.opening, obligations, key) !== ep.pub.commitment) throw new Error("commitment differs from the members' recomputation");
const words = proofWords(ep.proof);
const statementHash = sha256(st.bytes);
log(`epoch ${epoch}: ${obligations.length} obligations, proof ${words.length * 32} bytes, proved in ${(provingMs / 1000).toFixed(1)} s, verified locally`);

const hx = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;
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
  security: { conjecturedBits: CONJECTURED_SECURITY_BITS, queries: QUERIES, blowup: 1 << LOG_BLOWUP, grindingBits: GRINDING_BITS, field: "Stark252 (p = 2^251 + 17·2^192 + 1)", hash: "Keccak-256" },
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
  const address = dep.nettingVerifier.address as Hex;
  const imageId = hexToBytes(readFileSync(`${root}prover/IMAGE_ID`, "utf8").trim());
  const { mnemonic, index } = roleSeed("operator");
  const opAcc = await deriveNativeAccount(mnemonic, { accountIndex: index });
  const opSecret = derivePqcCanonical(opAcc.address, mnemonic).secretKey;
  const opSig = sign(opSecret, netproofMessage(statementHash, ep.pub.commitment, imageId));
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
  const proveArgs = (key: Hex) => [args.statement, args.members, args.nets, args.commitment, hx(opSig), key] as const;
  const recBefore = (await pub.readContract({ address, abi, functionName: "proven", args: [id] })) as readonly [boolean, bigint, bigint, number, bigint];
  if (recBefore[0]) throw new Error(`epoch ${epoch} is already proven on chain`);
  // --refuse-first: court v6 is shown refusing this very statement before its proof exists. The call is simulated
  // first (the revert must be NettingNotProven, not anything else), then sent so the refusal is a transaction.
  const court = dep.clearingCourt as Hex;
  const courtCosig = () => {
    const debtor = st.statement.payments[0]?.debtor;
    const c = debtor ? v.cosigns.get(debtor) : undefined;
    if (!c?.valid || c.form !== "court" || c.court?.toLowerCase() !== court.toLowerCase()) throw new Error(`epoch ${epoch}: no co-signature of payment 0's debtor naming court ${court}`);
    return hx(c.sig);
  };
  if (process.argv.includes("--refuse-first")) try {
    const lockArgs = [args.statement, hx(st.sig), courtCosig(), 0] as const;
    const reason = await pub.simulateContract({ address: court, abi: clearingCourtAbi, functionName: "lock", args: lockArgs, account: acc.evm as Hex })
      .then(() => "accepted", (e: unknown) => `${(e as { cause?: { data?: { errorName?: string } } }).cause?.data?.errorName ?? ""} ${(e as Error).message}`);
    if (!reason.includes("NettingNotProven")) throw new Error(`court v6 lock before the proof: expected NettingNotProven, got ${reason.slice(0, 200)}`);
    const u = await expectRevert(court, lockArgs, "lock", clearingCourtAbi, 600_000n);
    log(`court v6 lock (epoch ${epoch}, payment 0) before the proof: reverted NettingNotProven ${u.tx} gas ${u.gasUsed}`);
    out.refusedBeforeProof = { court, function: "lock", index: 0, error: "NettingNotProven", ...u };
  } catch (e) {
    // The refusal is evidence, not a step of the proof: the proof still goes on chain.
    log(`  ! refusal before the proof not recorded: ${(e as Error).message.slice(0, 200)}`);
  }
  if (process.argv.includes("--tamper")) {
    // FIRST, while the statement is not proven yet: the same proof with one trace value of the first query flipped,
    // staged through ProofProbe, which calls proveStaged in try/catch and emits the revert selector. Only InvalidProof
    // (the STARK itself refused it) counts; any other reason (AlreadyProven, a signature, the plan) fails loudly.
    if (!dep.proofProbe?.address) throw new Error("no ProofProbe in deployments (tsx src/deploy-proof-probe.ts)");
    const probe = dep.proofProbe.address as Hex;
    const bad = words.slice();
    bad[TAMPERED_WORD] ^= 1n;
    const badId = hx(sha256(concat(new TextEncoder().encode("tampered"), statementHash)));
    const already = Number((await pub.readContract({ address: probe, abi: proofProbeAbi, functionName: "stagedLength", args: [acc.evm as Hex, badId] })) as bigint);
    const badStages = [];
    // Through the probe the inner call gets only 63/64 of the gas and the words are copied once more: smaller chunks.
    const PROBE_CHUNK = 1000;
    for (let i = already; i < bad.length; i += PROBE_CHUNK) {
      const chunk = bad.slice(i, i + PROBE_CHUNK);
      const s1 = await send(probe, [badId, chunk], "stage", proofProbeAbi, (stageGas(chunk.length) * 104n) / 100n + 600_000n);
      log(`  staged tampered words ${i}..${Math.min(i + PROBE_CHUNK, bad.length)} ${s1.tx} (gas ${s1.gasUsed})`);
      badStages.push(s1);
    }
    const t = await send(probe, proveArgs(badId), "probe", proofProbeAbi, PROVE_GAS);
    const rc = await pub.getTransactionReceipt({ hash: t.tx });
    const refused = rc.logs.map((l) => { try { return decodeEventLog({ abi: proofProbeAbi, data: l.data, topics: l.topics }); } catch { return undefined; } })
      .find((d) => d?.eventName === "ProveRefused") as { args: { selector: Hex } } | undefined;
    const invalidProof = toFunctionSelector("InvalidProof()");
    if (refused?.args.selector !== invalidProof) throw new Error(`tampered proof: expected ProveRefused(InvalidProof ${invalidProof}), got ${refused ? refused.args.selector : "no refusal"} (${t.tx})`);
    log(`tampered proof (word ${TAMPERED_WORD} flipped), statement not yet proven: refused with InvalidProof ${t.tx} gas ${t.gasUsed}`);
    out.tampered = { word: TAMPERED_WORD, what: "trace value of column 12 at the first query", probe, id: badId, stageTxs: badStages, ...t, refusedWith: "InvalidProof", selector: invalidProof, beforeHonestProof: true };
  }
  const stages = await stageAll(id, words);
  const p = await send(address, proveArgs(id), "proveStaged", abi, PROVE_GAS);
  log(`NettingVerifier.proveStaged ${p.tx} block ${p.block} gas ${p.gasUsed}`);
  const rec = (await pub.readContract({ address, abi, functionName: "proven", args: [id] })) as readonly [boolean, bigint, bigint, number, bigint];
  if (!rec[0] || rec[1] !== ep.pub.commitment) throw new Error("not recorded as proven");
  Object.assign(out, {
    verifier: address, imageId: hx(imageId), stageTxs: stages, verifyTx: p.tx, verifyBlock: p.block, verifyGas: p.gasUsed,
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

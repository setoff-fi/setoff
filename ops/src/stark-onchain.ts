// Proves an epoch's netting with the zero-knowledge STARK (docs/PROTOCOL.md §3.13) and verifies it on chain:
//   npm run stark:onchain -- <epoch>            prove, stage the proof, NettingVerifier.proveStaged
//   npm run stark:onchain -- <epoch> --dry      prove and verify locally only
// The operator reads the epoch (it holds every epoch key), signs "SETOFF/v1/netproof" | H(statement) | C with its
// ML-DSA-87 key (locally, no operator transaction), and the relayer submits. Nothing about the obligations is
// written anywhere: the evidence file holds the public statement, the nets (public in the plan), the commitment and
// the transactions.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveNativeAccount, derivePqcCanonical } from "@qorechain/sdk";
import { bytesToHex, sha256, sign } from "@setoff/core";
import {
  CONJECTURED_SECURITY_BITS, GRINDING_BITS, QUERIES, LOG_BLOWUP, evmMember, nettingCommitment, netproofMessage, proofWords,
  proveEpoch, verifyEpochProof,
} from "@setoff/core/stark";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { replayAs } from "./epoch.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import { roleSeed } from "./keys.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const abi = nettingVerifierAbi;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
/** Words per staging transaction: the public RPC refuses request bodies past ~128 KB (≈ 64 KB of calldata). */
const CHUNK = 1500;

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

if (!dry) {
  if (!dep.nettingVerifier?.address) throw new Error("no NettingVerifier in deployments (tsx src/deploy-netting-verifier.ts)");
  const address = dep.nettingVerifier.address as Hex;
  const { mnemonic, index } = roleSeed("operator");
  const opAcc = await deriveNativeAccount(mnemonic, { accountIndex: index });
  const opSig = sign(derivePqcCanonical(opAcc.address, mnemonic).secretKey, netproofMessage(statementHash, ep.pub.commitment));
  const acc = await relayerAccount();
  const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
  const id = hx(statementHash);
  const send = async (functionName: string, a: readonly unknown[]) => {
    const { request } = await pub.simulateContract({ address, abi, functionName: functionName as never, args: a as never, account: wallet.account });
    const hash = await wallet.writeContract(request);
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`${functionName} reverted ${hash}`);
    return { hash, gasUsed: rc.gasUsed, block: rc.blockNumber };
  };
  const already = (await pub.readContract({ address, abi, functionName: "stagedLength", args: [acc.evm as Hex, id] })) as bigint;
  const stages = [];
  for (let i = Number(already); i < words.length; i += CHUNK) {
    const s = await send("stage", [id, words.slice(i, i + CHUNK)]);
    log(`  staged words ${i}..${Math.min(i + CHUNK, words.length)} ${s.hash} (gas ${s.gasUsed})`);
    stages.push({ tx: s.hash, gasUsed: String(s.gasUsed) });
  }
  const p = await send("proveStaged", [args.statement, args.members, args.nets, args.commitment, hx(opSig), id]);
  log(`NettingVerifier.proveStaged ${p.hash} block ${p.block} gas ${p.gasUsed}`);
  const rec = (await pub.readContract({ address, abi, functionName: "proven", args: [id] })) as [boolean, bigint, bigint, number, bigint];
  if (!rec[0] || rec[1] !== ep.pub.commitment) throw new Error("not recorded as proven");
  Object.assign(out, {
    verifier: address,
    stageTxs: stages,
    verifyTx: p.hash,
    verifyBlock: String(p.block),
    verifyGas: String(p.gasUsed),
    operatorSignatureSha256: hx(sha256(opSig)),
  });
}

mkdirSync(`${root}evidence/stark`, { recursive: true });
const file = `${root}evidence/stark/onchain-epoch-${epoch}${dry ? "-dry" : ""}.json`;
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
log(`wrote ${file.replace(root, "")}`);
if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) log("(a clearing cycle was running meanwhile; only relayer transactions were sent)");

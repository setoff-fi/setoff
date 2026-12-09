// Deploys court v12 with NettingVerifierV7, the way courts v8 to v11 were deployed (git history of this file): from
// the Foundry artifacts, through the relayer.
//   NettingVerifierV7 (docs/V7-DESIGN.md): NettingVerifierV6's checks on the same proof (AIR_V6, its transcript, its
//     layout, PARAMS_V6), verified over several transactions (`begin`, then `queries` in batches) because the chain
//     refuses any transaction asking for more than 16,777,216 gas since 8 Dec (V6's proveStaged needs ≈ 25.3M in one).
//     Built in its own Foundry profile: (cd ../contracts && FOUNDRY_PROFILE=v7 forge build), artifact in out-v7/.
//   DebtorSignatures: the same code as v10's and v11's, a new instance bound to court v12 (its signature judge).
//   ClearingCourtV10's bytecode, unchanged, as court v12: NettingVerifierV7 serves the views it reads (proven,
//     cosignMessageOf, memberKeys, signatures, keyOfHash). The verifier names the court, whose address is predicted
//     from the relayer's nonce (it is created right after the verifier).
//   RevertProbe (court v10's) is reused for every refusal of court v12 and NettingVerifierV7.
// Watchtowers: court v11's four seats (incl. watchtower-ci), quorum 2. memberKeys = MemberKeys (deployments).
// firstEpoch = the next epoch the operator will open. A short unscoped EVM window covers the creations, then the
// window is scoped again to at most 16 targets: three more targets are retired (`relayerWindowRetired`).
// Then bonds the operator (300 QOR) and funds the six trading members' margins (relayer-funded, LIMITS §7).
//   (cd ../contracts && forge build && FOUNDRY_PROFILE=v7 forge build) && tsx src/deploy-court.ts
// Run between clearing cycles: it refuses while ~/.config/setoff/cycle.lock exists, unless SETOFF_LOCK_OWNER matches
// its content.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, getContractAddress, http, parseAbi, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { LOG_BLOWUP, MEMBERS_V3, PARAMS_V6, SLOTS_V3, domainOf, proofWordCount, securityOf } from "@setoff/core/stark";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { roleKeys, type Role } from "./keys.ts";
import { replayAs } from "./epoch.ts";
import { TRADING } from "./personas.ts";
import { log } from "./util.ts";

const LOCK = `${homedir()}/.config/setoff/cycle.lock`;
const owner = process.env.SETOFF_LOCK_OWNER ?? process.env.OWNER ?? "";
if (existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() !== owner) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const artifact = (n: string, out = "out") => JSON.parse(readFileSync(`${root}contracts/${out}/${n}.sol/${n}.json`, "utf8"));
const courtArt = artifact("ClearingCourtV10"), nvArt = artifact("NettingVerifierV7", "out-v7"), sigArt = artifact("DebtorSignatures");
const imageId = `0x${readFileSync(`${root}prover/ONCHAIN_IMAGE_ID`, "utf8").trim()}` as Hex;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
if (dep.clearingCourtV12?.address) throw new Error(`court v12 already deployed at ${dep.clearingCourtV12.address}`);
const v11 = dep.clearingCourt as Hex;
if (v11.toLowerCase() !== String(dep.clearingCourtV11?.address).toLowerCase()) throw new Error("the live court is not court v11");
const memberKeys = dep.memberKeys?.address as Hex;
if (!memberKeys) throw new Error("no MemberKeys in deployments");
const read = <T>(functionName: string) => pub.readContract({ address: v11, abi: courtArt.abi, functionName }) as Promise<T>;

const r = await replayAs("operator");
const firstEpoch = [...r.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n) + 1n;
const roles = dep.clearingCourtV11.watchtowerRoles as string[];
const watchtowers = await Promise.all(roles.map(async (w) => evmAddress((await roleKeys(w as Role)).address) as Hex));
const v11Seats = (dep.clearingCourtV11.watchtowers as string[]).map((a) => a.toLowerCase());
if (watchtowers.some((w, i) => w.toLowerCase() !== v11Seats[i])) throw new Error("the watchtower seats differ from court v11's");
// the court pins every watchtower's registered ML-DSA-87 key in its constructor: each must be registered
for (const w of watchtowers) {
  const status = await pub.readContract({ address: "0x0000000000000000000000000000000000000a02", abi: parseAbi(["function pqcKeyStatus(address) view returns (bool, uint8, bytes, bool)"]), functionName: "pqcKeyStatus", args: [w] });
  if (!status[0] || status[1] !== 1 || !status[3]) throw new Error(`${w} has no registered ML-DSA-87 key`);
}
const operator = await read<Hex>("operator");
const quorum = Number(await read<number>("quorum"));
const [disputeWindow, withdrawalDelay, claimWindow] = await Promise.all([read<bigint>("disputeWindow"), read<bigint>("withdrawalDelay"), read<bigint>("claimWindow")]);

// Retired for v12 (their evidence is recorded; the relayer no longer sends to them): NettingVerifierV5 (epochs 43-54),
// court v10's DebtorSignatures (V5's attestLeaves) and NettingVerifierV6 (epochs 55-110; its one-transaction
// proveStaged no longer fits under the chain's transaction cap). Their courts stay in the window (margins and locks
// can still be withdrawn or released there).
const retiredKeys = [...(dep.relayerWindowRetired as string[]), "nettingVerifierV5", "debtorSignatures", "nettingVerifierV6"];
const retired = new Set(retiredKeys.map((k) => String(dep[k]?.address ?? dep[k] ?? "").toLowerCase()).filter(Boolean));

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as { allowedTargets?: string[] };
const known = Object.values(dep).flatMap((x) => {
  if (typeof x === "string") return [x];
  if (x && typeof x === "object" && typeof (x as { address?: unknown }).address === "string") return [(x as { address: string }).address];
  return [];
}).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() !== dep.relayer.evm.toLowerCase());
const kept = [...new Set([...(before.allowedTargets ?? []), ...known].map((t) => t.toLowerCase()))].filter((t) => !retired.has(t));
if (kept.length + 3 > 16) throw new Error(`${kept.length} kept window targets + 3 new ones, the maximum is 16: ${kept.join(", ")}`);
log(`relayer window: ${kept.length} targets kept, retired: ${retiredKeys.join(", ")}`);
await openWindow(acc, { blocks: 80, maxTxs: 3, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const nonce = await pub.getTransactionCount({ address: acc.evm as Hex, blockTag: "pending" });
const predictedCourt = getContractAddress({ from: acc.evm as Hex, nonce: BigInt(nonce + 2) });
log(`v12: firstEpoch ${firstEpoch}, watchtowers ${watchtowers.join(", ")} (${roles.join(", ")}), quorum ${quorum}; court predicted at ${predictedCourt}`);

const deploy = async (art: { abi: unknown; bytecode: { object: Hex } }, args: readonly unknown[], gas: bigint, what: string) => {
  const hash = await wallet.deployContract({ abi: art.abi as never, bytecode: art.bytecode.object, args: args as never, gas, chain, account: wallet.account } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${what} deploy failed ${hash}`);
  log(`${what} at ${rc.contractAddress} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);
  return { address: rc.contractAddress.toLowerCase() as Hex, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed) };
};
// every creation stays under the chain's 16,777,216-gas transaction cap
const sigs = await deploy(sigArt as never, [dep.chainId, dep.rollupId, predictedCourt, memberKeys], 4_000_000n, "DebtorSignatures (court v12)");
const nv = await deploy(nvArt as never, [dep.chainId, dep.rollupId, operator, imageId, predictedCourt, sigs.address], 9_000_000n, "NettingVerifierV7");
const court = await deploy(courtArt as never, [dep.chainId, dep.rollupId, operator, watchtowers, quorum, disputeWindow, withdrawalDelay, claimWindow, firstEpoch, nv.address, memberKeys], 8_000_000n, "ClearingCourt v12 (ClearingCourtV10 bytecode)");
if (court.address !== predictedCourt.toLowerCase()) throw new Error(`court v12 at ${court.address}, the verifier names ${predictedCourt}`);

const targets = [...kept, sigs.address, nv.address, court.address];
if (targets.length > 16) throw new Error(`${targets.length} window targets, the maximum is 16`);
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });

const send = async (functionName: string, fnArgs: unknown[], value: bigint, what: string) => {
  const h = await wallet.writeContract({ address: court.address, abi: courtArt.abi, functionName, args: fnArgs as never, value, chain });
  const x = await pub.waitForTransactionReceipt({ hash: h });
  log(`${what}: ${h} ${x.status}`);
  return h;
};
const bondTx = await send("bondOperator", [], parseEther("300"), "operator bond 300 QOR");
const margins: Record<string, string> = {};
const MARGIN: Record<string, string> = { "member-a": "40", "member-b": "40", "member-c": "40", "member-d": "20", "member-e": "20", "member-f": "20" };
for (const m of TRADING) margins[m] = await send("depositMargin", [evmAddress((await roleKeys(m as Role)).address)], parseEther(MARGIN[m] ?? "20"), `${m} margin ${MARGIN[m] ?? "20"} QOR`);

const d = domainOf(PARAMS_V6);
dep.clearingCourtV11 = { ...dep.clearingCourtV11, lastEpoch: Number(firstEpoch) - 1 };
dep.clearingCourt = court.address;
dep.clearingCourtDeployTx = court.deployTx;
dep.nettingVerifierV7 = {
  ...nv, imageId, court: court.address, memberKeys, debtorSignatures: sigs.address,
  starkParams: {
    blowup: 1 << LOG_BLOWUP, friLayers: d.FRI_LAYERS, queries: PARAMS_V6.queries, grindingBits: PARAMS_V6.grindingBits, seedTag: "SETOFF/v6/stark-netting",
    paramDigest: true, version: 6, logTrace: d.air.LOG_TRACE, width: d.air.WIDTH, members: MEMBERS_V3, slots: SLOTS_V3, proofWords: proofWordCount(PARAMS_V6),
    saltedLeaves: true, distinctQueries: true, deploymentInSeed: true, debtSetRoots: true, commitmentElements: 2, split: true,
  },
  security: securityOf(PARAMS_V6),
  artifact: "contracts/v7/src/NettingVerifierV7.sol (Foundry profile v7, out-v7/)",
  note: "NettingVerifierV7: NettingVerifierV6's checks on the same proof (AIR_V6, its transcript and seed tag, its layout, PARAMS_V6; the deployment in the seed is this address), verified over several transactions because the chain refuses any transaction asking for more than 16,777,216 gas: begin (scope, plan, the operator's and every member's cosign6 through DebtorSignatures.verifyAt, the transcript, the out-of-domain check, the proof of work, the 120 query indices), then queries(id, from, to) in order; the transaction that passes the 120th query writes V6's record and emits NettingProven. Staged words are frozen once begin ran. Proven epochs: this address's NettingProven events",
};
dep.clearingCourtV12 = {
  ...court, firstEpoch: Number(firstEpoch), watchtowers, watchtowerRoles: roles, quorum, nettingVerifier: nv.address, memberKeys, bondTx, margins,
  bytecode: "ClearingCourtV10",
  note: "court v12: ClearingCourtV10's bytecode, unchanged, deployed against NettingVerifierV7 (every signature judged by MemberKeys.keyHashFor(court, account, epoch, provenAt); the debtor's lock co-signature is its cosign6, naming court v12); watchtower-ci holds one of the four watchtower seats, quorum 2",
};
dep.debtorSignaturesV12 = { ...sigs, court: court.address, memberKeys, note: "DebtorSignatures (v10's code) bound to court v12: judges every signature NettingVerifierV7 checks by MemberKeys (keyHashFor / verifyAt); attestLeaves is not used" };
dep.clearingCourtParams = {
  ...dep.clearingCourtParams, watchtowers: watchtowers.length, quorum, firstEpoch: Number(firstEpoch),
  version: "v12 (ClearingCourtV10's bytecode on NettingVerifierV7: V6's proof, no debtor in the proof, per-member debt-set roots, every member's cosign6 over C (two elements) and the roots, keys from MemberKeys; verified over several transactions under the chain's 16,777,216-gas cap; 8 members, 64 obligations)",
};
dep.relayerWindowRetired = retiredKeys;
dep.relayerWindowNote = `the EVM window allows at most 16 targets: every contract of this file except ${retiredKeys.join(", ")} (retired; the relayer no longer sends to them)`;
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
log(`deployments: clearingCourt = v12 ${court.address}, verifier v7 ${nv.address}, DebtorSignatures ${sigs.address}; window scoped to ${targets.length} targets`);

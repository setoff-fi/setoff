// Deploys court v11 with NettingVerifierV6, the way courts v8 to v10 were deployed (git history of this file): from
// the Foundry artifacts, through the relayer.
//   NettingVerifierV6: PARAMS_V6 (v5's transcript knobs on AIR_V6, docs/V6-DESIGN.md): no obligation slot's debtor is
//     public; each member slot has a salted debt-set root R_m, and every listed member signs ONE cosign6 message
//     carrying C (two field elements) and all eight roots, checked with pqcVerify through DebtorSignatures.verifyAt
//     (MemberKeys); no attestLeaves.
//   DebtorSignatures: the same code as v10's, a new instance bound to court v11 (its signature judge; attestLeaves unused).
//   ClearingCourtV10's bytecode, unchanged, as court v11: NettingVerifierV6 serves the views it reads (proven,
//     cosignMessageOf, memberKeys, signatures, keyOfHash). The verifier names the court, whose address is predicted
//     from the relayer's nonce (it is created right after the verifier).
//   RevertProbe (court v10's) is reused for every refusal of court v11 and NettingVerifierV6.
// Watchtowers: court v10's four seats (incl. watchtower-ci), quorum 2. memberKeys = MemberKeys (deployments).
// firstEpoch = the next epoch the operator will open. A short unscoped EVM window covers the creations, then the
// window is scoped again to at most 16 targets: three more targets are retired (`relayerWindowRetired`).
// Then bonds the operator (300 QOR) and funds the six trading members' margins (relayer-funded, LIMITS §7).
//   (cd ../contracts && forge build) && tsx src/deploy-court.ts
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
const artifact = (n: string) => JSON.parse(readFileSync(`${root}contracts/out/${n}.sol/${n}.json`, "utf8"));
const courtArt = artifact("ClearingCourtV10"), nvArt = artifact("NettingVerifierV6"), sigArt = artifact("DebtorSignatures");
const imageId = `0x${readFileSync(`${root}prover/ONCHAIN_IMAGE_ID`, "utf8").trim()}` as Hex;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
if (dep.clearingCourtV11?.address) throw new Error(`court v11 already deployed at ${dep.clearingCourtV11.address}`);
const v10 = dep.clearingCourt as Hex;
if (v10.toLowerCase() !== String(dep.clearingCourtV10?.address).toLowerCase()) throw new Error("the live court is not court v10");
const memberKeys = dep.memberKeys?.address as Hex;
if (!memberKeys) throw new Error("no MemberKeys in deployments");
const read = <T>(functionName: string) => pub.readContract({ address: v10, abi: courtArt.abi, functionName }) as Promise<T>;

const r = await replayAs("operator");
const firstEpoch = [...r.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n) + 1n;
const roles = dep.clearingCourtV10.watchtowerRoles as string[];
const watchtowers = await Promise.all(roles.map(async (w) => evmAddress((await roleKeys(w as Role)).address) as Hex));
const v10Seats = (dep.clearingCourtV10.watchtowers as string[]).map((a) => a.toLowerCase());
if (watchtowers.some((w, i) => w.toLowerCase() !== v10Seats[i])) throw new Error("the watchtower seats differ from court v10's");
// the court pins every watchtower's registered ML-DSA-87 key in its constructor: each must be registered
for (const w of watchtowers) {
  const status = await pub.readContract({ address: "0x0000000000000000000000000000000000000a02", abi: parseAbi(["function pqcKeyStatus(address) view returns (bool, uint8, bytes, bool)"]), functionName: "pqcKeyStatus", args: [w] });
  if (!status[0] || status[1] !== 1 || !status[3]) throw new Error(`${w} has no registered ML-DSA-87 key`);
}
const operator = await read<Hex>("operator");
const quorum = Number(await read<number>("quorum"));
const [disputeWindow, withdrawalDelay, claimWindow] = await Promise.all([read<bigint>("disputeWindow"), read<bigint>("withdrawalDelay"), read<bigint>("claimWindow")]);

// Retired for v11 (their evidence is recorded; the relayer no longer sends to them): NettingVerifierV2 (epochs 29-34),
// NettingVerifierV3 (epochs 35-36) and ProofProbeV4 (V4's tampered-proof evidence). Their courts stay in the window
// (margins and locks can still be withdrawn or released there).
const retiredKeys = [...(dep.relayerWindowRetired as string[]), "nettingVerifierV2", "nettingVerifierV3", "proofProbeV4"];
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
log(`v11: firstEpoch ${firstEpoch}, watchtowers ${watchtowers.join(", ")} (${roles.join(", ")}), quorum ${quorum}; court predicted at ${predictedCourt}`);

const deploy = async (art: { abi: unknown; bytecode: { object: Hex } }, args: readonly unknown[], gas: bigint, what: string) => {
  const hash = await wallet.deployContract({ abi: art.abi as never, bytecode: art.bytecode.object, args: args as never, gas, chain, account: wallet.account } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${what} deploy failed ${hash}`);
  log(`${what} at ${rc.contractAddress} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);
  return { address: rc.contractAddress.toLowerCase() as Hex, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed) };
};
const sigs = await deploy(sigArt as never, [dep.chainId, dep.rollupId, predictedCourt, memberKeys], 4_000_000n, "DebtorSignatures (court v11)");
const nv = await deploy(nvArt as never, [dep.chainId, dep.rollupId, operator, imageId, predictedCourt, sigs.address], 9_000_000n, "NettingVerifierV6");
const court = await deploy(courtArt as never, [dep.chainId, dep.rollupId, operator, watchtowers, quorum, disputeWindow, withdrawalDelay, claimWindow, firstEpoch, nv.address, memberKeys], 8_000_000n, "ClearingCourt v11 (ClearingCourtV10 bytecode)");
if (court.address !== predictedCourt.toLowerCase()) throw new Error(`court v11 at ${court.address}, the verifier names ${predictedCourt}`);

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
dep.clearingCourtV10 = { ...dep.clearingCourtV10, lastEpoch: Number(firstEpoch) - 1 };
dep.clearingCourt = court.address;
dep.clearingCourtDeployTx = court.deployTx;
dep.nettingVerifierV6 = {
  ...nv, imageId, court: court.address, memberKeys, debtorSignatures: sigs.address,
  starkParams: {
    blowup: 1 << LOG_BLOWUP, friLayers: d.FRI_LAYERS, queries: PARAMS_V6.queries, grindingBits: PARAMS_V6.grindingBits, seedTag: "SETOFF/v6/stark-netting",
    paramDigest: true, version: 6, logTrace: d.air.LOG_TRACE, width: d.air.WIDTH, members: MEMBERS_V3, slots: SLOTS_V3, proofWords: proofWordCount(PARAMS_V6),
    saltedLeaves: true, distinctQueries: true, deploymentInSeed: true, debtSetRoots: true, commitmentElements: 2,
  },
  security: securityOf(PARAMS_V6),
  note: "NettingVerifierV6: V5's checks (8 trading members, 64 obligations, 120 distinct queries, salted leaves, the deployment in the seed, keys from MemberKeys) on AIR_V6: no obligation slot's debtor is public; per member slot a salted debt-set root R_m (two Stark252 elements), and every listed member's ML-DSA-87 cosign6 over C (two elements) and all eight roots, checked with pqcVerify (DebtorSignatures.verifyAt); no attestLeaves. Proven epochs: this address's NettingProven events",
};
dep.clearingCourtV11 = {
  ...court, firstEpoch: Number(firstEpoch), watchtowers, watchtowerRoles: roles, quorum, nettingVerifier: nv.address, memberKeys, bondTx, margins,
  bytecode: "ClearingCourtV10",
  note: "court v11: ClearingCourtV10's bytecode, unchanged, deployed against NettingVerifierV6 (every signature judged by MemberKeys.keyHashFor(court, account, epoch, provenAt); the debtor's lock co-signature is its cosign6); watchtower-ci holds one of the four watchtower seats, quorum 2",
};
dep.debtorSignaturesV11 = { ...sigs, court: court.address, memberKeys, note: "DebtorSignatures (v10's code) bound to court v11: judges every signature NettingVerifierV6 checks by MemberKeys (keyHashFor / verifyAt); attestLeaves is not used by V6" };
dep.clearingCourtParams = {
  ...dep.clearingCourtParams, watchtowers: watchtowers.length, quorum, firstEpoch: Number(firstEpoch),
  version: "v11 (ClearingCourtV10's bytecode on NettingVerifierV6: no debtor in the proof, per-member debt-set roots instead, every member's cosign6 over C (two elements) and the roots, keys from MemberKeys; 8 members, 64 obligations)",
};
dep.relayerWindowRetired = retiredKeys;
dep.relayerWindowNote = `the EVM window allows at most 16 targets: every contract of this file except ${retiredKeys.join(", ")} (retired; the relayer no longer sends to them)`;
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
log(`deployments: clearingCourt = v11 ${court.address}, verifier v6 ${nv.address}, DebtorSignatures ${sigs.address}; window scoped to ${targets.length} targets`);

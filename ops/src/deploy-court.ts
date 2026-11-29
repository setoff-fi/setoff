// Deploys court v10 with NettingVerifierV5 and RevertProbe, the way courts v8 and v9 were deployed (git history of this
// file): from the Foundry artifacts, through the relayer.
//   NettingVerifierV5: PARAMS_V5 (v4's transcript on AIR_V5): every obligation slot's leaf and debtor are public inputs,
//     every debtor's ML-DSA-87 signature over its obligation's leaf is checked on chain (attestLeaves), and every key
//     (operator, members, debtors) comes from MemberKeys (deployments `memberKeys`) instead of a pin on first use.
//   ClearingCourtV10: the ClearingCourt rules with every signature judged by MemberKeys.keyHashFor; the verifier names
//     the court, whose address is predicted from the relayer's nonce (it is created right after the verifier).
//   RevertProbe: records any refusal's revert data in a successful transaction (court v10's refusal before a proof,
//     the verifier's refusals of forged or missing debtor signatures).
// Watchtowers: court v9's three plus watchtower-ci (GitHub's runners, its own seed held only as a repository secret),
// quorum 2. firstEpoch = the next epoch the operator will open. A short unscoped EVM window covers the creations, then
// the window is scoped again to at most 16 targets: three more targets are retired (`relayerWindowRetired`).
// Then bonds the operator (300 QOR) and funds the trading members' margins.
//   (cd ../contracts && forge build) && tsx src/deploy-court.ts
// Run between clearing cycles: it refuses while ~/.config/setoff/cycle.lock exists, unless OWNER matches its content.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, getContractAddress, http, parseAbi, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { LOG_BLOWUP, MEMBERS_V3, PARAMS_V5, SLOTS_V3, domainOf, proofWordCount, securityOf } from "@setoff/core/stark";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { roleKeys, type Role } from "./keys.ts";
import { replayAs } from "./epoch.ts";
import { log } from "./util.ts";

const LOCK = `${homedir()}/.config/setoff/cycle.lock`;
if (existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() !== (process.env.OWNER ?? "")) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const artifact = (n: string) => JSON.parse(readFileSync(`${root}contracts/out/${n}.sol/${n}.json`, "utf8"));
const courtArt = artifact("ClearingCourtV10"), nvArt = artifact("NettingVerifierV5"), probeArt = artifact("RevertProbe"), sigArt = artifact("DebtorSignatures");
const v9Abi = artifact("ClearingCourt").abi;
const imageId = `0x${readFileSync(`${root}prover/ONCHAIN_IMAGE_ID`, "utf8").trim()}` as Hex;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
if (dep.clearingCourtV10?.address) throw new Error(`court v10 already deployed at ${dep.clearingCourtV10.address}`);
const v9 = dep.clearingCourt as Hex;
if (v9.toLowerCase() !== String(dep.clearingCourtV9?.address).toLowerCase()) throw new Error("the live court is not court v9");
const memberKeys = dep.memberKeys?.address as Hex;
if (!memberKeys) throw new Error("no MemberKeys in deployments");
const read = <T>(functionName: string) => pub.readContract({ address: v9, abi: v9Abi, functionName }) as Promise<T>;

const r = await replayAs("operator");
const firstEpoch = [...r.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n) + 1n;
const roles = [...(dep.clearingCourtV9.watchtowerRoles as string[]), "watchtower-ci"];
const watchtowers = await Promise.all(roles.map(async (w) => evmAddress((await roleKeys(w as Role)).address) as Hex));
if (evmAddress(dep.watchtowerCi.address).toLowerCase() !== watchtowers[watchtowers.length - 1].toLowerCase()) throw new Error("watchtower-ci's address differs from deployments");
// the court pins every watchtower's registered ML-DSA-87 key in its constructor: watchtower-ci's must be registered
const status = await pub.readContract({ address: "0x0000000000000000000000000000000000000a02", abi: parseAbi(["function pqcKeyStatus(address) view returns (bool, uint8, bytes, bool)"]), functionName: "pqcKeyStatus", args: [watchtowers[watchtowers.length - 1]] });
if (!status[0] || status[1] !== 1 || !status[3]) throw new Error("watchtower-ci has no registered ML-DSA-87 key");
const operator = await read<Hex>("operator");
const quorum = Number(await read<number>("quorum"));
const [disputeWindow, withdrawalDelay, claimWindow] = await Promise.all([read<bigint>("disputeWindow"), read<bigint>("withdrawalDelay"), read<bigint>("claimWindow")]);

// Retired for v10 (their evidence is recorded; the relayer no longer sends to them): ProofProbeV2 (V2's forgery
// evidence), court v3 (epoch 5's quorum disproof), court v4 (epochs 5-11) and NettingVerifier v1 (epochs 19-28).
const retiredKeys = [...(dep.relayerWindowRetired as string[]), "proofProbeV2", "clearingCourtV3", "clearingCourtV4", "nettingVerifier"];
const retired = new Set(retiredKeys.map((k) => String(dep[k]?.address ?? dep[k] ?? "").toLowerCase()).filter(Boolean));

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as { allowedTargets?: string[] };
const known = Object.values(dep).flatMap((x) => {
  if (typeof x === "string") return [x];
  if (x && typeof x === "object" && typeof (x as { address?: unknown }).address === "string") return [(x as { address: string }).address];
  return [];
}).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() !== dep.relayer.evm.toLowerCase());
const kept = [...new Set([...(before.allowedTargets ?? []), ...known].map((t) => t.toLowerCase()))].filter((t) => !retired.has(t));
if (kept.length + 4 > 16) throw new Error(`${kept.length} kept window targets + 4 new ones, the maximum is 16: ${kept.join(", ")}`);
log(`relayer window: ${kept.length} targets kept, retired: ${retiredKeys.join(", ")}`);
await openWindow(acc, { blocks: 80, maxTxs: 4, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const nonce = await pub.getTransactionCount({ address: acc.evm as Hex, blockTag: "pending" });
const predictedCourt = getContractAddress({ from: acc.evm as Hex, nonce: BigInt(nonce + 2) });
log(`v10: firstEpoch ${firstEpoch}, watchtowers ${watchtowers.join(", ")} (${roles.join(", ")}), quorum ${quorum}; court predicted at ${predictedCourt}`);

const deploy = async (art: { abi: unknown; bytecode: { object: Hex } }, args: readonly unknown[], gas: bigint, what: string) => {
  const hash = await wallet.deployContract({ abi: art.abi as never, bytecode: art.bytecode.object, args: args as never, gas, chain, account: wallet.account } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${what} deploy failed ${hash}`);
  log(`${what} at ${rc.contractAddress} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);
  return { address: rc.contractAddress.toLowerCase() as Hex, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed) };
};
const sigs = await deploy(sigArt as never, [dep.chainId, dep.rollupId, predictedCourt, memberKeys], 4_000_000n, "DebtorSignatures");
const nv = await deploy(nvArt as never, [dep.chainId, dep.rollupId, operator, imageId, predictedCourt, sigs.address], 10_000_000n, "NettingVerifierV5");
const court = await deploy(courtArt as never, [dep.chainId, dep.rollupId, operator, watchtowers, quorum, disputeWindow, withdrawalDelay, claimWindow, firstEpoch, nv.address, memberKeys], 8_000_000n, "ClearingCourt v10");
if (court.address !== predictedCourt.toLowerCase()) throw new Error(`court v10 at ${court.address}, the verifier names ${predictedCourt}`);
const probe = await deploy(probeArt as never, [], 1_000_000n, "RevertProbe");

const targets = [...kept, sigs.address, nv.address, court.address, probe.address];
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
const MARGIN: Record<string, string> = { "member-a": "40", "member-b": "40", "member-c": "40", "member-d": "20", "member-e": "20" };
for (const [m, q] of Object.entries(MARGIN)) margins[m] = await send("depositMargin", [evmAddress((await roleKeys(m as Role)).address)], parseEther(q), `${m} margin ${q} QOR`);

const d = domainOf(PARAMS_V5);
dep.clearingCourtV9 = { ...dep.clearingCourtV9, lastEpoch: Number(firstEpoch) - 1 };
dep.clearingCourt = court.address;
dep.clearingCourtDeployTx = court.deployTx;
dep.nettingVerifierV5 = {
  ...nv, imageId, court: court.address, memberKeys, debtorSignatures: sigs.address,
  starkParams: {
    blowup: 1 << LOG_BLOWUP, friLayers: d.FRI_LAYERS, queries: PARAMS_V5.queries, grindingBits: PARAMS_V5.grindingBits, seedTag: "SETOFF/v5/stark-netting",
    paramDigest: true, version: 5, logTrace: d.air.LOG_TRACE, width: d.air.WIDTH, members: MEMBERS_V3, slots: SLOTS_V3, proofWords: proofWordCount(PARAMS_V5),
    saltedLeaves: true, distinctQueries: true, deploymentInSeed: true, obligationLeaves: true,
  },
  security: securityOf(PARAMS_V5),
  note: "NettingVerifierV5: V4 (8 trading members, 64 obligations, 120 distinct queries, salted leaves, the deployment in the seed, every member's cosign3) whose STARK also exposes each obligation slot's leaf and debtor; every debtor's ML-DSA-87 signature over its obligation's leaf is checked on chain (attestLeaves, pqcVerify through MemberKeys.verifyAt) before the proof; every key from MemberKeys.keyHashFor (rotation enforced); a proven epoch raises MemberKeys' epoch floor. Proven epochs: this address's NettingProven events",
};
dep.clearingCourtV10 = {
  ...court, firstEpoch: Number(firstEpoch), watchtowers, watchtowerRoles: roles, quorum, nettingVerifier: nv.address, memberKeys, bondTx, margins,
  note: "court v10 (ClearingCourtV10.sol): the ClearingCourt rules with every signature judged by MemberKeys.keyHashFor(court, account, epoch, provenAt); NettingVerifierV5 fixed at deployment; watchtower-ci (GitHub's runners) holds one of the four watchtower seats, quorum 2",
};
dep.debtorSignatures = { ...sigs, court: court.address, memberKeys, note: "DebtorSignatures: judges every signature NettingVerifierV5 checks by MemberKeys (keyHashFor / verifyAt) and records the debtors' ML-DSA-87 signatures over their obligations' leaves (attestLeaves); stores rotated-out keys by hash (rememberKey)" };
dep.revertProbe = { ...probe, note: "RevertProbe: calls any contract and records the refusal's revert data (CallRefused) or the acceptance in a successful transaction" };
dep.clearingCourtParams = {
  ...dep.clearingCourtParams, watchtowers: watchtowers.length, quorum, firstEpoch: Number(firstEpoch),
  version: "v10 (NettingVerifierV5: every obligation's debtor signature checked on chain, keys from MemberKeys; 8 members, 64 obligations, salted leaves, distinct queries, the deployment in the seed, every member's cosign3 over C)",
};
dep.memberKeys = { ...dep.memberKeys, note: "MemberKeys: owner-less ML-DSA-87 key re-pinning per (court, account): the old key signs SETOFF/v1/rotate | court | account | oldKeyHash | newKeyHash | effectiveEpoch (pqcVerify), the new key must be the account's registry key (pqcKeyStatus, possession proven); court v10 and NettingVerifierV5 judge every signature by keyHashFor / verifyAt (courts v4-v9 and NettingVerifiers V1-V4 pin keys on first use)" };
dep.relayerWindowRetired = retiredKeys;
dep.relayerWindowNote = `the EVM window allows at most 16 targets: every contract of this file except ${retiredKeys.join(", ")} (retired; the relayer no longer sends to them)`;
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
log(`deployments: clearingCourt = v10 ${court.address}, verifier v5 ${nv.address}, RevertProbe ${probe.address}; window scoped to ${targets.length} targets`);

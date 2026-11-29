// Deploys court v9 with NettingVerifierV4 (v3's AIR with salted leaves, distinct queries and the deployment in the
// seed) and ProofProbeV4, the same way court v8 was deployed with NettingVerifierV3 (below; v8 stays as
// clearingCourtV8 with its lastEpoch). Court v8 and its verifier were deployed from the Foundry artifacts through the relayer: NettingVerifierV3 (PARAMS_V3: 8
// trading members, 64 obligations, 80 queries, 26 bits; every listed member's cosign3 over C and the eight ordered
// slots), ClearingCourt v8 (the same ClearingCourt source as v7, with that verifier fixed at deployment; the debtor's
// cosign3 from the verifier's record) and ProofProbeV3. The verifier names the court, whose address is predicted from
// the relayer's nonce (it is created right after), and the court's constructor checks that the verifier names it with
// the same operator, chain and rollup. A short unscoped EVM window covers the three creations, then the window is
// scoped again to every contract the relayer calls (at most 16 targets: the targets it had, every contract in
// deployments/ and the three new ones, minus the retired ones listed in `relayerWindowRetired`, which the relayer no
// longer sends to). v8 keeps v7's windows, watchtowers and quorum; firstEpoch = the next epoch the operator will open.
// Then bonds the operator (300 QOR) and funds each member's margin (40 QOR); v7 stays as clearingCourtV7 (lastEpoch set).
//   (cd ../contracts && forge build) && tsx src/deploy-court.ts
// Run between clearing cycles: it refuses while ~/.config/setoff/cycle.lock exists.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, getContractAddress, http, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { LOG_BLOWUP, MEMBERS_V3, PARAMS_V4, SLOTS_V3, domainOf, securityOf } from "@setoff/core/stark";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { roleKeys } from "./keys.ts";
import { replayAs } from "./epoch.ts";
import { log } from "./util.ts";

if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const artifact = (n: string) => JSON.parse(readFileSync(`${root}contracts/out/${n}.sol/${n}.json`, "utf8"));
const courtArt = artifact("ClearingCourt"), nvArt = artifact("NettingVerifierV4"), probeArt = artifact("ProofProbeV4");
const imageId = `0x${readFileSync(`${root}prover/ONCHAIN_IMAGE_ID`, "utf8").trim()}` as Hex;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
if (dep.clearingCourtV9?.address) throw new Error(`court v9 already deployed at ${dep.clearingCourtV9.address}`);
const v7 = dep.clearingCourt as Hex; // the live court (v8), whose parameters v9 keeps
if (v7.toLowerCase() !== String(dep.clearingCourtV8?.address).toLowerCase()) throw new Error("the live court is not court v8");
const read = <T>(functionName: string) => pub.readContract({ address: v7, abi: courtArt.abi, functionName }) as Promise<T>;

const r = await replayAs("operator");
const firstEpoch = [...r.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n) + 1n;
const roles = dep.clearingCourtV8.watchtowerRoles as string[];
const watchtowers = await Promise.all(roles.map(async (w) => evmAddress((await roleKeys(w as never)).address) as Hex));
const onchainWatchtowers = (await read<Hex[]>("watchtowers")).map((w) => w.toLowerCase());
if (JSON.stringify(onchainWatchtowers) !== JSON.stringify(watchtowers.map((w) => w.toLowerCase()))) throw new Error("watchtower roles do not match court v8's");
const operator = await read<Hex>("operator");
const quorum = Number(await read<number>("quorum"));
const [disputeWindow, withdrawalDelay, claimWindow] = await Promise.all([read<bigint>("disputeWindow"), read<bigint>("withdrawalDelay"), read<bigint>("claimWindow")]);

// The window takes at most 16 targets. Retired, never sent to by the relayer any more: court v1, NettingGate (in front
// of court v5, epoch 19's evidence), ProofProbe v1 (court v6's tamper evidence) and the first AnchorVerifier.
// For v9 also: court v2 (epochs 1-2), the second AnchorVerifier and ProofProbeV3 (epoch 35's tamper evidence, done).
const retiredKeys = ["retiredClearingCourt", "nettingGate", "proofProbe", "anchorVerifierV1", "clearingCourtV2", "anchorVerifierV2", "proofProbeV3"];
const retired = new Set(retiredKeys.map((k) => String(dep[k]?.address ?? dep[k] ?? "").toLowerCase()).filter(Boolean));

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as { allowedTargets?: string[] };
// Every EVM contract of this deployment, so re-scoping never drops a target the daemon or a check still calls.
const known = Object.values(dep).flatMap((x) => {
  if (typeof x === "string") return [x];
  if (x && typeof x === "object" && typeof (x as { address?: unknown }).address === "string") return [(x as { address: string }).address];
  return [];
}).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() !== dep.relayer.evm.toLowerCase());
const kept = [...new Set([...(before.allowedTargets ?? []), ...known].map((t) => t.toLowerCase()))].filter((t) => !retired.has(t));
if (kept.length + 3 > 16) throw new Error(`${kept.length} kept window targets + 3 new ones, the maximum is 16`);
log(`relayer window: ${kept.length} targets kept, ${retired.size} retired (${retiredKeys.join(", ")})`);
await openWindow(acc, { blocks: 80, maxTxs: 3, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const nonce = await pub.getTransactionCount({ address: acc.evm as Hex, blockTag: "pending" });
const predictedCourt = getContractAddress({ from: acc.evm as Hex, nonce: BigInt(nonce + 1) });
log(`v9: firstEpoch ${firstEpoch}, watchtowers ${watchtowers.join(", ")} (${roles.join(", ")}), quorum ${quorum}; verifier at nonce ${nonce}, court predicted at ${predictedCourt}`);

const deploy = async (art: { abi: unknown; bytecode: { object: Hex } }, args: readonly unknown[], gas: bigint, what: string) => {
  const hash = await wallet.deployContract({ abi: art.abi as never, bytecode: art.bytecode.object, args: args as never, gas, chain, account: wallet.account } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${what} deploy failed ${hash}`);
  log(`${what} at ${rc.contractAddress} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);
  return { address: rc.contractAddress.toLowerCase() as Hex, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed) };
};
const nv = await deploy(nvArt as never, [dep.chainId, dep.rollupId, operator, imageId, predictedCourt], 9_000_000n, "NettingVerifierV4");
const court = await deploy(courtArt as never, [dep.chainId, dep.rollupId, operator, watchtowers, quorum, disputeWindow, withdrawalDelay, claimWindow, firstEpoch, nv.address], 7_000_000n, "ClearingCourt v9");
if (court.address !== predictedCourt.toLowerCase()) throw new Error(`court v9 at ${court.address}, the verifier names ${predictedCourt}`);
const probe = await deploy(probeArt as never, [nv.address], 2_000_000n, "ProofProbeV4");

const targets = [...kept, nv.address, court.address, probe.address];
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
for (const m of ["member-a", "member-b", "member-c"] as const) margins[m] = await send("depositMargin", [evmAddress((await roleKeys(m)).address)], parseEther("40"), `${m} margin 40 QOR`);

const d = domainOf(PARAMS_V4);
dep.clearingCourtV8 = { ...dep.clearingCourtV8, lastEpoch: Number(firstEpoch) - 1 };
dep.clearingCourt = court.address;
dep.clearingCourtDeployTx = court.deployTx;
dep.nettingVerifierV4 = {
  ...nv, imageId, court: court.address,
  starkParams: {
    blowup: 1 << LOG_BLOWUP, friLayers: d.FRI_LAYERS, queries: PARAMS_V4.queries, grindingBits: PARAMS_V4.grindingBits, seedTag: "SETOFF/v4/stark-netting",
    paramDigest: true, version: 4, logTrace: d.air.LOG_TRACE, members: MEMBERS_V3, slots: SLOTS_V3, saltedLeaves: true, distinctQueries: true, deploymentInSeed: true,
  },
  security: securityOf(PARAMS_V4),
  note: "NettingVerifierV4: v3's AIR (capacity 8 trading members, 64 obligations, Foundry-tested) with salted trace and (H, R) leaves, 120 distinct query positions, 26 bits, and the chain id and verifier address in the seed; requires the operator's statement signature and every listed member's ML-DSA-87 cosign3 over (court v9, H(statement), C, members[8], imageId). Proven epochs: this address's NettingProven events",
};
dep.clearingCourtV9 = {
  ...court, firstEpoch: Number(firstEpoch), watchtowers, watchtowerRoles: roles, quorum, nettingVerifier: nv.address, bondTx, margins,
  note: "court v9: the ClearingCourt source of v7 and v8 with NettingVerifierV4 (immutable, must name this court with the same operator, chain and rollup); the debtor's co-signature is the cosign3 of the verifier's record",
};
dep.proofProbeV4 = { ...probe, verifier: nv.address, note: "ProofProbeV4: records why NettingVerifierV4 refused a proof (ProveRefused with the selector) in a successful transaction" };
dep.clearingCourtParams = {
  ...dep.clearingCourtParams, watchtowers: watchtowers.length, quorum, firstEpoch: Number(firstEpoch),
  version: "v9 (NettingVerifierV4: 8 members, 64 obligations, salted leaves, distinct queries, the deployment in the seed, every member's cosign3 over C; v6's proof requirement and v5's rules)",
};
dep.relayerWindowRetired = retiredKeys;
dep.relayerWindowNote = `the EVM window allows at most 16 targets: every contract of this file except ${retiredKeys.join(", ")} (retired; the relayer no longer sends to them)`;
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
log(`deployments: clearingCourt = v9 ${court.address}, verifier v4 ${nv.address}, probe v4 ${probe.address}; window scoped to ${targets.length} targets`);

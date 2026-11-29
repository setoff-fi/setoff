// Deploys court v7 and its verifier from the Foundry artifacts through the relayer: NettingVerifierV2 (PARAMS_V2,
// every listed member's cosign2 over C and the member order), ClearingCourt v7 (v6 with that verifier, immutable, and
// the debtor's cosign2 from the verifier's record), and ProofProbeV2. The verifier names the court, whose address is
// predicted from the relayer's nonce (it is created right after), and the court's constructor checks that the verifier
// names it with the same operator, chain and rollup. A short unscoped EVM window covers the three creations, then the
// window is scoped again to every contract the relayer calls: the targets it already had, every contract in
// deployments/, and the three new ones. v7 keeps v6's windows, watchtowers {watchtower-3, watchtower-4, watchtower}
// with a quorum of 2, firstEpoch = the next epoch the operator will open. Then bonds the operator (300 QOR) and funds
// each member's margin (40 QOR); v6 stays as clearingCourtV6.
//   (cd ../contracts && forge build) && tsx src/deploy-court.ts
// Run between clearing cycles: it refuses while ~/.config/setoff/cycle.lock exists.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, getContractAddress, http, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { LOG_BLOWUP, FRI_LAYERS, PARAMS_V2, securityOf } from "@setoff/core/stark";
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
const courtArt = artifact("ClearingCourt"), nvArt = artifact("NettingVerifierV2"), probeArt = artifact("ProofProbeV2");
const imageId = `0x${readFileSync(`${root}prover/IMAGE_ID`, "utf8").trim()}` as Hex;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const v6 = dep.clearingCourt as Hex;
if (dep.clearingCourtV7?.address) throw new Error(`court v7 already deployed at ${dep.clearingCourtV7.address}`);
const read = <T>(functionName: string) => pub.readContract({ address: v6, abi: courtArt.abi, functionName }) as Promise<T>;

const r = await replayAs("operator");
const firstEpoch = [...r.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n) + 1n;
const roles = ["watchtower-3", "watchtower-4", "watchtower"] as const;
const watchtowers = await Promise.all(roles.map(async (w) => evmAddress((await roleKeys(w)).address) as Hex));
const operator = await read<Hex>("operator");
const [disputeWindow, withdrawalDelay, claimWindow] = await Promise.all([read<bigint>("disputeWindow"), read<bigint>("withdrawalDelay"), read<bigint>("claimWindow")]);

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as { allowedTargets?: string[] };
await openWindow(acc, { blocks: 80, maxTxs: 3, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const nonce = await pub.getTransactionCount({ address: acc.evm as Hex, blockTag: "pending" });
const predictedCourt = getContractAddress({ from: acc.evm as Hex, nonce: BigInt(nonce + 1) });
log(`v7: firstEpoch ${firstEpoch}, watchtowers ${watchtowers.join(", ")} (${roles.join(", ")}), quorum 2; verifier at nonce ${nonce}, court predicted at ${predictedCourt}`);

const deploy = async (art: { abi: unknown; bytecode: { object: Hex } }, args: readonly unknown[], gas: bigint, what: string) => {
  const hash = await wallet.deployContract({ abi: art.abi as never, bytecode: art.bytecode.object, args: args as never, gas, chain, account: wallet.account } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${what} deploy failed ${hash}`);
  log(`${what} at ${rc.contractAddress} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);
  return { address: rc.contractAddress.toLowerCase() as Hex, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed) };
};
const nv = await deploy(nvArt as never, [dep.chainId, dep.rollupId, operator, imageId, predictedCourt], 9_000_000n, "NettingVerifierV2");
const court = await deploy(courtArt as never, [dep.chainId, dep.rollupId, operator, watchtowers, 2, disputeWindow, withdrawalDelay, claimWindow, firstEpoch, nv.address], 7_000_000n, "ClearingCourt v7");
if (court.address !== predictedCourt.toLowerCase()) throw new Error(`court v7 at ${court.address}, the verifier names ${predictedCourt}`);
const probe = await deploy(probeArt as never, [nv.address], 2_000_000n, "ProofProbeV2");

// Every EVM contract of this deployment, so re-scoping never drops a target the daemon or a check still calls.
const known = Object.values(dep).flatMap((x) => {
  if (typeof x === "string") return [x];
  if (x && typeof x === "object" && typeof (x as { address?: unknown }).address === "string") return [(x as { address: string }).address];
  return [];
}).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() !== dep.relayer.evm.toLowerCase());
// The window takes at most 16 targets: court v1 (retiredClearingCourt), which the relayer never calls, is left out.
const retired = String(dep.retiredClearingCourt ?? "").toLowerCase();
const targets = [...new Set([...(before.allowedTargets ?? []), ...known, nv.address, court.address, probe.address].map((t) => t.toLowerCase()))].filter((t) => t !== retired);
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

const s = securityOf(PARAMS_V2);
dep.clearingCourtV6 = { ...(dep.clearingCourtV6 ?? {}), address: v6, lastEpoch: Number(firstEpoch) - 1 };
dep.clearingCourt = court.address;
dep.clearingCourtDeployTx = court.deployTx;
dep.nettingVerifierV2 = {
  ...nv, imageId, court: court.address,
  starkParams: { blowup: 1 << LOG_BLOWUP, friLayers: FRI_LAYERS, queries: PARAMS_V2.queries, grindingBits: PARAMS_V2.grindingBits, seedTag: "SETOFF/v2/stark-netting", paramDigest: true, version: 2, logTrace: 11 },
  security: s,
  note: "NettingVerifierV2: STARK with 80 queries and 26 bits (v2 seed with parameter digest), proofs staged as data contracts; requires the operator's statement signature and every listed member's ML-DSA-87 cosign2 over (court v7, H(statement), C, members, imageId)",
};
dep.clearingCourtV7 = {
  ...court, firstEpoch: Number(firstEpoch), watchtowers, watchtowerRoles: roles, quorum: 2, nettingVerifier: nv.address, bondTx, margins,
  note: "court v7: v6 with NettingVerifierV2 (immutable, must name this court with the same operator, chain and rollup); the debtor's co-signature is the cosign2 of the verifier's record, the v4 form is refused",
};
dep.proofProbeV2 = { ...probe, verifier: nv.address, note: "ProofProbeV2: records why NettingVerifierV2 refused a proof (ProveRefused with the selector) in a successful transaction" };
dep.clearingCourtParams = {
  ...dep.clearingCourtParams, watchtowers: watchtowers.length, quorum: 2,
  version: "v7 (NettingVerifierV2: every member's cosign2 over C; v6's proof requirement and v5's rules)",
};
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
log(`deployments: clearingCourt = v7 ${court.address}, verifier v2 ${nv.address}, probe v2 ${probe.address}; window scoped to ${targets.length} targets`);

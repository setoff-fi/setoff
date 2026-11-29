// Deploys ClearingCourt v6 from the Foundry artifact through the relayer (a short unscoped EVM window for the creation,
// then the window is scoped again to every contract the relayer calls: the targets it already had, every contract in
// deployments/, and v6). v6 keeps v5's windows, takes watchtowers {watchtower-3, watchtower-4, watchtower} with a
// quorum of 2 (watchtower-3 and -4 have their own seeds, so every quorum includes an independently seeded key),
// firstEpoch = the next epoch the operator will open, and the NettingVerifier whose `proven` record `lock` and `claim`
// require. Then bonds the operator (300 QOR) and funds each member's margin (40 QOR); v5 stays as clearingCourtV5.
//   (cd ../contracts && forge build) && tsx src/deploy-court.ts
// Run between clearing cycles: it refuses while ~/.config/setoff/cycle.lock exists.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, http, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { roleKeys } from "./keys.ts";
import { replayAs } from "./epoch.ts";
import { log } from "./util.ts";

if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const art = JSON.parse(readFileSync(`${root}contracts/out/ClearingCourt.sol/ClearingCourt.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const v5 = dep.clearingCourt as Hex;
if (dep.clearingCourtV6 && dep.clearingCourtV6.address.toLowerCase() === v5.toLowerCase()) throw new Error(`court v6 already deployed at ${v5}`);
const read = <T>(functionName: string) => pub.readContract({ address: v5, abi: art.abi, functionName }) as Promise<T>;
const verifier = dep.nettingVerifier?.address as Hex | undefined;
if (!verifier) throw new Error("no NettingVerifier in deployments (npm run stark:deploy)");

const r = await replayAs("operator");
const firstEpoch = [...r.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n) + 1n;
const roles = ["watchtower-3", "watchtower-4", "watchtower"] as const;
const watchtowers = await Promise.all(roles.map(async (w) => evmAddress((await roleKeys(w)).address) as Hex));
const args = [dep.chainId, dep.rollupId, await read<Hex>("operator"), watchtowers, 2, await read<bigint>("disputeWindow"), await read<bigint>("withdrawalDelay"), await read<bigint>("claimWindow"), firstEpoch, verifier] as const;
log(`v6 args: firstEpoch ${firstEpoch}, watchtowers ${watchtowers.join(", ")} (${roles.join(", ")}), quorum 2, nettingVerifier ${verifier}`);

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as { allowedTargets?: string[] };
await openWindow(acc, { blocks: 60, maxTxs: 2, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: args as never, gas: 6_000_000n });
const rc = await pub.waitForTransactionReceipt({ hash });
if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed ${hash}`);
const v6 = rc.contractAddress.toLowerCase() as Hex;
log(`ClearingCourt v6 at ${v6} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);

// Every EVM contract of this deployment, so re-scoping never drops a target the daemon or a check still calls.
const known = Object.values(dep).flatMap((x) => {
  if (typeof x === "string") return [x];
  if (x && typeof x === "object" && typeof (x as { address?: unknown }).address === "string") return [(x as { address: string }).address];
  return [];
}).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a) && a.toLowerCase() !== dep.relayer.evm.toLowerCase());
const targets = [...new Set([...(before.allowedTargets ?? []), ...known, v6].map((t) => t.toLowerCase()))];
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });

const send = async (functionName: string, fnArgs: unknown[], value: bigint, what: string) => {
  const h = await wallet.writeContract({ address: v6, abi: art.abi, functionName, args: fnArgs as never, value, chain });
  const x = await pub.waitForTransactionReceipt({ hash: h });
  log(`${what}: ${h} ${x.status}`);
  return h;
};
const bondTx = await send("bondOperator", [], parseEther("300"), "operator bond 300 QOR");
const margins: Record<string, string> = {};
for (const m of ["member-a", "member-b", "member-c"] as const) margins[m] = await send("depositMargin", [evmAddress((await roleKeys(m)).address)], parseEther("40"), `${m} margin 40 QOR`);

dep.clearingCourtV5 = { ...(dep.clearingCourtV5 ?? {}), address: v5, note: "court v5 (epochs 13 until v6's first epoch); lock/claim without the netting proof, NettingGate in front of it" };
dep.clearingCourt = v6;
dep.clearingCourtDeployTx = hash;
dep.clearingCourtV6 = {
  address: v6, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed), firstEpoch: Number(firstEpoch),
  watchtowers, watchtowerRoles: roles, quorum: 2, nettingVerifier: verifier, bondTx, margins,
  note: "court v6: lock and claim revert (NettingNotProven) unless NettingVerifier.proven(sha256(statement)); v5 rules kept",
};
dep.clearingCourtParams = {
  ...dep.clearingCourtParams, watchtowers: watchtowers.length, quorum: 2,
  version: "v6 (lock and claim require NettingVerifier.proven; v5's firstEpoch, one slash per epoch, per-payment locks, pinned keys)",
};
dep.nettingGate = { ...dep.nettingGate, retired: "court v6 requires the proof itself; the gate stays in front of court v5 only" };
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
log(`deployments: clearingCourt = v6 ${v6}, v5 kept as clearingCourtV5; window scoped to ${targets.length} targets`);

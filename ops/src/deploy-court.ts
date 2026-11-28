// Deploys ClearingCourt v5 from the Foundry artifact through the relayer (a short unscoped EVM window for the creation,
// then the window is scoped again), with the v4 parameters, watchtowers {watchtower, watchtower-2, watchtower-3} and a
// quorum of 2, and firstEpoch = the next epoch the operator will open. Then bonds the operator and funds the members'
// margins, and records the old court as clearingCourtV4.
//   (cd ../contracts && forge build) && tsx src/deploy-court.ts
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { roleKeys } from "./keys.ts";
import { replayAs } from "./epoch.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const art = JSON.parse(readFileSync(`${root}contracts/out/ClearingCourt.sol/ClearingCourt.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const v4 = dep.clearingCourt as Hex;
const read = <T>(functionName: string) => pub.readContract({ address: v4, abi: art.abi, functionName }) as Promise<T>;

const r = await replayAs("operator");
const firstEpoch = [...r.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n) + 1n;
const watchtowers = await Promise.all((["watchtower", "watchtower-2", "watchtower-3"] as const).map(async (w) => evmAddress((await roleKeys(w)).address) as Hex));
const args = [dep.chainId, dep.rollupId, await read<Hex>("operator"), watchtowers, 2, await read<bigint>("disputeWindow"), await read<bigint>("withdrawalDelay"), await read<bigint>("claimWindow"), firstEpoch] as const;
log(`v5 args: firstEpoch ${firstEpoch}, watchtowers ${watchtowers.join(", ")}, quorum 2`);

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as { allowedTargets?: string[] };
await openWindow(acc, { blocks: 60, maxTxs: 2, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: args as never, gas: 6_000_000n });
const rc = await pub.waitForTransactionReceipt({ hash });
if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed ${hash}`);
const v5 = rc.contractAddress;
log(`ClearingCourt v5 at ${v5} ${hash}`);
const targets = [...new Set([...(before.allowedTargets ?? []), v5])];
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });

const send = async (functionName: string, fnArgs: unknown[], value: bigint, what: string) => {
  const h = await wallet.writeContract({ address: v5, abi: art.abi, functionName, args: fnArgs as never, value, chain });
  const x = await pub.waitForTransactionReceipt({ hash: h });
  log(`${what}: ${h} ${x.status}`);
  return h;
};
const bondTx = await send("bondOperator", [], parseEther("300"), "operator bond 300 QOR");
const margins: Record<string, string> = {};
for (const m of ["member-a", "member-b", "member-c"] as const) margins[m] = await send("depositMargin", [evmAddress((await roleKeys(m)).address)], parseEther("40"), `${m} margin 40 QOR`);

dep.clearingCourtV4 = { address: v4, note: "court v4 (epochs 5-11); bond slashed with replayed epoch-2 evidence" };
dep.clearingCourt = v5;
dep.clearingCourtV5 = { address: v5, deployTx: hash, firstEpoch: Number(firstEpoch), watchtowers, quorum: 2, bondTx, margins };
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");

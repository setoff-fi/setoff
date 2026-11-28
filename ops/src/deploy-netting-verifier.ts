// Deploys NettingVerifier (the on-chain verifier of the netting STARK, docs/PROTOCOL.md §3.13) for setoff-1 from the
// Foundry artifact, through the relayer: a short unscoped EVM window for the creation, then the relayer's window is
// scoped again to the contracts it calls, now including the verifier.
//   (cd ../contracts && forge build) && tsx src/deploy-netting-verifier.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const art = JSON.parse(readFileSync(`${root}contracts/out/NettingVerifier.sol/NettingVerifier.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });

if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");

const acc = await relayerAccount();
const before = await fetchEvmWindow({ rest: REST, address: acc.cosmos });
const scoped: string[] = (before as { allowedTargets?: string[] })?.allowedTargets ?? [];
await openWindow(acc, { blocks: 60, maxTxs: 2, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const operatorEvm = evmAddress(dep.operator);
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: [dep.chainId, dep.rollupId, operatorEvm], gas: 12_000_000n });
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deploy failed ${hash}`);
log(`NettingVerifier at ${receipt.contractAddress} ${hash} (gas ${receipt.gasUsed})`);
const known = [dep.clearingCourt, dep.anchorVerifier?.address, dep.anchorRegistry?.address].filter(Boolean) as string[];
const previous = dep.nettingVerifier?.address?.toLowerCase();
const targets = [...new Set([...scoped, ...known].map((t) => t.toLowerCase()).filter((t) => t !== previous))];
targets.push(receipt.contractAddress.toLowerCase());
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });
if (dep.nettingVerifier) dep.nettingVerifierPrev = dep.nettingVerifier;
dep.nettingVerifier = {
  address: receipt.contractAddress, deployTx: hash,
  note: "verifies the netting STARK (hash-based, Keccak-256 FRI over Stark252) and marks a statement netting-proven; pins the operator's ML-DSA-87 key",
};
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");

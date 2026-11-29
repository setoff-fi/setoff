// Deploys NettingVerifier (the on-chain verifier of the netting STARK, docs/PROTOCOL.md §3.13) for setoff-1, and the
// NettingGate in front of the active ClearingCourt, from the Foundry artifacts, through the relayer: a short unscoped EVM window for the creation, then the relayer's window is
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
const gateArt = JSON.parse(readFileSync(`${root}contracts/out/NettingGate.sol/NettingGate.json`, "utf8"));
const imageId = `0x${readFileSync(`${root}prover/ONCHAIN_IMAGE_ID`, "utf8").trim()}` as Hex;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });

if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");

const acc = await relayerAccount();
const before = await fetchEvmWindow({ rest: REST, address: acc.cosmos });
const scoped: string[] = (before as { allowedTargets?: string[] })?.allowedTargets ?? [];
await openWindow(acc, { blocks: 60, maxTxs: 3, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const operatorEvm = evmAddress(dep.operator);
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: [dep.chainId, dep.rollupId, operatorEvm, imageId], gas: 12_000_000n });
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deploy failed ${hash}`);
log(`NettingVerifier at ${receipt.contractAddress} ${hash} (gas ${receipt.gasUsed})`);
const gateHash = await wallet.deployContract({ abi: gateArt.abi, bytecode: gateArt.bytecode.object as Hex, args: [dep.clearingCourt, receipt.contractAddress], gas: 3_000_000n });
const gateReceipt = await pub.waitForTransactionReceipt({ hash: gateHash });
if (gateReceipt.status !== "success" || !gateReceipt.contractAddress) throw new Error(`gate deploy failed ${gateHash}`);
log(`NettingGate (court ${dep.clearingCourt}) at ${gateReceipt.contractAddress} ${gateHash}`);
const known = [dep.clearingCourt, dep.anchorVerifier?.address, dep.anchorRegistry?.address].filter(Boolean) as string[];
const previous = [dep.nettingVerifier?.address, dep.nettingGate?.address].filter(Boolean).map((t: string) => t.toLowerCase());
const targets = [...new Set([...scoped, ...known].map((t) => t.toLowerCase()).filter((t) => !previous.includes(t)))];
targets.push(receipt.contractAddress.toLowerCase(), gateReceipt.contractAddress.toLowerCase());
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });
if (dep.nettingVerifier) dep.nettingVerifierPrev = dep.nettingVerifier;
dep.nettingVerifier = {
  address: receipt.contractAddress, deployTx: hash,
  imageId,
  note: "verifies the netting STARK (hash-based, Keccak-256 FRI over Stark252) and marks a statement netting-proven; pins the operator's ML-DSA-87 key and the RISC Zero image its netproof signature names",
};
if (dep.nettingGate) dep.nettingGatePrev = dep.nettingGate;
dep.nettingGate = { address: gateReceipt.contractAddress, deployTx: gateHash, court: dep.clearingCourt, note: "forwards ClearingCourt lock/claim only for netting-proven statements" };
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");

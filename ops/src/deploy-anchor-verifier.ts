// Deploys AnchorVerifier (with the conflict latch) for setoff-1 from the Foundry artifact, through the relayer:
// a short unscoped EVM window for the creation, then the relayer's window is scoped again to the contracts it calls.
//   (cd ../contracts && forge build) && tsx src/deploy-anchor-verifier.ts
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const art = JSON.parse(readFileSync(`${root}contracts/out/AnchorVerifier.sol/AnchorVerifier.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });

const acc = await relayerAccount();
const before = await fetchEvmWindow({ rest: REST, address: acc.cosmos });
const scoped: string[] = (before as { allowedTargets?: string[] })?.allowedTargets ?? [];
await openWindow(acc, { blocks: 60, maxTxs: 2, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
// The creator's EVM-form address (the same 20 bytes as its qor1 address), as the previous verifier used.
const operatorEvm = (await pub.readContract({ address: dep.anchorVerifier.address, abi: art.abi, functionName: "creator" })) as Hex;
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: [dep.chainId, dep.rollupId, operatorEvm], gas: 3_000_000n });
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deploy failed ${hash}`);
log(`AnchorVerifier (conflict latch) at ${receipt.contractAddress} ${hash}`);
const targets = [...new Set([...scoped.filter((t) => t.toLowerCase() !== dep.anchorVerifier.address.toLowerCase()), receipt.contractAddress])];
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });
dep[dep.anchorVerifierV2 ? "anchorVerifierV3prev" : "anchorVerifierV2"] = dep.anchorVerifier;
dep.anchorVerifier = { address: receipt.contractAddress, deployTx: hash, note: "records setoff-1 anchors after pqcVerify against the creator key pinned at deployment; two signed roots for one height latch it as conflicted" };
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");

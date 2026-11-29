// Deploys ProofProbe (records on chain why NettingVerifier refused a proof) in front of the deployed NettingVerifier,
// through the relayer: a short unscoped EVM window for the creation, then the window is scoped again to every target
// it had plus the probe.
//   (cd ../contracts && forge build) && tsx src/deploy-proof-probe.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { log } from "./util.ts";

if (existsSync(`${homedir()}/.config/setoff/cycle.lock`)) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");
const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const art = JSON.parse(readFileSync(`${root}contracts/out/ProofProbe.sol/ProofProbe.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as unknown as { allowedTargets?: string[] };
if (!before.allowedTargets?.length) throw new Error("the relayer window has no scoped targets");
await openWindow(acc, { blocks: 60, maxTxs: 2, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: [dep.nettingVerifier.address], gas: 2_000_000n });
const rc = await pub.waitForTransactionReceipt({ hash });
if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed ${hash}`);
const probe = rc.contractAddress.toLowerCase();
log(`ProofProbe at ${probe} ${hash} (gas ${rc.gasUsed})`);
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: [...new Set([...before.allowedTargets.map((t) => t.toLowerCase()), probe])] });
dep.proofProbe = { address: probe, deployTx: hash, verifier: dep.nettingVerifier.address, note: "calls NettingVerifier.proveStaged in try/catch and emits the revert selector (ProveRefused), so a refused proof's reason is recorded on chain" };
writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");

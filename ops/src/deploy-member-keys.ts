// Deploys MemberKeys (post-quantum key re-pinning, docs/PROTOCOL.md §3.14) through the relayer: a short unscoped EVM
// window for the creation, then the window is scoped again to every target it had plus MemberKeys. The window takes at
// most 16 targets, so a full window retires court v5 (read-only since court v6: the web pages read it, the relayer no
// longer sends to it).
//   (cd ../contracts && forge build) && tsx src/deploy-member-keys.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { REST } from "./chain.ts";
import { log } from "./util.ts";

const MAX_TARGETS = 16;
const RETIRE_IF_FULL = "clearingCourtV5";

// Between clearing cycles: refuses while another run holds ~/.config/setoff/cycle.lock (SETOFF_LOCK_OWNER = the pid
// written in it lets a wrapper that took the lock for this run go ahead).
const LOCK = `${homedir()}/.config/setoff/cycle.lock`;
if (existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() !== process.env.SETOFF_LOCK_OWNER) throw new Error("a clearing cycle is running (cycle.lock): deploy after it");
const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
if (dep.memberKeys?.address && !process.argv.includes("--again")) throw new Error(`MemberKeys already at ${dep.memberKeys.address} (--again to deploy another)`);
const art = JSON.parse(readFileSync(`${root}contracts/out/MemberKeys.sol/MemberKeys.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const transport = http(EVM_RPC, { retryCount: 6, retryDelay: 1_000 });
const pub = createPublicClient({ chain, transport, pollingInterval: 2_000 });

const acc = await relayerAccount();
const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as unknown as { allowedTargets?: string[] };
if (!before.allowedTargets?.length) throw new Error("the relayer window has no scoped targets");
let kept = [...new Set(before.allowedTargets.map((t) => t.toLowerCase()))];
const retired: string[] = [];
if (kept.length + 1 > MAX_TARGETS) {
  const v5 = String(dep[RETIRE_IF_FULL]?.address ?? "").toLowerCase();
  if (!v5 || !kept.includes(v5)) throw new Error(`${kept.length} window targets and ${RETIRE_IF_FULL} is not among them: choose a target to retire`);
  kept = kept.filter((t) => t !== v5);
  retired.push(RETIRE_IF_FULL);
  log(`relayer window full: retiring ${RETIRE_IF_FULL} ${v5}`);
}

await openWindow(acc, { blocks: 60, maxTxs: 2, maxValueQor: 20 });
const wallet = createWalletClient({ chain, transport, account: privateKeyToAccount(acc.privateKey as Hex) });
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: [], gas: 3_000_000n });
const rc = await pub.waitForTransactionReceipt({ hash });
if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed ${hash}`);
const address = rc.contractAddress.toLowerCase();
log(`MemberKeys at ${address} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);
const targets = [...kept, address];
if (targets.length > MAX_TARGETS) throw new Error(`${targets.length} window targets, the maximum is ${MAX_TARGETS}`);
await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });

// Re-read: a clearing cycle may have written the file meanwhile.
const fresh = JSON.parse(readFileSync(depFile, "utf8"));
fresh.memberKeys = {
  address, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed),
  note: "MemberKeys: owner-less ML-DSA-87 key re-pinning per (court, account): the old key signs SETOFF/v1/rotate | court | account | oldKeyHash | newKeyHash | effectiveEpoch (pqcVerify), the new key must be the account's registry key (pqcKeyStatus, possession proven); courts and verifiers read keyHashFor / verifyAt",
};
if (retired.length) {
  fresh.relayerWindowRetired = [...new Set([...(fresh.relayerWindowRetired ?? []), ...retired])];
  fresh.relayerWindowNote = `the EVM window allows at most 16 targets: every contract of this file except ${fresh.relayerWindowRetired.join(", ")} (retired; the relayer no longer sends to them)`;
}
writeFileSync(depFile, JSON.stringify(fresh, null, 2) + "\n");
log(`deployments: memberKeys ${address}; window scoped to ${targets.length} targets`);

// Measures, on chain, what one co-signature check of NettingVerifierV6 costs with the REAL pqcVerify precompile (the
// Foundry figures mock it): DebtorSignatures(v11).verifyAt(member, epoch, sig, msg) over an 836-byte message (the
// cosign6 size), called RUNS times (default 2) through RevertProbe with a GAS limit kept close to the cost (the chain
// charges at least half the limit, so a loose limit hides the cost); the first call also enrolls the member's key for court v11 in
// MemberKeys, as proveStaged would). Writes evidence/stark/v6-gas-probe.json with the transactions and gas.
//   tsx src/v6-gas-probe.ts [role]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, decodeEventLog, defineChain, encodeFunctionData, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, evmAddress, sign } from "@setoff/core";
import { debtorSignaturesAbi } from "./abi/DebtorSignatures.ts";
import { revertProbeAbi } from "./abi/RevertProbe.ts";
import { connectRole } from "./chain.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import type { Role } from "./keys.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const sigs = dep.debtorSignaturesV11?.address as Hex;
if (!sigs) throw new Error("no debtorSignaturesV11 in deployments");
const role = (process.argv[2] ?? "member-a") as Role;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const acc = await relayerAccount();
const wallet = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
const m = await connectRole(role);
const msg = new Uint8Array(836).fill(0x5a);
msg.set(new TextEncoder().encode("SETOFF/v6/cosign"));
const epoch = BigInt(dep.clearingCourtV11.firstEpoch);
const data = encodeFunctionData({ abi: debtorSignaturesAbi, functionName: "verifyAt", args: [evmAddress(m.address) as Hex, epoch, `0x${bytesToHex(sign(m.pqcKeypair.secretKey, msg))}`, `0x${bytesToHex(msg)}`] });
const runs = [];
for (let i = 0; i < Number(process.env.RUNS ?? 2); i++) {
  const hash = await wallet.writeContract({ address: dep.revertProbe.address as Hex, abi: revertProbeAbi, functionName: "probe", args: [sigs, data, BigInt(process.env.MIN_GAS ?? 150_000)], gas: BigInt(process.env.GAS ?? 400_000), chain, account: wallet.account });
  const rc = await pub.waitForTransactionReceipt({ hash });
  const ev = rc.logs.map((l) => { try { return decodeEventLog({ abi: revertProbeAbi, data: l.data, topics: l.topics }); } catch { return undefined; } }).find(Boolean);
  log(`verifyAt ${role} (836-byte message), call ${i + 1}: ${hash} gas ${rc.gasUsed} ${ev?.eventName}`);
  runs.push({ tx: hash, gasLimit: String(process.env.GAS ?? 400_000), gasUsed: String(rc.gasUsed), outcome: ev?.eventName, enrolls: i === 0 });
}
mkdirSync(`${root}evidence/stark`, { recursive: true });
writeFileSync(`${root}evidence/stark/v6-gas-probe.json`, JSON.stringify({ what: "DebtorSignatures(court v11).verifyAt over an 836-byte message (the cosign6 size) with the real pqcVerify precompile, through RevertProbe", member: role, debtorSignatures: sigs, epoch: Number(epoch), runs }, null, 2) + "\n");

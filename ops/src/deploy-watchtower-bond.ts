// Deploys WatchtowerBond (open, slashable bonds for rollup watchers) through the relayer: a short unscoped EVM window for
// the creation, then the window is scoped again to every target it had plus WatchtowerBond. The window takes at most 16
// targets, so a full window retires court v6 (epochs 25-28, read-only since court v7: the web pages read it, the daemon
// sends to it only when no later court is live).
// Rule (b) reads setoff-1's anchors from the AnchorVerifier (creator key pinned) and the AnchorRegistry (creator = the
// operator, the account the RDK names as setoff-1's creator).
//   (cd ../contracts && forge build) && tsx src/deploy-watchtower-bond.ts
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fetchEvmWindow } from "@qorechain/sdk";
import { evmAddress } from "@setoff/core";
import { EVM_RPC, openWindow, relayerAccount } from "./evm.ts";
import { CHAIN_ID, REST, getJson } from "./chain.ts";
import { withLock } from "./attest.ts";
import { log } from "./util.ts";

const MAX_TARGETS = 16;
const RETIRE_IF_FULL = "clearingCourtV6";
const UNBONDING_DELAY = 3 * 24 * 3600; // 3 days
const MIN_BOND_QOR = 5;

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
if (dep.watchtowerBond?.address && !process.argv.includes("--again")) throw new Error(`WatchtowerBond already at ${dep.watchtowerBond.address} (--again to deploy another)`);
const art = JSON.parse(readFileSync(`${root}contracts/out/WatchtowerBond.sol/WatchtowerBond.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const transport = http(EVM_RPC, { retryCount: 6, retryDelay: 1_000 });
const pub = createPublicClient({ chain, transport, pollingInterval: 2_000 });

const rollup = await getJson<{ rollup: { creator: string } }>(`/qorechain/rdk/v1/rollup/${dep.rollupId}`);
if (rollup?.rollup.creator !== dep.operator) throw new Error(`${dep.rollupId}'s creator is ${rollup?.rollup.creator}, not the operator`);
const rollups = [{ rollupId: dep.rollupId, anchorVerifier: dep.anchorVerifier.address, registry: dep.anchorRegistry.address, creator: evmAddress(dep.operator) }];
const args = [CHAIN_ID, BigInt(UNBONDING_DELAY), BigInt(MIN_BOND_QOR) * 10n ** 18n, rollups] as const;

await withLock("deploy", async () => {
  const acc = await relayerAccount();
  const before = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as unknown as { allowedTargets?: string[] };
  if (!before.allowedTargets?.length) throw new Error("the relayer window has no scoped targets");
  let kept = [...new Set(before.allowedTargets.map((t) => t.toLowerCase()))];
  const retired: string[] = [];
  if (kept.length + 1 > MAX_TARGETS) {
    const old = String(dep[RETIRE_IF_FULL]?.address ?? "").toLowerCase();
    if (!old || !kept.includes(old)) throw new Error(`${kept.length} window targets and ${RETIRE_IF_FULL} is not among them: choose a target to retire`);
    kept = kept.filter((t) => t !== old);
    retired.push(RETIRE_IF_FULL);
    log(`relayer window full: retiring ${RETIRE_IF_FULL} ${old}`);
  }

  await openWindow(acc, { blocks: 60, maxTxs: 2, maxValueQor: 20 });
  const wallet = createWalletClient({ chain, transport, account: privateKeyToAccount(acc.privateKey as Hex) });
  const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object as Hex, args: args as never, gas: 4_000_000n });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed ${hash}`);
  const address = rc.contractAddress.toLowerCase();
  log(`WatchtowerBond at ${address} ${hash} (gas ${rc.gasUsed}, block ${rc.blockNumber})`);
  const targets = [...kept, address];
  if (targets.length > MAX_TARGETS) throw new Error(`${targets.length} window targets, the maximum is ${MAX_TARGETS}`);
  await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets });

  const fresh = JSON.parse(readFileSync(depFile, "utf8"));
  fresh.watchtowerBond = {
    address, deployTx: hash, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed),
    unbondingDelay: UNBONDING_DELAY, minBondQor: MIN_BOND_QOR, reporterSharePercent: 10, rollups,
    note: "WatchtowerBond: open, slashable bonds for rollup watchers; ML-DSA-87 attestations SETOFF/v1/attest | chain | rollup | batch | stateRoot | verdict (pqcVerify against the key pqcKeyStatus returned at the first bond, possession proven); slashed by anyone for equivocation or for contradicting the creator's anchor (AnchorVerifier / AnchorRegistry); 10% to the reporter, 90% to 0x…dEaD; signed unbonding after 3 days, slashable until paid",
  };
  if (retired.length) {
    fresh.relayerWindowRetired = [...new Set([...(fresh.relayerWindowRetired ?? []), ...retired])];
    fresh.relayerWindowNote = `the EVM window allows at most 16 targets: every contract of this file except ${fresh.relayerWindowRetired.join(", ")} (retired; the relayer no longer sends to them)`;
  }
  writeFileSync(depFile, JSON.stringify(fresh, null, 2) + "\n");
  log(`deployments: watchtowerBond ${address}; window scoped to ${targets.length} targets`);
});

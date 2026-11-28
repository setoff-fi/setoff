// The member side of the netting proof (docs/PROTOCOL.md §3.13): for every statement NettingVerifier marked proven,
// a reader holding the epoch key recomputes the salted Poseidon commitment from the obligations it opened and compares
// it with the commitment the operator signed and the STARK was verified against.
//   npm run stark:check [-- <role>]      (default watchtower-3, which has its own seed)
import { readFileSync } from "node:fs";
import { createPublicClient, defineChain, http, type Hex } from "viem";
import { bytesToHex } from "@setoff/core";
import { nettingCommitment } from "@setoff/core/stark";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { replayAs } from "./epoch.ts";
import { EVM_RPC } from "./evm.ts";
import type { Role } from "./keys.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const address = dep.nettingVerifier?.address as Hex | undefined;
if (!address) throw new Error("no NettingVerifier deployed");

const role = (process.argv[2] ?? "watchtower-3") as Role;
const r = await replayAs(role);
let checked = 0, bad = 0;
for (const [epoch, v] of [...r.epochs].sort((a, b) => Number(a[0] - b[0]))) {
  if (!v.agreed || !v.opening) continue;
  const id = `0x${bytesToHex(v.agreed.hash)}` as Hex;
  const [ok, commitment] = (await pub.readContract({ address, abi: nettingVerifierAbi, functionName: "proven", args: [id] })) as readonly [boolean, bigint, bigint, number, bigint];
  if (!ok) continue;
  const key = r.epochKeys.find((k) => k.epoch === epoch)?.key;
  if (!key) {
    console.log(`· epoch ${epoch}: proven on chain, but ${role} holds no key for it`);
    continue;
  }
  const mine = nettingCommitment(v.opening, v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation), key);
  checked++;
  if (mine === commitment) console.log(`✓ epoch ${epoch}: the proven commitment is the one ${role} recomputes from the obligations it opened`);
  else {
    bad++;
    console.log(`✗ epoch ${epoch}: the operator signed a commitment that does not match the obligations`);
  }
}
console.log(`${checked} proven statement(s) checked by ${role}, ${bad} mismatch(es)`);
process.exit(bad ? 1 : 0);

// The member side of the netting proof (docs/PROTOCOL.md §3.13): for every statement a NettingVerifier marked proven,
// a reader holding the epoch key recomputes the salted Poseidon commitment from the obligations it opened and compares
// it with the commitment the STARK was verified against, AND compares the proof's member slots with the opening's
// trading members in opening order (audit H-1: C fixes slot indices, the member list says which address each slot is).
// v1 (court v6): the members are read from the proveStaged calldata; v2 (court v7): from the verifier's record, which
// every listed member co-signed (cosign2); v3 (court v8): from NettingVerifierV3's record (eight slots, cosign3).
//   npm run stark:check [-- <role>]      (default watchtower-3, which has its own seed)
import { existsSync, readFileSync } from "node:fs";
import { createPublicClient, decodeFunctionData, defineChain, http, type Hex } from "viem";
import { bytesToHex } from "@setoff/core";
import { commitmentV6, debtSetRoots, debtSetSalts, evmMember, memberSlots, nettingCommitment, slotObligations, starkSalt } from "@setoff/core/stark";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { nettingVerifierV2Abi } from "./abi/NettingVerifierV2.ts";
import { nettingVerifierV3Abi } from "./abi/NettingVerifierV3.ts";
import { nettingVerifierV4Abi } from "./abi/NettingVerifierV4.ts";
import { nettingVerifierV5Abi } from "./abi/NettingVerifierV5.ts";
import { nettingVerifierV6Abi } from "./abi/NettingVerifierV6.ts";
import { nettingVerifierV7Abi } from "./abi/NettingVerifierV7.ts";
import { replayAs } from "./epoch.ts";
import { EVM_RPC } from "./evm.ts";
import type { Role } from "./keys.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const verifiers = [
  { version: 1, address: dep.nettingVerifier?.address as Hex | undefined, abi: nettingVerifierAbi as readonly unknown[] },
  { version: 2, address: dep.nettingVerifierV2?.address as Hex | undefined, abi: nettingVerifierV2Abi as readonly unknown[] },
  { version: 3, address: dep.nettingVerifierV3?.address as Hex | undefined, abi: nettingVerifierV3Abi as readonly unknown[] },
  { version: 4, address: dep.nettingVerifierV4?.address as Hex | undefined, abi: nettingVerifierV4Abi as readonly unknown[] },
  { version: 5, address: dep.nettingVerifierV5?.address as Hex | undefined, abi: nettingVerifierV5Abi as readonly unknown[] },
  { version: 6, address: dep.nettingVerifierV6?.address as Hex | undefined, abi: nettingVerifierV6Abi as readonly unknown[] },
  // V7: V6's proof and records, verified over several transactions
  { version: 7, address: dep.nettingVerifierV7?.address as Hex | undefined, abi: nettingVerifierV7Abi as readonly unknown[] },
].filter((x) => x.address);
if (!verifiers.length) throw new Error("no NettingVerifier deployed");

/** The member slots a v1 proof was verified with: the `members` argument of its proveStaged transaction. */
async function v1Members(epoch: bigint): Promise<string[] | undefined> {
  const f = `${root}evidence/stark/onchain-epoch-${epoch}.json`;
  if (!existsSync(f)) return undefined;
  const tx = await pub.getTransaction({ hash: JSON.parse(readFileSync(f, "utf8")).verifyTx as Hex });
  const { args } = decodeFunctionData({ abi: nettingVerifierAbi, data: tx.input });
  return (args![1] as readonly string[]).map((a) => a.toLowerCase());
}

const role = (process.argv[2] ?? "watchtower-3") as Role;
const r = await replayAs(role);
let checked = 0, bad = 0;
for (const [epoch, v] of [...r.epochs].sort((a, b) => Number(a[0] - b[0]))) {
  if (!v.agreed || !v.opening) continue;
  const id = `0x${bytesToHex(v.agreed.hash)}` as Hex;
  for (const nv of verifiers) {
    const [ok, commitment] = (await pub.readContract({ address: nv.address!, abi: nv.abi as never, functionName: "proven" as never, args: [id] as never })) as readonly [boolean, bigint, bigint, number, bigint];
    if (!ok) continue;
    const key = r.epochKeys.find((k) => k.epoch === epoch)?.key;
    if (!key) {
      console.log(`· epoch ${epoch}: proven on chain (v${nv.version}), but ${role} holds no key for it`);
      continue;
    }
    const valid = v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation);
    const slots = memberSlots(v.opening);
    let mine: bigint;
    if (nv.version >= 6) {
      // v6, v7: C is two elements and every member slot has a debt-set root; all must be the ones recomputed here
      const so = slotObligations(slots, valid);
      const c = commitmentV6(so, starkSalt(key));
      const roots = debtSetRoots(so, debtSetSalts(key));
      const [c0, c1] = (await pub.readContract({ address: nv.address!, abi: nv.abi as never, functionName: "commitmentOf" as never, args: [id] as never })) as readonly [bigint, bigint];
      const provenRoots = (await pub.readContract({ address: nv.address!, abi: nv.abi as never, functionName: "rootsOf" as never, args: [id] as never })) as readonly bigint[];
      mine = c[0] === c0 && c[1] === c1 && roots.every((x, i) => x === provenRoots[i]) ? commitment : -1n;
    } else mine = nettingCommitment(v.opening, valid, key);
    const expected = Array.from({ length: nv.version >= 3 ? 8 : 4 }, (_, i) => evmMember(slots[i] ?? "").toLowerCase());
    const proven = nv.version >= 2
      ? ((await pub.readContract({ address: nv.address!, abi: nv.abi as never, functionName: "provenDetail" as never, args: [id] as never })) as unknown as readonly [readonly string[]])[0].map((a) => a.toLowerCase())
      : await v1Members(epoch);
    checked++;
    const sameC = mine === commitment;
    const sameMembers = proven ? JSON.stringify(proven) === JSON.stringify(expected) : undefined;
    if (sameC && sameMembers) console.log(`✓ epoch ${epoch} (v${nv.version}): the proven commitment is the one ${role} recomputes from the obligations it opened, and the proof's member slots are the opening's`);
    else if (sameC && sameMembers === undefined) console.log(`✓ epoch ${epoch} (v${nv.version}): the proven commitment matches; member slots not checked (no record of the proving transaction here)`);
    else {
      bad++;
      console.log(`✗ epoch ${epoch} (v${nv.version}): ${sameC ? "" : "the commitment does not match the obligations; "}${sameMembers === false ? `the proof's member slots ${proven!.join(",")} are not the opening's ${expected.join(",")}` : ""}`);
    }
  }
}
console.log(`${checked} proven statement(s) checked by ${role}, ${bad} mismatch(es)`);
process.exit(bad ? 1 : 0);

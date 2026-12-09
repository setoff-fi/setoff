// Checks that the contracts deployed on qorechain-diana run exactly the code in this repository: the runtime bytecode
// read with eth_getCode equals the Foundry artifact's deployed bytecode, with the constructor-set immutables masked
// (their positions come from the artifact's immutableReferences) and the CBOR metadata tail ignored.
//
//   (cd ../contracts && forge build && FOUNDRY_PROFILE=v7 forge build) && tsx src/bytecode.ts
// NettingVerifierV7 is built in its own Foundry profile (contracts/foundry.toml `v7`, out-v7/), so the default build
// keeps the source set every earlier contract was compiled with.
import { readFileSync } from "node:fs";
import { createPublicClient, http, keccak256, type Hex } from "viem";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const rpc = createPublicClient({ transport: http("https://evm-testnet.qore.host") });

// contracts/src/ClearingCourt.sol is v7 and v8 (the same source, each with its own verifier); earlier courts ran earlier
// revisions of it.
const targets: [string, string][] = [
  ["ClearingCourt (v7)", dep.clearingCourtV7?.address],
  ["ClearingCourt (v8)", dep.clearingCourtV8?.address],
  ["AnchorVerifier", dep.anchorVerifier?.address],
  ["AnchorRegistry", dep.anchorRegistry?.address],
  ["NettingVerifier", dep.nettingVerifier?.address],
  ["ProofProbe", dep.proofProbe?.address],
  ["NettingVerifierV2", dep.nettingVerifierV2?.address],
  ["ProofProbeV2", dep.proofProbeV2?.address],
  ["NettingVerifierV3", dep.nettingVerifierV3?.address],
  ["ProofProbeV3", dep.proofProbeV3?.address],
  ["ClearingCourt (v9)", dep.clearingCourtV9?.address],
  ["NettingVerifierV4", dep.nettingVerifierV4?.address],
  ["ProofProbeV4", dep.proofProbeV4?.address],
  ["WatchtowerBond", dep.watchtowerBond?.address],
  ["ClearingCourt (v10)", dep.clearingCourtV10?.address],
  ["NettingVerifierV5", dep.nettingVerifierV5?.address],
  ["DebtorSignatures", dep.debtorSignatures?.address],
  ["RevertProbe", dep.revertProbe?.address],
  // court v11 is ClearingCourtV10's bytecode, deployed against NettingVerifierV6 (NettingStarkV6 is compiled into it)
  ["ClearingCourt (v11)", dep.clearingCourtV11?.address],
  ["NettingVerifierV6", dep.nettingVerifierV6?.address],
  ["DebtorSignatures (v11)", dep.debtorSignaturesV11?.address],
  // court v12 is ClearingCourtV10's bytecode, deployed against NettingVerifierV7 (V6's proof over several transactions)
  ["ClearingCourt (v12)", dep.clearingCourtV12?.address],
  ["NettingVerifierV7", dep.nettingVerifierV7?.address],
  ["DebtorSignatures (v12)", dep.debtorSignaturesV12?.address],
];
const artifactOf: Record<string, string> = {
  "ClearingCourt (v7)": "ClearingCourt", "ClearingCourt (v8)": "ClearingCourt", AnchorVerifier: "AnchorVerifier", AnchorRegistry: "AnchorRegistry", NettingVerifier: "NettingVerifier",
  ProofProbe: "ProofProbe", NettingVerifierV2: "NettingVerifierV2", ProofProbeV2: "ProofProbeV2", NettingVerifierV3: "NettingVerifierV3",
  ProofProbeV3: "ProofProbeV3", "ClearingCourt (v9)": "ClearingCourt", NettingVerifierV4: "NettingVerifierV4", ProofProbeV4: "ProofProbeV4",
  WatchtowerBond: "WatchtowerBond",
  "ClearingCourt (v10)": "ClearingCourtV10", NettingVerifierV5: "NettingVerifierV5", DebtorSignatures: "DebtorSignatures", RevertProbe: "RevertProbe",
  "ClearingCourt (v11)": "ClearingCourtV10", NettingVerifierV6: "NettingVerifierV6", "DebtorSignatures (v11)": "DebtorSignatures",
  "ClearingCourt (v12)": "ClearingCourtV10", NettingVerifierV7: "NettingVerifierV7", "DebtorSignatures (v12)": "DebtorSignatures",
};
/** Contracts built in another Foundry profile than the default. */
const outOf: Record<string, string> = { NettingVerifierV7: "out-v7" };

function strip(code: string, refs: Record<string, { start: number; length: number }[]>) {
  const b = Buffer.from(code.replace(/^0x/, ""), "hex");
  for (const list of Object.values(refs ?? {})) for (const r of list) b.fill(0, r.start, r.start + r.length);
  // Solidity appends CBOR metadata whose length is in the last two bytes.
  const metaLen = b.readUInt16BE(b.length - 2) + 2;
  return b.subarray(0, b.length - metaLen).toString("hex");
}

let failed = 0;
for (const [label, address] of targets) {
  if (!address) continue;
  const name = artifactOf[label];
  const art = JSON.parse(readFileSync(`${root}contracts/${outOf[name] ?? "out"}/${name}.sol/${name}.json`, "utf8"));
  const onchain = (await rpc.getCode({ address: address as Hex })) ?? "0x";
  const same = strip(onchain, art.deployedBytecode.immutableReferences) === strip(art.deployedBytecode.object, art.deployedBytecode.immutableReferences);
  // A documented mismatch (deployments: <key>.bytecodeNote) passes only while the on-chain code hash is the pinned one.
  const note = (Object.values(dep) as any[]).find((v: any) => v?.address?.toLowerCase?.() === String(address).toLowerCase() && v.bytecodeNote)?.bytecodeNote as { onchainCodeHash: string; note: string } | undefined;
  const pinned = !same && !!note && keccak256(onchain as Hex) === note.onchainCodeHash;
  console.log(`${same ? "✓" : pinned ? "⚠" : "✗"} ${label} ${address}: ${onchain.length / 2 - 1} bytes on chain ${same ? "match" : "DIFFER from"} contracts/${outOf[name] ? "v7/src" : "src"}/${name}.sol${pinned ? ` — documented: ${note!.note.split(". ")[0]}; on-chain code hash pinned` : ""}`);
  if (!same && !pinned) failed++;
}
process.exit(failed ? 1 : 0);

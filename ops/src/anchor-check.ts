// Checks a real setoff-1 anchor with the AnchorVerifier and the testnet's REAL pqcKeyStatus / pqcVerify precompiles,
// without deploying anything: an eth_call of AnchorProbe's creation code (contracts/script/AnchorProbe.sol), whose
// constructor deploys the verifier inside the call and returns the verdict. Also checks that a tampered state root fails.
//
//   (cd ../contracts && forge build) && tsx src/anchor-vector.ts 0 && tsx src/anchor-check.ts
import { readFileSync } from "node:fs";
import { createPublicClient, encodeDeployData, http, type Hex } from "viem";

const root = new URL("../../contracts/", import.meta.url).pathname;
const artifact = JSON.parse(readFileSync(`${root}out/AnchorProbe.sol/AnchorProbe.json`, "utf8"));
const v = JSON.parse(readFileSync(`${root}test/vectors/anchor.json`, "utf8"));
const client = createPublicClient({ transport: http("https://evm-testnet.qore.host") });

async function probe(stateRoot: Hex) {
  const data = encodeDeployData({
    abi: artifact.abi,
    bytecode: artifact.bytecode.object as Hex,
    args: [v.chainId, v.layerId, v.creatorEvm, BigInt(v.layerHeight), stateRoot, v.validatorSetHash, BigInt(v.transactionCount), v.compressedStateProof, v.signature],
  });
  const res = await client.call({ data, gas: 30_000_000n });
  return BigInt(res.data ?? "0x0") === 1n;
}

const real = await probe(v.stateRoot);
const flipped = (v.stateRoot as string).slice(0, -2) + ((v.stateRoot as string).endsWith("00") ? "01" : "00");
const tampered = await probe(flipped as Hex);
console.log(`${v.layerId} anchor ${v.layerHeight} (state root ${(v.stateRoot as string).slice(0, 14)}…, creator ${v.creator}):`);
console.log(`  real pqcVerify on qorechain-diana: ${real ? "VALID" : "invalid"}`);
console.log(`  same anchor with one state-root byte changed: ${tampered ? "VALID (unexpected)" : "invalid"}`);
process.exit(real && !tampered ? 0 : 1);

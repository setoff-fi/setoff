// Rebuilds, from the chain alone, the netting STARKs NettingVerifier accepted, as Foundry vectors
// (contracts/test/vectors/onchain-epoch-<n>.json): the proof words come from the calldata of the `stage` transactions,
// the statement, members, nets and commitment from the `proveStaged` transaction, in the order the evidence record
// lists them. `forge test` then re-verifies each one (test/OnchainVectors.t.sol). No key is needed.
//   tsx src/stark-onchain-vectors.ts 19 20 25
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, decodeFunctionData, http, sha256, type Hex } from "viem";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { EVM_RPC } from "./evm.ts";

const root = new URL("../../", import.meta.url).pathname;
const pub = createPublicClient({ transport: http(EVM_RPC) });
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));

async function input(hash: Hex) {
  for (let i = 0; ; i++) {
    try {
      const tx = await pub.getTransaction({ hash });
      if (tx.to?.toLowerCase() !== dep.nettingVerifier.address.toLowerCase()) throw new Error(`${hash} is not sent to NettingVerifier`);
      return decodeFunctionData({ abi: nettingVerifierAbi, data: tx.input });
    } catch (e) {
      if (i >= 4 || !/429|rate|timeout/i.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
    }
  }
}

for (const epoch of process.argv.slice(2)) {
  const rec = JSON.parse(readFileSync(`${root}evidence/stark/onchain-epoch-${epoch}.json`, "utf8"));
  const words: bigint[] = [];
  for (const s of rec.stageTxs as { tx: Hex }[]) {
    const d = await input(s.tx);
    if (d.functionName !== "stage") throw new Error(`${s.tx} is not stage`);
    const [id, chunk] = d.args as readonly [Hex, readonly bigint[]];
    if (id.toLowerCase() !== rec.statementHash.toLowerCase()) throw new Error(`${s.tx} stages another id`);
    words.push(...chunk);
  }
  const p = await input(rec.verifyTx as Hex);
  if (p.functionName !== "proveStaged") throw new Error(`${rec.verifyTx} is not proveStaged`);
  const [statement, members, nets, commitment] = p.args as unknown as readonly [Hex, readonly Hex[], readonly bigint[], bigint];
  if (sha256(statement).toLowerCase() !== rec.statementHash.toLowerCase()) throw new Error(`epoch ${epoch}: statement hash differs`);
  const out = {
    epoch: Number(epoch), source: { stageTxs: rec.stageTxs.map((s: { tx: string }) => s.tx), proveStaged: rec.verifyTx },
    statement, statementHash: rec.statementHash, members, nets: nets.map(String), commitment: commitment.toString(), count: rec.count,
    proof: words.map(String),
  };
  // Numbers as JSON numbers would lose precision; forge's parseJsonUintArray/IntArray read decimal strings.
  writeFileSync(`${root}contracts/test/vectors/onchain-epoch-${epoch}.json`, JSON.stringify(out) + "\n");
  console.log(`epoch ${epoch}: ${words.length} words from ${rec.stageTxs.length} stage txs, proveStaged ${rec.verifyTx}`);
}

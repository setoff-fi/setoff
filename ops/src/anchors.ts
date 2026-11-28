// Records every anchor of setoff-1 in the AnchorVerifier on the EVM lane: the contract rebuilds the v2 anchor sign
// bytes, reads the rollup creator's ML-DSA-87 key with pqcKeyStatus and checks the signature with pqcVerify before
// storing the state root. Anchors already recorded are skipped. The relayer only pays gas.
//
//   tsx src/anchors.ts
import { readFileSync } from "node:fs";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anchorVerifierAbi } from "./abi/AnchorVerifier.ts";
import { getJson } from "./chain.ts";
import { pub } from "./court.ts";
import { relayerAccount, EVM_RPC } from "./evm.ts";
import { log } from "./util.ts";

const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const VERIFIER = dep.anchorVerifier.address as Hex;
const b64hex = (s: string | null) => (`0x${s ? Buffer.from(s, "base64").toString("hex") : ""}`) as Hex;

interface RawAnchor { layer_height: string; state_root: string; validator_set_hash: string | null; transaction_count: string; compressed_state_proof: string | null; pqc_aggregate_signature: string }
const { anchors } = (await getJson<{ anchors: RawAnchor[] }>(`/qorechain/multilayer/v1/anchors/${dep.rollupId}`)) ?? { anchors: [] };
const account = privateKeyToAccount((await relayerAccount()).privateKey as Hex);
const wallet = createWalletClient({ chain: pub.chain, transport: http(EVM_RPC), account });
let recorded = 0;
for (const a of anchors) {
  const h = BigInt(a.layer_height);
  const have = (await pub.readContract({ address: VERIFIER, abi: anchorVerifierAbi, functionName: "anchorAt", args: [h] })) as { recordedAt: bigint };
  if (have.recordedAt !== 0n) continue;
  const args = [h, b64hex(a.state_root), b64hex(a.validator_set_hash), BigInt(a.transaction_count), b64hex(a.compressed_state_proof), b64hex(a.pqc_aggregate_signature)] as const;
  const { request } = await pub.simulateContract({ address: VERIFIER, abi: anchorVerifierAbi, functionName: "recordAnchor", args, account });
  const hash = await wallet.writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  log(`anchor ${h} (state root ${b64hex(a.state_root).slice(0, 14)}…) recorded ${hash} status ${rc.status} gas ${rc.gasUsed}`);
  recorded++;
}
log(`${recorded} anchor(s) recorded; ${anchors.length} anchors on chain for ${dep.rollupId}`);

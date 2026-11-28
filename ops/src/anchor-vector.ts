// Writes contracts/test/vectors/anchor.json from a real setoff-1 anchor: the fields as the chain stores them, the v2
// sign bytes as the RDK builds them (anchorSignBytesV2) and the creator's ML-DSA-87 signature. The Solidity
// AnchorVerifier must rebuild identical bytes (contracts/test/AnchorVerifier.t.sol).
//
//   tsx src/anchor-vector.ts [layerHeight]
import { writeFileSync } from "node:fs";
import { anchorSignBytesV2 } from "@qorechain/rdk";
import { bech32ToHex, pqcVerify } from "@qorechain/sdk";

const REST = "https://api-testnet.qore.host";
const CHAIN_ID = "qorechain-diana";
const LAYER = "setoff-1";
const height = Number(process.argv[2] ?? 0);

interface RawAnchor {
  layer_id: string;
  layer_height: string;
  state_root: string;
  validator_set_hash: string | null;
  transaction_count: string;
  compressed_state_proof: string | null;
  pqc_aggregate_signature: string;
}
const get = async <T>(path: string) => (await (await fetch(REST + path, { headers: { "user-agent": "setoff" } })).json()) as T;
// "None" / null are how the REST gateway renders empty byte fields.
const b64hex = (s: string | null) => (!s || s === "None" ? "" : Buffer.from(s, "base64").toString("hex"));

const { anchors } = await get<{ anchors: RawAnchor[] }>(`/qorechain/multilayer/v1/anchors/${LAYER}`);
const a = anchors.find((x) => Number(x.layer_height) === height);
if (!a) throw new Error(`no anchor at height ${height}`);
const { rollup } = await get<{ rollup: { creator: string } }>(`/qorechain/rdk/v1/rollup/${LAYER}`);
const { account } = await get<{ account: { public_key: string } }>(`/qorechain/pqc/v1/account/${rollup.creator}`);

const fields = {
  chainId: CHAIN_ID,
  layerId: a.layer_id,
  layerHeight: Number(a.layer_height),
  stateRoot: b64hex(a.state_root),
  validatorSetHash: b64hex(a.validator_set_hash),
  transactionCount: Number(a.transaction_count),
  compressedStateProof: b64hex(a.compressed_state_proof),
};
const signBytes = anchorSignBytesV2(fields);
const signature = Buffer.from(a.pqc_aggregate_signature, "base64");
const pubkey = Buffer.from(account.public_key, "base64");
const valid = pqcVerify(pubkey, signBytes, signature);
if (!valid) throw new Error("the creator's signature does not verify over the RDK sign bytes");

const out = {
  ...fields,
  stateRoot: "0x" + fields.stateRoot,
  validatorSetHash: "0x" + fields.validatorSetHash,
  compressedStateProof: "0x" + fields.compressedStateProof,
  creator: rollup.creator,
  creatorEvm: "0x" + bech32ToHex(rollup.creator).replace(/^0x/, ""),
  signBytes: "0x" + Buffer.from(signBytes).toString("hex"),
  signature: "0x" + signature.toString("hex"),
  creatorPublicKey: "0x" + pubkey.toString("hex"),
  verifiedOffChain: valid,
};
writeFileSync(new URL("../../contracts/test/vectors/anchor.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(`anchor ${LAYER}@${height}: ${signBytes.length} sign bytes, signature ${signature.length} B, verifies off chain: ${valid}`);

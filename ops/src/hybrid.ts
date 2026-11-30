// Re-verifies, locally and with QoreChain's own signing kit (@qorechain/qoresign), both signatures of a native
// transaction: the classical secp256k1 one and the ML-DSA-87 one carried in the PQC hybrid extension, against the
// signer's registered ML-DSA-87 key. Nothing is taken from the chain's own verdict: the raw transaction bytes come from
// the node (CometBFT /tx), the keys from the auth and PQC modules.
import { addressFromPublicKey, fromBase64, verifyHybridTx } from "@qorechain/qoresign";
import { client, getJson } from "./chain.ts";
import { pqcKey } from "./inbox.ts";

export async function verifyHybridLocally(hash: string): Promise<{ valid: boolean; classical: boolean; pq: boolean; signer?: string; why?: string }> {
  const raw = (await (await fetch(`${client.network.endpoints.rpc}/tx?hash=0x${hash}`)).json()) as { result?: { tx: string } };
  if (!raw.result) return { valid: false, classical: false, pq: false, why: "not found" };
  const j = await getJson<{ tx: { auth_info: { signer_infos: { public_key: { "@type": string; key: string } }[] } }; tx_response: { height: string } }>(`/cosmos/tx/v1beta1/txs/${hash}`);
  const info = j?.tx.auth_info.signer_infos[0]?.public_key;
  if (!info) return { valid: false, classical: false, pq: false, why: "no signer info" };
  const type = /ethsecp256k1/i.test(info["@type"]) ? "eth_secp256k1" : "secp256k1";
  const pk = fromBase64(info.key);
  const signer = addressFromPublicKey(pk, type).bech32;
  const acct = await getJson<{ account: { account_number?: string; base_account?: { account_number: string } } }>(`/cosmos/auth/v1beta1/accounts/${signer}`);
  const accountNumber = BigInt(acct?.account.base_account?.account_number ?? acct?.account.account_number ?? 0);
  const check = (pq: Uint8Array | undefined) => {
    const r = verifyHybridTx({ txBytes: fromBase64(raw.result!.tx), chainId: client.network.chainId, accountNumber, classicalPublicKey: pk, classicalKeyType: type, pqPublicKey: pq, signBytesVersion: "either" });
    return { valid: r.valid && !!pq, classical: r.classical, pq: !!r.pq && (r.pq as { valid?: boolean }).valid !== false && !!pq };
  };
  // The signer's registered key now; if it does not verify, the key registered in the block before the transaction
  // (the one the chain checked it against): a MsgRotatePQCKey, or any transaction signed before a rotation, was
  // signed by the key the account had then.
  const now = check(await pqcKey(signer));
  if (now.valid) return { ...now, signer };
  const height = Number(j.tx_response.height);
  const prev = await pqcKey(signer, height - 1).catch(() => undefined);
  if (!prev) return { ...now, signer };
  const then = check(prev);
  return then.valid ? { ...then, signer, why: `signed by the key registered at height ${height - 1}, since rotated` } : { ...now, signer };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const h of process.argv.slice(2)) console.log(h.slice(0, 12), JSON.stringify(await verifyHybridLocally(h)));
}

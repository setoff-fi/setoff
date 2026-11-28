// Connect a seed-derived testnet account to QoreChain with hybrid (secp256k1 + ML-DSA-87) signing.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createClient,
  deriveNativeAccount,
  derivePqcCanonical,
  directSignerFromPrivateKey,
  ensurePqcRegistered,
  type TxClient,
  type PqcKeypair,
} from "@qorechain/sdk";

export const client = createClient(); // qorechain-diana, public endpoints
export const REST = client.network.endpoints.rest;

export function seed(name: string): string {
  return readFileSync(join(homedir(), ".config", "setoff", `${name}.mnemonic`), "utf8").trim();
}

export interface Account {
  address: string;
  pqcKeypair: PqcKeypair;
  tx: TxClient;
}

/** Connects account `index` of a seed file and registers its ML-DSA-87 key on first use. */
export async function connect(seedName: string, index = 0): Promise<Account> {
  const mnemonic = seed(seedName);
  const acc = await deriveNativeAccount(mnemonic, { accountIndex: index });
  const pqcKeypair = derivePqcCanonical(acc.address, mnemonic);
  const signer = await directSignerFromPrivateKey(acc.privateKey, "qor");
  const tx = await client.connectTx(signer, { pqcKeypair });
  await ensurePqcRegistered(tx, { pqcKeypair, rest: REST });
  return { address: acc.address, pqcKeypair, tx };
}

export async function balanceQor(address: string): Promise<number> {
  const res = await fetch(`${REST}/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uqor`);
  const json = (await res.json()) as { balance?: { amount: string } };
  return Number(json.balance?.amount ?? 0) / 1e6;
}

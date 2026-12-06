// Connect seed-derived testnet accounts to QoreChain with hybrid (secp256k1 + ML-DSA-87) signing.
import "./fetch-retry.ts";
import {
  createClient,
  deriveNativeAccount,
  derivePqcCanonical,
  directSignerFromPrivateKey,
  ensurePqcRegistered,
  type TxClient,
  type PqcKeypair,
} from "@qorechain/sdk";
import { createRdkClient, type RdkTxClient } from "@qorechain/rdk";
import { loadMnemonic, pqcGeneration, pqcKeyGeneration, roleKeys, type Role, type RoleKeys, roleSeed } from "./keys.ts";

export const client = createClient(); // qorechain-diana, public endpoints
export const rdk = createRdkClient(); // same network, RDK reads and rollup transactions
// @qorechain/rdk 0.9.0's RestClient.searchTxs stops after 50 pages of 100 transactions unless told otherwise, without
// saying so; fetchQledgerEntries calls it with the defaults, so once setoff-1's inbox passed 5,000 posts (entry 5097,
// 5 Dec) every later entry read as missing. Lift the cap for every reader that goes through this client.
const searchTxs = rdk.rest.searchTxs.bind(rdk.rest);
rdk.rest.searchTxs = (query, opts = {}) => searchTxs(query, { maxPages: 100_000, ...opts });
export const REST = client.network.endpoints.rest;
export const CHAIN_ID = client.network.chainId;
export const GAS_PRICE = "0.15uqor";

/**
 * A fixed fee for MsgChallengeBatch (no simulation round-trip), sized from the proof: the chain charges 10 gas per tx
 * byte before executing anything, and a batch of sealed posts makes a proof of hundreds of KB (batch 62's was 227 KB;
 * a flat 1.5M gas ran out at `txSize`).
 */
export function challengeFee(proof: Uint8Array) {
  const gas = 3_000_000 + 15 * proof.length;
  return { fee: { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * 0.15)) }], gas: String(gas) } };
}

export interface Account {
  address: string;
  pqcKeypair: PqcKeypair;
  tx: TxClient;
  rollup: RdkTxClient;
}

/** Connects account `index` of a seed file and registers its ML-DSA-87 key on first use. */
export async function connect(seedName: string, index = 0, mnemonic = loadMnemonic(seedName), generation = 0): Promise<Account> {
  const acc = await deriveNativeAccount(mnemonic, { accountIndex: index });
  // A role whose ML-DSA-87 key was rotated (MsgRotatePQCKey, docs/PROTOCOL.md §3.14) signs with its current generation.
  const pqcKeypair = pqcKeyGeneration(acc.address, mnemonic, generation);
  const signer = await directSignerFromPrivateKey(acc.privateKey, "qor");
  const tx = await client.connectTx(signer, { pqcKeypair });
  await ensurePqcRegistered(tx, { pqcKeypair, rest: REST });
  const rollup = await rdk.connectTx(signer, { pqcKeypair, gasPrice: GAS_PRICE });
  return { address: acc.address, pqcKeypair, tx, rollup };
}

export interface RoleAccount extends Account {
  keys: RoleKeys;
}

export async function connectRole(role: Role): Promise<RoleAccount> {
  const keys = await roleKeys(role);
  const { mnemonic, index } = roleSeed(role);
  const account = await connect("testnet", index, mnemonic, pqcGeneration(role));
  // The signing account must be the role's own: a role with its own seed derives at index 0 of that seed, never at
  // index 0 of the shared seed (which is the operator).
  if (account.address !== keys.address) throw new Error(`${role}: signer ${account.address} is not the role's address ${keys.address}`);
  return { ...account, keys };
}

export async function balanceQor(address: string): Promise<number> {
  const res = await fetch(`${REST}/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uqor`);
  const json = (await res.json()) as { balance?: { amount: string } };
  return Number(json.balance?.amount ?? 0) / 1e6;
}

export async function getJson<T>(path: string): Promise<T | undefined> {
  const res = await fetch(`${REST}${path}`);
  if (res.status === 404) return undefined;
  const body = (await res.json()) as T & { code?: number };
  if (!res.ok || (typeof body.code === "number" && body.code !== 0)) return undefined;
  return body;
}

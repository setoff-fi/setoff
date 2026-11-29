// The EVM relayer: a unified eth_secp256k1 account (coin type 60) that deploys the ClearingCourt and submits
// court transactions. It never authorizes anything itself — every member action it relays carries the member's
// ML-DSA-87 signature, checked on chain by pqcVerify.
//
// Before it may send EVM transactions, the account must hold a registered ML-DSA-87 key and an open EVM window,
// both set with hybrid-signed native transactions (MsgRegisterPQCKeyV2, MsgOpenEVMWindow).
import { StargateClient } from "@cosmjs/stargate";
import {
  EthNativeSigner, buildRegisterPqcKeyMsg, deriveUnifiedAccount, fetchEvmWindow,
  openEvmWindowMsg, signProofOfPossession, type UnifiedAccount,
} from "@qorechain/sdk";
import { CHAIN_ID, REST, client, getJson } from "./chain.ts";
import { loadMnemonic } from "./keys.ts";
import { log } from "./util.ts";
import { hexToBytes } from "@setoff/core";

export const EVM_RPC = "https://evm-testnet.qore.host";
export const RELAYER_INDEX = 10;

export async function relayerAccount(): Promise<UnifiedAccount> {
  return deriveUnifiedAccount(loadMnemonic(), RELAYER_INDEX);
}

export async function accountSeq(address: string) {
  const j = await getJson<{ account?: Record<string, unknown> }>(`/cosmos/auth/v1beta1/accounts/${address}`);
  const a = (j?.account ?? {}) as Record<string, unknown>;
  const base = (a.base_account ?? a) as { account_number?: string; sequence?: string };
  return { accountNumber: BigInt(base.account_number ?? 0), sequence: BigInt(base.sequence ?? 0) };
}

async function transport() {
  return StargateClient.connect(client.network.endpoints.rpc);
}

export async function sendNative(acc: UnifiedAccount, messages: Parameters<EthNativeSigner["sign"]>[0]["messages"], mode: "hybrid" | "classical", gas = 600_000) {
  const signer = new EthNativeSigner(acc, { rest: REST, signMode: mode });
  const { accountNumber, sequence } = await accountSeq(acc.cosmos);
  const fee = { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * 0.2)) }], gas: String(gas) };
  const res = await signer.signAndBroadcast(await transport(), { chainId: CHAIN_ID, messages, fee, accountNumber, sequence });
  if (res.code !== 0) throw new Error(`native tx ${res.transactionHash} failed (${res.code}): ${res.rawLog}`);
  return res.transactionHash;
}

export async function ensureRelayerPqc(acc: UnifiedAccount) {
  const status = await getJson<{ found?: boolean }>(`/qorechain/pqc/v1/account/${acc.cosmos}`);
  if (status?.found) return;
  const proof = signProofOfPossession({ chainId: CHAIN_ID, account: acc.cosmos, algorithmId: 1, keypair: acc.pqc });
  const msg = buildRegisterPqcKeyMsg(acc.cosmos, { pqcKeypair: acc.pqc, ecdsaPubkey: hexToBytes(acc.publicKey), proofOfPossession: proof });
  log(`relayer PQC key registered ${await sendNative(acc, [msg], "classical")}`);
}

/** Open (or replace) the relayer's EVM window. Unscoped for a deploy session, scoped to the court afterwards. */
export async function openWindow(acc: UnifiedAccount, opts: { blocks: number; maxTxs: number; maxValueQor: number; allowedTargets?: string[] }) {
  const msg = openEvmWindowMsg({
    sender: acc.cosmos, blocks: opts.blocks, maxTxs: opts.maxTxs, maxValue: String(Math.round(opts.maxValueQor * 1e6)),
    ...(opts.allowedTargets ? { allowedTargets: opts.allowedTargets } : {}),
  });
  log(`EVM window opened (${opts.allowedTargets ? `scoped to ${opts.allowedTargets.join(",")}` : "unscoped"}) ${await sendNative(acc, [msg], "hybrid")}`);
  return fetchEvmWindow({ rest: REST, address: acc.cosmos });
}

/** A small bank transfer from the relayer (hybrid-signed), e.g. to fund an outside watchtower's fees. Capped at 50 QOR. */
export async function relayerSend(acc: UnifiedAccount, to: string, qor: number) {
  if (!to.startsWith("qor1") || !(qor > 0) || qor > 50) throw new Error(`refusing to send ${qor} QOR to ${to} (1-50 QOR to a qor1 address)`);
  const msg = { typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: acc.cosmos, toAddress: to, amount: [{ denom: "uqor", amount: String(Math.round(qor * 1e6)) }] } };
  const hash = await sendNative(acc, [msg], "hybrid", 400_000);
  log(`relayer sent ${qor} QOR to ${to} ${hash}`);
  return hash;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const acc = await relayerAccount();
  console.log(`relayer ${acc.cosmos} / ${acc.evm}`);
  const cmd = process.argv[2];
  if (cmd === "register") await ensureRelayerPqc(acc);
  if (cmd === "send") await relayerSend(acc, process.argv[3], Number(process.argv[4]));
  if (cmd === "window") {
    const targets = process.argv[3] ? process.argv[3].split(",") : undefined;
    console.log(await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: targets }));
  }
}

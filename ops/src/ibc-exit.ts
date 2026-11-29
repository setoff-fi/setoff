// The cross-border leg: a member sends QOR it withdrew from the rollup to another chain over IBC (ICS-20), here Osmosis
// testnet through QoreChain's channel-1 and the testnet relayer. In the demo story, Corvid Remit (member-b, the remittance
// operator) moves its settled net payout out of QoreChain.
//
//   tsx src/ibc-exit.ts --check            read-only: channel and client state, receiver, denom on Osmosis
//   tsx src/ibc-exit.ts <qor> [role]       send and follow the packet until Osmosis credits it
import { createHash } from "node:crypto";
import { hexToBech32, bech32ToHex, ibc, ibcTimeoutTimestamp, toBase } from "@qorechain/sdk";
import { connectRole, getJson } from "./chain.ts";
import { roleKeys, type Role } from "./keys.ts";
import { log, sleep } from "./util.ts";

const CHANNEL = "channel-1";
const COUNTERPARTY = "osmo-test-5";
const OSMOSIS_REST = "https://lcd.osmotest5.osmosis.zone";

const get = async <T>(url: string): Promise<T> => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return (await r.json()) as T;
};

const ch = await getJson<{ channel: { state: string; counterparty: { channel_id: string } } }>(`/ibc/core/channel/v1/channels/${CHANNEL}/ports/transfer`);
const cs = await getJson<{ identified_client_state: { client_state: { chain_id: string; frozen_height?: { revision_height: string } } } }>(`/ibc/core/channel/v1/channels/${CHANNEL}/ports/transfer/client_state`);
const remote = ch!.channel.counterparty.channel_id;
const remoteCh = await get<{ channel: { state: string } }>(`${OSMOSIS_REST}/ibc/core/channel/v1/channels/${remote}/ports/transfer`);
const role = (process.argv[3] ?? "member-b") as Role;
const keys = await roleKeys(role);
const receiver = hexToBech32(bech32ToHex(keys.address), "osmo");
const denom = `ibc/${createHash("sha256").update(`transfer/${remote}/uqor`).digest("hex").toUpperCase()}`;
const client = cs!.identified_client_state.client_state;
const ready = ch!.channel.state === "STATE_OPEN" && remoteCh.channel.state === "STATE_OPEN" && client.chain_id === COUNTERPARTY && Number(client.frozen_height?.revision_height ?? 0) === 0;
log(`${CHANNEL} → ${COUNTERPARTY} ${remote}: ${ch!.channel.state} here, ${remoteCh.channel.state} there; receiver ${receiver}; denom there ${denom}`);
if (!ready) throw new Error("channel not usable; nothing sent");
if (process.argv[2] === "--check") process.exit(0);

const balanceThere = async () => BigInt((await get<{ balance?: { amount: string } }>(`${OSMOSIS_REST}/cosmos/bank/v1beta1/balances/${receiver}/by_denom?denom=${encodeURIComponent(denom)}`)).balance?.amount ?? "0");
const before = await balanceThere();
const acc = await connectRole(role);
const amount = toBase(process.argv[2] ?? "1");
const msg = ibc.transfer({
  sourcePort: "transfer", sourceChannel: CHANNEL, token: { denom: "uqor", amount }, sender: acc.address, receiver,
  timeoutTimestamp: ibcTimeoutTimestamp(1800), memo: process.env.IBC_MEMO ?? (role === "member-b" ? "Corvid Remit: settled net payout, cycle exit" : `setoff-1 withdrawal exit (${role})`),
});
const res = await acc.tx.signAndBroadcast([msg], "auto");
log(`${role} sent ${Number(amount) / 1e6} QOR over ${CHANNEL} to ${receiver}: ${res.transactionHash}`);
for (let i = 0; i < 60; i++) {
  await sleep(15_000);
  const now = await balanceThere().catch(() => before);
  if (now > before) {
    log(`credited on ${COUNTERPARTY}: ${receiver} holds ${Number(now) / 1e6} ${denom.slice(0, 12)}… (+${Number(now - before) / 1e6})`);
    process.exit(0);
  }
}
log("not credited within 15 minutes (relayer delay); the packet stays pending until relayed or timed out");

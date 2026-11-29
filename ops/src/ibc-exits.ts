// Every IBC exit (ICS-20 transfer out of QoreChain) sent from an address we hold: every `qor1…` address anywhere in
// deployments/qorechain-diana.json (members, the members' earlier shared-seed addresses, watchtowers, the operator, the
// relayer, the standby, …), each searched by `ibc_transfer.sender` on the public REST. Used by `npm run judge` (the
// list) and `npm run docs:numbers` (the count evidence/ibc-exit.md quotes). No key; ≤2 REST requests/s.
import { REST } from "./chain.ts";

export interface IbcExit {
  txhash: string;
  height: number;
  sender: string;
  /** Where the address sits in the deployments file, e.g. "membersSharedSeed.member-b". */
  role: string;
  receiver: string;
  amountUqor: number;
  srcChannel?: string;
  dstChannel?: string;
}

/** Every distinct qor1 address of the deployments file, with the first path it appears under. */
export function addressesOf(dep: unknown): { address: string; role: string }[] {
  const seen = new Map<string, string>();
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      if (/^qor1[02-9ac-hj-np-z]{38,}$/.test(v) && !seen.has(v)) seen.set(v, path);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(dep, "");
  return [...seen].map(([address, role]) => ({ address, role }));
}

type Event = { type: string; attributes: { key: string; value: string }[] };
type TxResp = { txhash: string; height: string; code: number; events?: Event[] };

async function search(query: string): Promise<TxResp[]> {
  const out: TxResp[] = [];
  for (let page = 1; ; page++) {
    let body: { total?: string; tx_responses?: TxResp[] } | undefined;
    for (let i = 0; ; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const res = await fetch(`${REST}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(query)}&limit=25&page=${page}`);
      if (res.status === 429 && i < 5) { await new Promise((r) => setTimeout(r, 2000 * 2 ** i)); continue; }
      if (!res.ok) throw new Error(`transaction search answered ${res.status}: ${query}`);
      body = await res.json();
      break;
    }
    const got = body?.tx_responses ?? [];
    out.push(...got);
    if (!got.length || out.length >= Number(body?.total ?? 0)) return out;
  }
}

const attrs = (e: Event) => Object.fromEntries(e.attributes.map((a) => [a.key, a.value])) as Record<string, string>;

/** Every successful ICS-20 transfer sent from an address of the deployments file, oldest first. */
export async function ibcExits(dep: unknown): Promise<IbcExit[]> {
  const out: IbcExit[] = [];
  for (const { address, role } of addressesOf(dep)) {
    for (const t of (await search(`ibc_transfer.sender='${address}'`)).filter((x) => x.code === 0)) {
      const ev = t.events ?? [];
      const pk = ev.filter((e) => e.type === "send_packet").map(attrs);
      for (const [i, tr] of ev.filter((e) => e.type === "ibc_transfer").map(attrs).entries()) {
        if (tr.sender !== address) continue;
        out.push({
          txhash: t.txhash, height: Number(t.height), sender: address, role, receiver: tr.receiver, amountUqor: Number(tr.amount),
          srcChannel: pk[i]?.packet_src_channel, dstChannel: pk[i]?.packet_dst_channel,
        });
      }
    }
  }
  return out.sort((a, b) => a.height - b.height);
}

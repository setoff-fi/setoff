// The full race record of setoff-1, read from the chain: every batch the chain rejected after a fraud proof, who forged
// it, which watcher's challenge won, whether that watcher is ours (by deployments/qorechain-diana.json) and the blocks.
// Nothing is picked: every `rdk_fraud_upheld` event of the rollup is a row.
//
//   tsx src/races.ts          read the chain (no key, ≤2 REST requests/s), store the record in docs/numbers.json
//                             (chain.races) and regenerate the docs (the table in evidence/fleet-races.md)
//   tsx src/races.ts --print  read the chain and print the table only
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = new URL("../../", import.meta.url).pathname;
const REST = "https://api-testnet.qore.host";

import { LAST_RACE_BEFORE_FIX, raceTable, type Race, type RaceRecord } from "./races-lib.ts";
export type { Race, RaceRecord };

/** Every account we hold that can challenge or forge, with the deployments file's name for it. */
export function ourAccounts(dep: Record<string, any>): Map<string, string> {
  const out = new Map<string, string>();
  const add = (a: unknown, label: string) => {
    const addr = typeof a === "string" ? a : a && typeof a === "object" ? (a as { address?: string }).address : undefined;
    if (addr?.startsWith("qor1") && !out.has(addr)) out.set(addr, label);
  };
  add(dep.watchtower, "watchtower (shared seed)");
  (dep.watchtowers ?? []).forEach((w: unknown, i: number) => add(w, `watchtower ${i + 1}`));
  add(dep.watchtower3, "watchtower-3");
  add(dep.watchtower4, "watchtower-4");
  add(dep.watchtowerCi, "watchtower-ci");
  for (const w of dep.fleetWatchers ?? []) add(w, w.label);
  for (const w of dep.watchtowerBond?.teamTestWatchers ?? []) add(w, w.label);
  add(dep.rogue, "rogue (drill submitter)");
  add(dep.standbySubmitter, "standby submitter");
  add(dep.operator, "operator");
  add(dep.relayer?.native, "relayer");
  for (const [m, a] of Object.entries(dep.members ?? {})) add(a, m);
  return out;
}

let last = 0;
async function get<T>(path: string): Promise<T> {
  for (let i = 0; ; i++) {
    const wait = last + 500 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    const res = await fetch(`${REST}${path}`);
    if (res.ok) return (await res.json()) as T;
    if ((res.status !== 429 && res.status < 500) || i >= 5) throw new Error(`${path}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
  }
}

type Attr = { key: string; value: string };
type Tx = { txhash: string; height: string; code?: number; timestamp: string; events?: { type: string; attributes?: Attr[] }[]; tx?: { body?: { messages?: { "@type": string }[] } } };
const attrs = (a?: Attr[]) => Object.fromEntries((a ?? []).map((x) => [x.key, x.value]));

async function search(query: string): Promise<Tx[]> {
  const out: Tx[] = [];
  for (let page = 1; ; page++) {
    const q = new URLSearchParams({ query, limit: "50", page: String(page), order_by: "ORDER_BY_ASC" });
    const r = await get<{ tx_responses?: Tx[]; total?: string }>(`/cosmos/tx/v1beta1/txs?${q}`);
    out.push(...(r.tx_responses ?? []));
    if (!r.tx_responses?.length || out.length >= Number(r.total ?? 0)) return out;
  }
}

export async function raceRecord(dep: Record<string, any> = JSON.parse(readFileSync(`${ROOT}deployments/qorechain-diana.json`, "utf8"))): Promise<RaceRecord> {
  const rollup: string = dep.rollupId;
  const ours = ourAccounts(dep);
  const tip = await get<{ block: { header: { height: string } } }>("/cosmos/base/tendermint/v1beta1/blocks/latest");
  const upheld = await search(`rdk_fraud_upheld.rollup_id='${rollup}'`);
  const races: Race[] = [];
  for (const tx of upheld) {
    if (tx.code) continue;
    for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_fraud_upheld") continue;
      const a = attrs(ev.attributes);
      races.push({
        batch: Number(a.batch_index), forger: a.submitter, forgerLabel: ours.get(a.submitter), winner: a.challenger,
        winnerLabel: ours.get(a.challenger), ours: ours.has(a.challenger) && a.challenger !== dep.rogue,
        challengeTx: tx.txhash, challengeHeight: Number(tx.height), time: tx.timestamp,
        rewardQor: Number(String(a.challenger_reward ?? "0").replace(/uqor$/, "")) / 1e6,
      });
    }
  }
  // The forged submission: the forger's last MsgSubmitBatch for that index at or before the challenge.
  for (const forger of new Set(races.map((r) => r.forger))) {
    const subs = (await search(`message.sender='${forger}'`)).filter((t) => !t.code && (t.tx?.body?.messages ?? []).some((m) => m["@type"] === "/qorechain.rdk.v1.MsgSubmitBatch"));
    for (const r of races.filter((x) => x.forger === forger)) {
      const hit = subs.filter((t) => Number(t.height) <= r.challengeHeight && (t.events ?? []).some((e) => e.type === "rdk_inbox_consumed" && attrs(e.attributes).rollup_id === rollup && Number(attrs(e.attributes).batch_index) === r.batch)).pop();
      if (hit) {
        r.forgedTx = hit.txhash;
        r.forgedHeight = Number(hit.height);
      }
    }
  }
  races.sort((x, y) => x.challengeHeight - y.challengeHeight);
  const since = races.filter((r) => r.challengeHeight > LAST_RACE_BEFORE_FIX);
  return {
    height: Number(tip.block.header.height),
    rejected: races.length,
    ours: races.filter((r) => r.ours).length,
    others: races.filter((r) => !r.ours).length,
    forgersOurs: races.every((r) => ours.has(r.forger)),
    sinceFix: since.length,
    sinceFixOurs: since.filter((r) => r.ours).length,
    races,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await raceRecord();
  if (process.argv.includes("--print")) {
    console.log(raceTable(r));
  } else {
    const { DOCS, NUMBERS_FILE, loadNumbers, render } = await import("./numbers-lib.ts");
    const saved = loadNumbers();
    if (!saved) throw new Error("docs/numbers.json is missing: run `npm run docs:numbers` first");
    saved.chain.races = r;
    writeFileSync(NUMBERS_FILE, JSON.stringify(saved, null, 2) + "\n");
    for (const f of DOCS) {
      const before = readFileSync(`${ROOT}${f}`, "utf8");
      const after = render(f, before, saved);
      if (after !== before) {
        writeFileSync(`${ROOT}${f}`, after);
        console.log(`updated ${f}`);
      }
    }
    console.log(raceTable(r));
  }
}

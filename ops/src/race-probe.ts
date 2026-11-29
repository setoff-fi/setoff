// How qorechain-diana orders the transactions of a block: by arrival, by sender, or by gas price? Two keys of our own
// send each other 1 uqor in the same block, in a chosen order and at chosen prices, and the block says who came first.
// Nothing else is touched. Writes evidence/race-probe.json.
//
//   tsx src/race-probe.ts
import { writeFileSync } from "node:fs";
import { Challenger, blockFeed, type CommittedBlock, type Signed } from "./race.ts";
import { log, sleep } from "./util.ts";

const a = await Challenger.open("watchtower-fleet");
const b = await Challenger.open("watchtower-fleet-2");
const [lo, hi] = a.address < b.address ? [a, b] : [b, a];
log(`lower address ${lo.address}, higher ${hi.address}`);

const blocks: CommittedBlock[] = [];
const waiters: ((b: CommittedBlock) => void)[] = [];
const feed = blockFeed((blk) => {
  blocks.push(blk);
  for (const w of waiters.splice(0)) w(blk);
});
const nextBlock = () => new Promise<CommittedBlock>((r) => waiters.push(r));

const GAS = 300_000;
const send = (from: Challenger, to: Challenger, price: number) =>
  from.sign([{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: from.address, toAddress: to.address, amount: [{ denom: "uqor", amount: "1" }] } }], GAS, price);

// first: sent first; second: sent `gapMs` later. Expected first in the block under each rule.
const cases = [
  { name: "higher price sent second", first: { k: hi, price: 0.12 }, second: { k: lo, price: 0.5 } },
  { name: "slightly higher price sent second", first: { k: hi, price: 0.15 }, second: { k: lo, price: 0.1500004 } },
  { name: "price 0.9 vs 0.15 (an integer priority would tie)", first: { k: hi, price: 0.15 }, second: { k: lo, price: 0.9 } },
  { name: "same price, lower address first", first: { k: lo, price: 0.15 }, second: { k: hi, price: 0.15 } },
  { name: "same price, higher address first", first: { k: hi, price: 0.15 }, second: { k: lo, price: 0.15 } },
  { name: "lower price sent first, lower address", first: { k: lo, price: 0.12 }, second: { k: hi, price: 0.5 } },
];
const out: Record<string, unknown>[] = [];
for (const c of cases) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await nextBlock();
    await sleep(150);
    const t1: Signed = await send(c.first.k, c.first.k === lo ? hi : lo, c.first.price);
    const t2: Signed = await send(c.second.k, c.second.k === lo ? hi : lo, c.second.price);
    const r1 = await c.first.k.send(t1);
    await sleep(150);
    const r2 = await c.second.k.send(t2);
    if (r1.code !== 0 || r2.code !== 0) {
      log(`${c.name}: refused (${r1.code} ${r1.log.slice(0, 80)} / ${r2.code} ${r2.log.slice(0, 80)})`);
      await lo.resync();
      await hi.resync();
      continue;
    }
    const find = async (hash: string) => {
      for (let i = 0; i < 20; i++) {
        const blk = blocks.find((x) => x.txs.some((t) => t.hash === hash));
        if (blk) return { height: blk.height, index: blk.txs.findIndex((t) => t.hash === hash), code: blk.txs.find((t) => t.hash === hash)!.code };
        await sleep(500);
      }
      return undefined;
    };
    const [p1, p2] = [await find(t1.hash), await find(t2.hash)];
    const same = p1 && p2 && p1.height === p2.height;
    const row = {
      case: c.name,
      sentFirst: { address: c.first.k.address, price: c.first.price, tx: t1.hash, ...p1 },
      sentSecond: { address: c.second.k.address, price: c.second.price, tx: t2.hash, ...p2 },
      sameBlock: !!same,
      firstInBlock: same ? (p1!.index < p2!.index ? "sent first" : "sent second") : undefined,
    };
    log(`${c.name}: ${same ? `block ${p1!.height}, first in block: ${row.firstInBlock}` : `different blocks (${p1?.height} / ${p2?.height}), again`}`);
    if (!same) continue;
    out.push(row);
    break;
  }
}
feed.close();
writeFileSync(new URL("../../evidence/race-probe.json", import.meta.url), JSON.stringify({ at: new Date().toISOString(), chainId: "qorechain-diana", cases: out }, null, 2) + "\n");
process.exit(0);

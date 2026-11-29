// A race drill on our own rollup only (setoff-1): the rogue (a second bonded submitter of ours) publishes a forged
// batch, exactly as `src/drill.ts` does, with no local watchtower round, so the fleet watcher (`src/fleet.ts watch`)
// races every other watcher on the network for it. Then the operator resubmits the honest batch.
//
//   tsx src/race-drill.ts [count]      count drills, one at a time (default 1)
//   tsx src/race-drill.ts 1 --ci       a drill for watchtower-ci: once the lock is held, dispatch the watchtower.yml
//                                      workflow in watch mode (gh, GH_TOKEN or ~/.config/setoff/gh-token-danaroma6)
//                                      and forge only when its run has reached the mempool watch
//
// Holds ~/.config/setoff/cycle.lock for each drill (waits until no one else holds it), since it uses the operator.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { toBase } from "@qorechain/sdk";
import { balanceQor, connect, connectRole, getJson, rdk } from "./chain.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { submitNextBatch } from "./sequencer.ts";
import { log, sleep } from "./util.ts";

const LOCK = `${homedir()}/.config/setoff/cycle.lock`;
const BOND = 1_000_000_000n;
const count = Number(process.argv[2] ?? 1);

async function withLock<T>(f: () => Promise<T>): Promise<T> {
  while (existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() !== String(process.pid)) {
    log(`cycle.lock held by ${readFileSync(LOCK, "utf8").trim()}, waiting`);
    await sleep(15_000);
  }
  writeFileSync(LOCK, String(process.pid));
  try {
    return await f();
  } finally {
    if (existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() === String(process.pid)) rmSync(LOCK, { force: true });
  }
}

/** Dispatches watchtower-ci in watch mode and waits until its run has been in the watch step long enough. */
async function dispatchCi() {
  const tokenFile = `${homedir()}/.config/setoff/gh-token-danaroma6`;
  const env = { ...process.env, GH_TOKEN: process.env.GH_TOKEN ?? readFileSync(tokenFile, "utf8").trim() };
  const gh = (args: string[]) => spawnSync("gh", [...args, "-R", "setoff-fi/setoff"], { env, encoding: "utf8" });
  const before = Date.now();
  const d = gh(["workflow", "run", "watchtower.yml", "-f", "watch_minutes=12"]);
  if (d.status !== 0) throw new Error(`gh workflow run: ${d.stderr.slice(0, 200)}`);
  let id = "";
  for (let i = 0; i < 30 && !id; i++) {
    await sleep(4000);
    const l = gh(["run", "list", "--workflow", "watchtower.yml", "-L", "3", "--json", "databaseId,createdAt,event"]);
    const runs = JSON.parse(l.stdout || "[]") as { databaseId: number; createdAt: string; event: string }[];
    id = String(runs.find((r) => r.event === "workflow_dispatch" && Date.parse(r.createdAt) >= before - 5000)?.databaseId ?? "");
  }
  if (!id) throw new Error("the dispatched watchtower-ci run did not appear");
  log(`watchtower-ci run ${id} dispatched; waiting for its round to finish`);
  for (let i = 0; i < 90; i++) {
    const v = gh(["run", "view", id, "--json", "status,conclusion,jobs"]);
    const run = JSON.parse(v.stdout || "{}") as { status?: string; conclusion?: string; jobs?: { steps?: { name: string; status: string; startedAt?: string }[] }[] };
    // A run GitHub refuses to start (e.g. the Actions spending limit) completes at once with no steps: forge nothing.
    if (run.status === "completed") throw new Error(`watchtower-ci run ${id} ended before its watch (${run.conclusion}); no batch forged`);
    const steps = run.jobs?.[0]?.steps ?? [];
    const round = steps.find((s) => s.status === "in_progress" && /round/i.test(s.name));
    if (round?.startedAt && Date.now() - Date.parse(round.startedAt) > 150_000) break; // the round takes ~90 s
    await sleep(5000);
  }
  log(`watchtower-ci run ${id} is in its mempool watch`);
}

const rogue = await connectRole("rogue");
const operator = await connectRole("operator");
for (let i = 0; i < count; i++) {
  await withLock(async () => {
    // The rogue's bond is slashed by every drill: re-bond it from the funding account.
    const bond = await rdk.rest.getSubmitterBond(ROLLUP_ID, rogue.address);
    if (BigInt(bond.amount) < BOND) {
      if ((await balanceQor(rogue.address)) < 1_005) {
        const funding = await connect("funding");
        const r = await funding.tx.bankSend(rogue.address, [{ denom: "uqor", amount: toBase("1005") }]);
        log(`funding -> rogue 1005 QOR ${r.transactionHash}`);
      }
      const r = await rogue.rollup.bondRollupSubmitter({ rollupId: ROLLUP_ID, amount: BOND });
      log(`rogue bonded 1,000 QOR ${r.transactionHash}`);
    }
    if (process.argv.includes("--ci")) await dispatchCi();
    // No batch of the operator's may be pending, so the forged one is the next.
    const inbox = await rdk.rest.getInbox(ROLLUP_ID);
    log(`drill ${i + 1}/${count}: inbox ${inbox.consumedSequence}/${inbox.headSequence}`);
    const latest = await getJson<{ batch?: { batch_index: string; status: string } }>(`/qorechain/rdk/v1/latest_batch/${ROLLUP_ID}`);
    if (latest?.batch?.status === "submitted") log(`batch ${latest.batch.batch_index} still in its window (fine: it is the operator's)`);
    const forged = Number(latest?.batch?.batch_index ?? -1) + 1;
    const res = spawnSync("npx", ["tsx", "src/drill.ts"], { env: { ...process.env, SENTINEL: "1" }, stdio: "inherit", cwd: new URL("..", import.meta.url).pathname });
    if (res.status !== 0) log(`drill.ts exited ${res.status}`);
    // The honest batch, by the operator, once the forged one is gone (rejected and rolled back).
    for (let t = 0; t < 120; t++) {
      const b = await getJson<{ batch?: { status: string } }>(`/qorechain/rdk/v1/batch/${ROLLUP_ID}/${forged}`);
      if (!b?.batch || b.batch.status === "rejected") break;
      if (t % 6 === 5) log(`forged batch ${forged} is still ${b.batch.status}`);
      await sleep(5_000);
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      const sub = await submitNextBatch(operator, ROLLUP_ID).catch((e) => (log(`resubmit: ${(e as Error).message.slice(0, 120)}`), undefined));
      if (sub) {
        log(`operator resubmitted the honest batch ${sub.plan.input.batchIndex}: ${sub.txHash}`);
        break;
      }
      const inb = await rdk.rest.getInbox(ROLLUP_ID);
      if (inb.headSequence === inb.consumedSequence) break;
      await sleep(10_000);
    }
  });
  if (i + 1 < count) await sleep(60_000);
}
process.exit(0);

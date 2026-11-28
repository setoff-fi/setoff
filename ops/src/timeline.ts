// Drives the time-dependent part of the epoch 2 scenario to the end, waiting on the chain's own clocks:
//   settleBy passes            → member-c claims member-b's unpaid 5 QOR on its margin
//   batches finalize (1 h)     → watchtower attests payments; settlement receipts; member-b's L1 withdrawal is paid
//   A's payment is attested    → a claim against member-a (who paid) is opened and disproved with the attestation
//   dispute window (70 min)    → the claim against member-b is executed from its margin
import { execFileSync } from "node:child_process";
import { getJson } from "./chain.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { log, sleep } from "./util.ts";

const run = (...args: string[]) => {
  log(`$ ${args.join(" ")}`);
  try {
    process.stdout.write(execFileSync("npx", ["tsx", ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" }));
    return true;
  } catch (e) {
    process.stdout.write(String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? "").split("\n").slice(-6).join("\n") + "\n");
    return false;
  }
};

const finalized = async (i: number) =>
  (await getJson<{ batch?: { status: string } }>(`/qorechain/rdk/v1/batch/${ROLLUP_ID}/${i}`))?.batch?.status === "finalized";

async function until(what: string, cond: () => Promise<boolean> | boolean) {
  log(`waiting: ${what}`);
  while (!(await cond())) await sleep(30_000);
}

const SETTLE_BY_EPOCH2 = Number(process.env.SETTLE_BY ?? 0);
await until("epoch 2 settleBy", () => Date.now() / 1000 > SETTLE_BY_EPOCH2 + 15);
run("src/court.ts", "claim", "2", "0"); // b → c, unpaid
const claimBAt = Date.now();

await until("batch 0 final", () => finalized(0));
run("src/settle.ts", "receipt", "0");
await until("batch 2 final (member-b's withdrawal)", () => finalized(2));
run("src/settle.ts", "execute");
run("src/settle.ts", "receipt", "2");
await until("batch 3 final (member-a's payment for epoch 2)", () => finalized(3));
run("src/watchtower.ts");
run("src/settle.ts", "receipt", "3");
run("src/court.ts", "claim", "2", "1"); // a → c, already paid
run("src/court.ts", "disprove", "2", "1");
run("src/court.ts", "status");

await until("dispute window of the claim against member-b", () => Date.now() > claimBAt + 4_260_000);
run("src/court.ts", "execute", "2", "0");
run("src/court.ts", "status");
log("timeline done");

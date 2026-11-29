// One full clearing epoch on testnet, end to end, for a live demo (about two minutes):
// open → epoch keys → sealed obligations → statement → co-signatures → net transfers → anchored batch,
// then the same inbox replayed as an outsider and as a member.
//
//   tsx src/demo.ts            the clearing epoch (about two minutes)
//   tsx src/demo.ts --stark    plus the netting STARK verified on chain: the court refuses to lock before the proof,
//                              the proof is verified with every member's co-signature, then the court locks (≈ 14 min: start it before a live demo)
// It holds ~/.config/setoff/cycle.lock while it runs and refuses to start during a daemon cycle.
import { execFileSync } from "node:child_process";
import { nettingSavings } from "@setoff/core";
import { replayAs } from "./epoch.ts";
import { roleKeys } from "./keys.ts";
import { log } from "./util.ts";

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const LOCK = `${homedir()}/.config/setoff/cycle.lock`;
if (existsSync(LOCK)) throw new Error("a daemon cycle is running (cycle.lock): start the demo when it ends");
writeFileSync(LOCK, String(process.pid));
process.on("exit", () => rmSync(LOCK, { force: true }));
const STARK = process.argv.includes("--stark");
const run = (title: string, script: string, args: string[]) => {
  log(`── ${title}`);
  const out = execFileSync("npx", ["tsx", script, ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
  process.stdout.write(out.split("\n").filter(Boolean).map((l) => `   ${l}`).join("\n") + "\n");
};
const step = (title: string, ...args: string[]) => {
  log(`── ${title}`);
  const out = execFileSync("npx", ["tsx", "src/epoch.ts", ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
  process.stdout.write(out.split("\n").filter(Boolean).map((l) => `   ${l}`).join("\n") + "\n");
};

const TRADES: [string, string, string, string][] = [
  ["member-a", "member-b", "18", "FX swap USD/QOR"],
  ["member-b", "member-c", "11.5", "Repo interest"],
  ["member-c", "member-a", "9", "Collateral fee"],
  ["member-b", "member-a", "6.25", "Rebate"],
  ["member-a", "member-c", "4", "Invoice 1251"],
];

step("operator opens the epoch and seals its key to each member (ML-KEM-1024)", "open", "3600");
for (const [d, c, q, memo] of TRADES) step(`${d} signs an obligation to ${c} (ML-DSA-87); it posts it sealed from its own account`, "oblige", d, c, q, memo);
step("operator publishes the net payment plan", "close");
for (const m of ["member-a", "member-b", "member-c"]) step(`${m} recomputes the plan from the sealed obligations and co-signs`, "cosign", m);
const r = await replayAs("member-a");
const v = [...r.epochs.values()].sort((a, b) => (a.epoch < b.epoch ? 1 : -1))[0];
const debtors = new Set(v.agreed!.statement.payments.map((p) => p.debtor));
for (const m of ["member-a", "member-b", "member-c"] as const) {
  if (debtors.has((await roleKeys(m)).address)) step(`${m} pays its net on the ledger (qledger-v1 transfer, ML-DSA-44)`, "pay", m);
}
if (STARK) {
  run(`the netting STARK of epoch ${v.epoch} is proven and verified on chain with every member's co-signature (the court refuses to lock first)`, "src/stark-onchain.ts", [String(v.epoch), "--refuse-first"]);
  for (let i = 0; i < v.agreed!.statement.payments.length; i++) run(`the court locks payment #${i}'s margin, now that the netting is proven`, "src/court.ts", ["lock", String(v.epoch), String(i)]);
}
step("operator submits the batch, anchored with ML-DSA-87", "batch");

const s = nettingSavings(v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation), v.agreed!.statement.payments);
log(`epoch ${v.epoch}: ${s.transfersBefore} obligations, ${Number(s.gross) / 1e6} QOR gross → ${s.transfersAfter} payments, ${Number(s.settled) / 1e6} QOR on the ledger`);
const outside = (await replayAs()).epochs.get(v.epoch)!;
log(`an outsider replaying the same inbox sees ${outside.unreadableSealed.length} sealed posts and ${outside.obligations.length} readable obligations`);

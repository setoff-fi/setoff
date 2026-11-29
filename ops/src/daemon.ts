// The Setoff operations daemon: runs the clearing house on testnet on a schedule, with a concrete scenario.
//
// Scenario: three payment providers settle their mutual flows once per cycle instead of payment by payment.
//   member-a  Halden Pay     a card acquirer: merchants' card payments, refunds, chargebacks
//   member-b  Corvid Remit   a remittance operator (Europe → West Africa corridor)
//   member-c  Tessel Wallet  a consumer wallet: top-ups by card, remittances received, cash-outs
// Every cycle they owe each other for card top-ups, refunds, remittance payouts, FX conversions and chargebacks.
// In this demo 1 QOR stands for 1,000 EUR of settlement value.
//
// Each cycle: top up ledger accounts if needed → open an epoch (demo epochs include the published observer, every
// other one is confidential) → 5–8 sealed obligations → statement → three co-signatures → margin locks in the court →
// net transfers → batch → one member withdraws to L1 → pay finalized withdrawals → both watchtowers' rounds →
// record new anchors in the AnchorVerifier. Results are appended to evidence/operations.jsonl.
//
//   tsx src/daemon.ts                 every CYCLE_MINUTES (default 120; the testnet deployment runs with 30)
//   tsx src/daemon.ts --once
import { execFileSync } from "node:child_process";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { ledgerAt } from "./inbox.ts";
import { rdk } from "./chain.ts";
import { replayAs, ROLLUP_ID } from "./epoch.ts";
import { roleKeys, type Role } from "./keys.ts";
import { log, sleep } from "./util.ts";

export const PERSONAS: Record<string, string> = { "member-a": "Halden Pay", "member-b": "Corvid Remit", "member-c": "Tessel Wallet" };
const OUT = new URL("../../evidence/operations.jsonl", import.meta.url).pathname;
const CYCLE_MS = Number(process.env.CYCLE_MINUTES ?? 120) * 60_000;

// Amounts and flows come from a cryptographic random source: a confidential epoch's obligations must not be
// recomputable from this code (an earlier version used a public seeded generator; see LIMITS §17).
const rng = () => () => randomBytes(4).readUInt32BE(0) / 2 ** 32;

type Flow = [Role, Role, string, [number, number]];
const FLOWS: Flow[] = [
  ["member-c", "member-a", "Card top-ups processed", [3, 9]],
  ["member-a", "member-c", "Merchant refunds to wallet holders", [0.5, 2.5]],
  ["member-b", "member-c", "Remittance payouts credited to wallets", [4, 12]],
  ["member-c", "member-b", "Outbound remittances funded", [1, 5]],
  ["member-a", "member-b", "FX conversion EUR→XOF", [2, 7]],
  ["member-b", "member-a", "Card chargebacks", [0.2, 1.5]],
  ["member-c", "member-a", "Interchange and scheme fees", [0.1, 0.8]],
  ["member-b", "member-a", "Corridor liquidity fee", [0.3, 1.2]],
];

function obligations(epoch: number) {
  const r = rng();
  const n = 5 + Math.floor(r() * 4);
  const picks = [...FLOWS].sort(() => r() - 0.5).slice(0, n);
  return picks.map(([d, c, what, [lo, hi]]) => {
    const amount = Math.round((lo + r() * (hi - lo)) * 100) / 100;
    const count = 40 + Math.floor(r() * 900);
    return { debtor: d, creditor: c, amount: amount.toFixed(2), memo: `${what}, cycle ${epoch} (${count} payments)` };
  });
}

const cli = (args: string[], env: Record<string, string> = {}) => {
  try {
    return execFileSync("npx", ["tsx", ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", env: { ...process.env, ...env } });
  } catch (e) {
    const out = String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? "");
    log(`  ! ${args.join(" ")}: ${out.split("\n").filter(Boolean).slice(-2).join(" | ").slice(0, 300)}`);
    return "";
  }
};
const txs = (out: string) => [...out.matchAll(/\b([0-9A-F]{64}|0x[0-9a-f]{64})\b/g)].map((m) => m[1]);

// While a cycle runs, ~/.config/setoff/cycle.lock exists, so another tool using the operator (a live demo run) can wait.
const LOCK = `${homedir()}/.config/setoff/cycle.lock`;

async function cycle() {
  writeFileSync(LOCK, String(process.pid));
  try {
    await runCycle();
  } finally {
    rmSync(LOCK, { force: true });
  }
}

async function runCycle() {
  const t0 = Date.now();
  const record: Record<string, unknown> = { startedAt: new Date().toISOString() };
  // 0. Members' L1 balances: the operator tops a member up when it runs low (cycles every 30 min drain fees).
  {
    const { connectRole, balanceQor } = await import("./chain.ts");
    const { toBase } = await import("@qorechain/sdk");
    for (const m of ["member-a", "member-b", "member-c"] as Role[]) {
      const addr = (await roleKeys(m)).address;
      if ((await balanceQor(addr)) < 60) {
        const op = await connectRole("operator");
        const res = await op.tx.bankSend(addr, [{ denom: "uqor", amount: toBase("100") }]);
        log(`topped up ${m} with 100 QOR ${res.transactionHash}`);
      }
    }
  }
  // 1. Ledger balances.
  const inbox = await rdk.rest.getInbox(ROLLUP_ID);
  const ledger = await ledgerAt(ROLLUP_ID, inbox.headSequence);
  for (const m of ["member-a", "member-b", "member-c"] as Role[]) {
    const bal = Number(ledger.get((await roleKeys(m)).qledger.accountId).balance) / 1e6;
    if (bal < 25) cli(["src/epoch.ts", "deposit", m, "30"]);
  }
  // 2. The epoch.
  const r0 = await replayAs("operator");
  const next = Number([...r0.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n)) + 1;
  const confidential = next % 2 === 1;
  record.epoch = next;
  record.confidential = confidential;
  const opened = cli(["src/epoch.ts", "open", String(Number(process.env.SETTLE_SECONDS ?? 900))], confidential ? { OBSERVERS: "" } : {});
  record.open = txs(opened);
  const obls = obligations(next);
  // A confidential epoch's obligations are logged as a count only: the log is public, the obligations are not.
  record.obligations = confidential ? { count: obls.length } : obls.map((o) => ({ from: PERSONAS[o.debtor], to: PERSONAS[o.creditor], qor: Number(o.amount), memo: o.memo }));
  for (const o of obls) cli(["src/epoch.ts", "oblige", o.debtor, o.creditor, o.amount, o.memo]);
  const closed = cli(["src/epoch.ts", "close"]);
  record.statement = txs(closed);
  for (const m of ["member-a", "member-b", "member-c"]) cli(["src/epoch.ts", "cosign", m, String(next)]);
  // 3. Lock every payment's debtor margin in the court, then pay.
  const r1 = await replayAs("watchtower");
  const v = r1.epochs.get(BigInt(next));
  const plan = v?.agreed?.statement.payments ?? [];
  for (let i = 0; i < plan.length; i++) cli(["src/court.ts", "lock", String(next), String(i)]);
  const debtors = new Set(plan.map((p) => p.debtor));
  for (const m of ["member-a", "member-b", "member-c"] as Role[]) if (debtors.has((await roleKeys(m)).address)) cli(["src/epoch.ts", "pay", m, String(next)]);
  record.batch = txs(cli(["src/epoch.ts", "batch"]));
  // 4. A withdrawal to L1 (rotating member), paying finalized withdrawals, watchtowers, anchors.
  // Two members withdraw each cycle, so every batch's withdrawals root is a Merkle tree with several leaves.
  const ms = ["member-a", "member-b", "member-c"] as Role[];
  const ws = [ms[next % 3], ms[(next + 1) % 3]];
  record.withdrawals = ws.map((w, k) => ({ member: PERSONAS[w], txs: txs(cli(["src/settle.ts", "withdraw", w, (1 + k + (next % 3) * 0.25).toFixed(2)])) }));
  cli(["src/epoch.ts", "batch"]);
  record.withdrawalsPaid = txs(cli(["src/settle.ts", "execute"]));
  cli(["src/watchtower.ts"]);
  cli(["src/watchtower.ts"], { WATCHTOWER_ROLE: "watchtower-2" });
  cli(["src/watchtower.ts"], { WATCHTOWER_ROLE: "watchtower-3" });
  cli(["src/watchtower.ts"], { WATCHTOWER_ROLE: "watchtower-4" });
  record.anchors = txs(cli(["src/anchors.ts"]));
  if (v?.agreed) {
    const gross = v.obligations.filter((o) => o.status === "valid").reduce((s, o) => s + Number(o.obligation.amount), 0) / 1e6;
    const settled = plan.reduce((s, p) => s + Number(p.amount), 0) / 1e6;
    // The net plan is public on the ledger; the gross is not, for a confidential epoch.
    record.netting = confidential ? { obligations: obls.length, payments: plan.length, settledQor: settled } : { obligations: obls.length, grossQor: gross, payments: plan.length, settledQor: settled };
  }
  record.minutes = Math.round((Date.now() - t0) / 600) / 100;
  appendFileSync(OUT, JSON.stringify(record) + "\n");
  log(`cycle ${next} done in ${record.minutes} min (${confidential ? "confidential" : "demo"} epoch)`, confidential ? "" : record.netting ?? "");
}

if (process.argv.includes("--once")) await cycle();
else {
  for (;;) {
    try {
      await cycle();
    } catch (e) {
      log(`cycle failed: ${(e as Error).message}`);
    }
    await sleep(CYCLE_MS);
  }
}

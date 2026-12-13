// The Setoff operations daemon: runs the clearing house on testnet on a schedule, with a concrete scenario.
//
// Scenario: six payment providers settle their mutual flows once per cycle instead of payment by payment (the list,
// shared with the web app, is deployments/personas.json; every one trades in every epoch, in this order):
//   member-a  Halden Pay        a card acquirer: merchants' card payments, refunds, chargebacks
//   member-b  Corvid Remit      a remittance operator (Europe → West Africa corridor)
//   member-c  Tessel Wallet     a consumer wallet: top-ups by card, remittances and salaries received, cash-outs
//   member-d  Marlow Bank       a merchant bank: merchants' settlement accounts, employers' payroll accounts
//   member-e  Pellam Payroll    a payroll provider: salaries into wallets, contractor payouts abroad
//   member-f  Quillon Exchange  a crypto off-ramp: stablecoin cash-outs to bank accounts and wallets
// Every cycle they owe each other for card top-ups, refunds, remittance payouts, FX conversions, chargebacks, merchant
// settlement, payroll and stablecoin cash-outs. In this demo 1 QOR stands for 1,000 EUR of settlement value.
//
// Each cycle: top up members' L1 and ledger accounts if needed → open an epoch with the six trading members (demo
// epochs include the published observer, every other one is confidential) → 10–16 sealed obligations, every member in
// at least one, 26–36 in every fourth (busy) cycle (at most 64: the netting proof's capacity since court v8; 16
// before) → statement → six co-signatures (courts v11 and v12: each member's cosign6 over the C, two elements, and the eight
// debt-set roots IT recomputed, its own root from its own outbox, i.e. the obligations it signed; a member refuses if
// the inbox charges it anything else) → the netting STARK proved and verified on chain (court v12's epochs:
// NettingVerifierV7, V6's proof over begin + queries transactions each under the chain's 16,777,216-gas cap; court
// v11's: NettingVerifierV6 in one transaction; 8 members / 64 obligations, no slot's debtor public, every member's
// cosign6 checked with pqcVerify) → expired margin locks released and each debtor's margin topped up to cover its locks → margin locks in
// the court (it checks the debtor's cosign6) → net
// transfers → batch → two members withdraw to L1 → pay finalized withdrawals → the watchtowers' rounds → record new
// anchors in the AnchorVerifier and the AnchorRegistry (attested final once finalized) → re-execute the inbox and
// record which net payments qledger APPLIED (`settledQor` counts only those; a skipped transfer is recorded with its
// reason). Results are appended to evidence/operations.jsonl.
//
//   tsx src/daemon.ts                 every CYCLE_MINUTES (default 30, as on the testnet deployment)
//   tsx src/daemon.ts --once
//   CYCLE_LOCK_OWNER=<s>              the cycle lock's owner string (default: the process id), so a cycle can run
//                                     under a lock its caller already took
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { ledgerAt } from "./inbox.ts";
import { rdk } from "./chain.ts";
import { replayAs, ROLLUP_ID } from "./epoch.ts";
import { roleKeys, type Role } from "./keys.ts";
import { PERSONAS, TRADING } from "./personas.ts";
import { log, sleep } from "./util.ts";

export { PERSONAS };
const OUT = new URL("../../evidence/operations.jsonl", import.meta.url).pathname;
const CYCLE_MS = Number(process.env.CYCLE_MINUTES ?? 30) * 60_000;

// Amounts and flows come from a cryptographic random source: a confidential epoch's obligations must not be
// recomputable from this code (an earlier version used a public seeded generator; see LIMITS §17).
const rng = () => () => randomBytes(4).readUInt32BE(0) / 2 ** 32;

type Flow = [Role, Role, string, [number, number]];
const FLOWS: Flow[] = [
  // Halden Pay, Corvid Remit, Tessel Wallet
  ["member-c", "member-a", "Card top-ups processed", [3, 9]],
  ["member-a", "member-c", "Merchant refunds to wallet holders", [0.5, 2.5]],
  ["member-b", "member-c", "Remittance payouts credited to wallets", [4, 12]],
  ["member-c", "member-b", "Outbound remittances funded", [1, 5]],
  ["member-a", "member-b", "FX conversion EUR→XOF", [2, 7]],
  ["member-b", "member-a", "Card chargebacks", [0.2, 1.5]],
  ["member-c", "member-a", "Interchange and scheme fees", [0.1, 0.8]],
  ["member-b", "member-a", "Corridor liquidity fee", [0.3, 1.2]],
  // Marlow Bank: merchant settlement and employers' payroll
  ["member-a", "member-d", "Card sales settled to merchants' accounts", [4, 10]],
  ["member-d", "member-a", "Merchant processing fees", [0.2, 1.2]],
  ["member-d", "member-e", "Employers' payroll funding", [5, 12]],
  // Pellam Payroll: salaries and contractors
  ["member-e", "member-c", "Salaries paid into wallets", [3, 9]],
  ["member-e", "member-b", "Contractor payouts abroad", [1, 4]],
  ["member-e", "member-d", "Payroll tax withholdings remitted", [0.5, 2.5]],
  // Quillon Exchange: stablecoin on- and off-ramp
  ["member-c", "member-f", "Stablecoin purchases by wallet holders", [1, 5]],
  ["member-f", "member-c", "Stablecoin cash-outs to wallets", [2, 7]],
  ["member-f", "member-d", "Stablecoin cash-outs to bank accounts", [2, 6]],
  ["member-b", "member-f", "Corridor stablecoin liquidity bought", [1, 4]],
  ["member-f", "member-b", "Stablecoin remittances paid out in XOF", [0.5, 3]],
];

function shuffle<T>(xs: T[], r: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * A cycle's obligations: 10–16 of the flows, chosen so that every trading member owes or is owed in at least one;
 * every fourth cycle is a busy one with 26–36 (each flow up to twice, different amounts), within the netting proof's
 * capacity (64 since court v8; 16 before).
 */
function obligations(epoch: number, busyAllowed = courtCapacity() > 16) {
  const r = rng();
  const busy = epoch % 4 === 0 && busyAllowed;
  const n = busy ? 26 + Math.floor(r() * 11) : 10 + Math.floor(r() * 7);
  const pool = shuffle(busy ? [...FLOWS, ...FLOWS] : FLOWS, r);
  // First the flows that bring in a member not yet in the cycle, then the rest of the shuffled pool.
  const uncovered = new Set<Role>(TRADING);
  const picks: number[] = [];
  pool.forEach(([d, c], i) => {
    if (!uncovered.has(d) && !uncovered.has(c)) return;
    picks.push(i);
    uncovered.delete(d);
    uncovered.delete(c);
  });
  for (let i = 0; i < pool.length && picks.length < n; i++) if (!picks.includes(i)) picks.push(i);
  return shuffle(picks.map((i) => pool[i]), r).map(([d, c, what, [lo, hi]]) => {
    const amount = Math.round((lo + r() * (hi - lo)) * 100) / 100;
    const count = 40 + Math.floor(r() * 900);
    return { debtor: d, creditor: c, amount: amount.toFixed(2), memo: `${what}, cycle ${epoch} (${count} payments)` };
  });
}

/** The live court's netting-proof capacity in obligations (src/epoch.ts PROOF_SLOTS: 64 with court v8, 16 before). */
function courtCapacity(): number {
  const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
  const live = String(dep.clearingCourt).toLowerCase();
  // court v8 and every later court (v12 and on included)
  return Object.keys(dep).some((k) => /^clearingCourtV\d+$/.test(k) && Number(k.slice(13)) >= 8 && String(dep[k]?.address ?? "").toLowerCase() === live) ? 64 : 16;
}

const cli = (args: string[], env: Record<string, string> = {}, timeout?: number) => {
  try {
    return execFileSync("npx", ["tsx", ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 16 << 20, ...(timeout ? { timeout } : {}) });
  } catch (e) {
    const out = String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? "");
    log(`  ! ${args.join(" ")}: ${out.split("\n").filter(Boolean).slice(-2).join(" | ").slice(0, 300)}`);
    return "";
  }
};
const txs = (out: string) => [...out.matchAll(/\b([0-9A-F]{64}|0x[0-9a-f]{64})\b/g)].map((m) => m[1]);

/**
 * Keeps the relayer's scoped EVM window alive: a proven epoch costs about 10 relayer transactions with v2 (9 staging
 * transactions of two data contracts each, and proveStaged) plus the locks, so the window is re-opened, with the same
 * targets, before it runs short.
 */
async function ensureRelayerWindow() {
  const { fetchEvmWindow } = await import("@qorechain/sdk");
  const { REST } = await import("./chain.ts");
  const { openWindow, relayerAccount } = await import("./evm.ts");
  const acc = await relayerAccount();
  const w = (await fetchEvmWindow({ rest: REST, address: acc.cosmos })) as unknown as { live?: boolean; remainingTxs?: bigint; remainingBlocks?: bigint; remainingValue?: bigint; allowedTargets?: string[] };
  const short = !w?.live || Number(w.remainingTxs ?? 0) < 40 || Number(w.remainingBlocks ?? 0) < 3_000 || Number(w.remainingValue ?? 0) < 300e6;
  if (!short) return undefined;
  if (!w?.allowedTargets?.length) throw new Error("the relayer window has no scoped targets to renew");
  await openWindow(acc, { blocks: 17_000, maxTxs: 200, maxValueQor: 3_000, allowedTargets: w.allowedTargets });
  return "renewed";
}

/** Proves epoch `epoch`'s netting and verifies it on chain (src/stark-onchain.ts); never throws. */
async function proveOnChain(epoch: number) {
  const t = Date.now();
  try {
    const window = await ensureRelayerWindow();
    const { balanceQor } = await import("./chain.ts");
    const { relayerAccount } = await import("./evm.ts");
    const relayer = (await relayerAccount()).cosmos;
    const before = await balanceQor(relayer);
    // The first epoch of a court also records the court refusing its lock before the proof exists.
    //    ("first": no earlier evidence file holds a refusal by the live court.)
    const { readFileSync, existsSync, readdirSync } = await import("node:fs");
    const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
    const dir = new URL("../../evidence/stark/", import.meta.url).pathname;
    const refusedAlready = readdirSync(dir).some((f) => /^onchain-epoch-\d+\.json$/.test(f) && String(JSON.parse(readFileSync(dir + f, "utf8")).refusedBeforeProof?.court ?? "").toLowerCase() === String(dep.clearingCourt).toLowerCase());
    const isLive = (c?: { address?: string }) => c?.address?.toLowerCase() === String(dep.clearingCourt).toLowerCase();
    // the clearingCourtVn entry of the live court (v7 and later; v6 otherwise)
    const live = Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k) && Number(k.slice(13)) >= 7).map((k) => dep[k]).find(isLive) ?? dep.clearingCourtV6;
    const first = !!live && epoch >= live.firstEpoch && !refusedAlready;
    // V6's prover peaks at about 4.5 GB (docs/V6-DESIGN.md §4): a larger heap than Node's default
    // STARK_FLAGS (e.g. --forge-set) adds evidence flags to this cycle's proof
    const extra = (process.env.STARK_FLAGS ?? "").split(" ").filter(Boolean);
    const out = cli(["src/stark-onchain.ts", String(epoch), ...(first ? ["--refuse-first"] : []), ...extra], { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=8192`.trim() }, 25 * 60_000);
    const seconds = Math.round((Date.now() - t) / 100) / 10;
    const file = new URL(`../../evidence/stark/onchain-epoch-${epoch}.json`, import.meta.url).pathname;
    const rec = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
    if (!out || !rec?.verifyTx) {
      log(`  ! epoch ${epoch}: netting proof not verified on chain (${seconds} s); its locks will be refused by the court`);
      return { ok: false, seconds, ...(window ? { window } : {}) };
    }
    const stageGas = (rec.stageTxs as { gasUsed: string }[]).reduce((s, x) => s + Number(x.gasUsed), 0);
    // The relayer's balance difference; a top-up during the cycle makes it meaningless, so it is then not recorded.
    const diff = Math.round((before - (await balanceQor(relayer))) * 100) / 100;
    const costQor = diff > 0 ? diff : undefined;
    const res = {
      ok: true, seconds, provingSeconds: rec.provingSeconds, proofBytes: rec.proofBytes, commitment: rec.commitment,
      verifierVersion: rec.verifierVersion ?? 1, ...(rec.cosignatures ? { memberCosignatures: rec.cosignatures.length } : {}),
      verifyTx: rec.verifyTx, verifyGas: Number(rec.verifyGas),
      // V7: every verification transaction (begin, then the queries; verifyTx is the last, which writes the record)
      ...(rec.beginTx ? { beginTx: rec.beginTx, verifyTxs: rec.verifyTxs, verifyGasMax: Number(rec.verifyGasMax) } : {}),
      stageTxs: (rec.stageTxs as { tx: string }[]).map((x) => x.tx), stageGas,
      totalGas: stageGas + Number(rec.verifyGas), relayerQor: costQor, ...(window ? { window } : {}),
      ...(rec.refusedBeforeProof ? { refusedBeforeProof: rec.refusedBeforeProof.tx } : {}),
    };
    log(`epoch ${epoch}: netting proven on chain in ${seconds} s (proving ${rec.provingSeconds} s), ${res.totalGas.toLocaleString("en-US")} gas, ${costQor ?? "n/a (relayer topped up during the cycle)"} QOR, ${rec.beginTx ? `begin ${rec.beginTx} + ${rec.queryTxs.length} queries transactions, the last ${rec.verifyTx} (at most ${Number(rec.verifyGasMax).toLocaleString("en-US")} gas in one)` : `proveStaged ${rec.verifyTx}`}`);
    return res;
  } catch (e) {
    log(`  ! epoch ${epoch}: netting proof step failed: ${(e as Error).message}`);
    return { ok: false, seconds: Math.round((Date.now() - t) / 100) / 10, error: (e as Error).message.slice(0, 200) };
  }
}

/** The outcome of each payment of `epoch` on the ledger, re-read from the chain (retried: the node indexes posts late). */
async function paymentsOf(epoch: number) {
  const { outcomes } = await import("./applied.ts");
  for (let i = 0; ; i++) {
    try {
      return (await outcomes()).filter((p) => p.epoch === BigInt(epoch));
    } catch (e) {
      if (i >= 3) throw e;
      await sleep(20_000);
    }
  }
}

// While a cycle runs, ~/.config/setoff/cycle.lock exists, so another tool using the operator (a live demo run) can wait.
const LOCK = `${homedir()}/.config/setoff/cycle.lock`;

async function cycle() {
  // A live demo (src/demo.ts) holds the same lock with the operator account: wait for it, up to 20 minutes.
  const owner = process.env.CYCLE_LOCK_OWNER ?? String(process.pid);
  for (let i = 0; i < 120 && existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() !== owner; i++) await sleep(10_000);
  writeFileSync(LOCK, owner);
  // The cycle's tools that take the lock themselves (watchtower rounds through src/attest.ts) accept it as theirs when
  // SETOFF_LOCK_OWNER names it, or when it holds an ancestor's pid: with CYCLE_LOCK_OWNER only the first applies.
  process.env.SETOFF_LOCK_OWNER = owner;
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
    for (const m of TRADING) {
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
  // Every trading member keeps at least 25 QOR on its qledger account, so its net payments apply (a transfer above the
  // balance is skipped by qledger); `pay` also tops up first if the balance is short of what it owes.
  for (const m of TRADING) {
    const bal = Number(ledger.get((await roleKeys(m)).qledger.accountId).balance) / 1e6;
    if (bal < 25) cli(["src/epoch.ts", "deposit", m, String(Math.ceil(30 - bal))]);
  }
  // 2. The epoch.
  const r0 = await replayAs("operator");
  const next = Number([...r0.epochs.keys()].reduce((a, b) => (a > b ? a : b), 0n)) + 1;
  const confidential = next % 2 === 1;
  record.epoch = next;
  record.confidential = confidential;
  record.members = TRADING.map((m) => PERSONAS[m]);
  const opened = cli(["src/epoch.ts", "open", String(Number(process.env.SETTLE_SECONDS ?? 900))], confidential ? { OBSERVERS: "" } : {});
  record.open = txs(opened);
  const obls = obligations(next);
  // A confidential epoch's obligations are logged as a count only: the log is public, the obligations are not.
  record.obligations = confidential ? { count: obls.length } : obls.map((o) => ({ from: PERSONAS[o.debtor], to: PERSONAS[o.creditor], qor: Number(o.amount), memo: o.memo }));
  // Each debtor signs its obligations and posts them sealed from its own account (src/epoch.ts obligeList): one
  // process and one inbox read for all; the operator relays none of them.
  const dir = mkdtempSync(join(tmpdir(), "setoff-obligations-"));
  try {
    writeFileSync(join(dir, "obligations.json"), JSON.stringify(obls.map((o) => ({ debtor: o.debtor, creditor: o.creditor, qor: o.amount, memo: o.memo }))), { mode: 0o600 });
    record.sealed = txs(cli(["src/epoch.ts", "oblige-batch", join(dir, "obligations.json")]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const closed = cli(["src/epoch.ts", "close"]);
  record.statement = txs(closed);
  for (const m of TRADING) cli(["src/epoch.ts", "cosign", m, String(next)]);
  // 3. Prove the epoch's netting with the STARK and verify it on chain (staged upload, proveStaged): courts v6 and v7
  //    refuse lock and claim on a statement that is not netting-proven; v2 also needs every member's cosign2 from
  //    step 2. A failed proof is logged and the cycle goes on (its locks then revert with NettingNotProven).
  const r1 = await replayAs("watchtower");
  const v = r1.epochs.get(BigInt(next));
  const plan = v?.agreed?.statement.payments ?? [];
  if (v?.agreed) record.nettingProof = await proveOnChain(next);
  // 4. Lock every payment's debtor margin in the court, then pay. A lock counts against the debtor's margin until its
  //    claim window closes and someone calls `release`: release the expired ones, then top each debtor's margin up so
  //    that it covers what is already locked plus this epoch's payments (a claim is paid from the margin, at most).
  const roleOf = new Map<string, Role>();
  for (const m of TRADING) roleOf.set((await roleKeys(m)).address, m);
  const due = new Map<Role, bigint>();
  for (const p of plan) if (roleOf.has(p.debtor)) due.set(roleOf.get(p.debtor)!, (due.get(roleOf.get(p.debtor)!) ?? 0n) + p.amount);
  if (plan.length && (record.nettingProof as { ok?: boolean } | undefined)?.ok) {
    record.released = txs(cli(["src/court.ts", "release-expired"]));
    record.margins = [] as { member: string; txs: string[] }[];
    for (const [m, u] of due) {
      const t = txs(cli(["src/court.ts", "cover", m, (Number(u) / 1e6).toFixed(6)]));
      if (t.length) (record.margins as { member: string; txs: string[] }[]).push({ member: PERSONAS[m], txs: t });
    }
  }
  record.locks = [];
  for (let i = 0; i < plan.length; i++) (record.locks as string[]).push(...txs(cli(["src/court.ts", "lock", String(next), String(i)])));
  record.transfers = [];
  for (const m of TRADING) if (due.has(m)) (record.transfers as string[]).push(...txs(cli(["src/epoch.ts", "pay", m, String(next)])));
  record.batch = txs(cli(["src/epoch.ts", "batch"]));
  // 5. A withdrawal to L1 (rotating member), paying finalized withdrawals, watchtowers, anchors.
  // Two members withdraw each cycle, so every batch's withdrawals root is a Merkle tree with several leaves.
  const ms = TRADING;
  const ws = [ms[next % ms.length], ms[(next + 1) % ms.length]];
  record.withdrawals = ws.map((w, k) => ({ member: PERSONAS[w], txs: txs(cli(["src/settle.ts", "withdraw", w, (1 + k + (next % 3) * 0.25).toFixed(2)])) }));
  record.batchAfterWithdrawals = txs(cli(["src/epoch.ts", "batch"]));
  record.withdrawalsPaid = txs(cli(["src/settle.ts", "execute"]));
  cli(["src/watchtower.ts"]);
  cli(["src/watchtower.ts"], { WATCHTOWER_ROLE: "watchtower-2" });
  cli(["src/watchtower.ts"], { WATCHTOWER_ROLE: "watchtower-3" });
  cli(["src/watchtower.ts"], { WATCHTOWER_ROLE: "watchtower-4" });
  record.anchors = txs(cli(["src/anchors.ts"]));
  // The public notary kept current: this cycle's setoff-1 anchors recorded in the AnchorRegistry (pqcVerify on chain)
  // and every finalized one attested final by both watchtowers, so receipts can be checked against it.
  record.registry = txs(cli(["src/registry.ts", "setoff"]));
  if (v?.agreed) {
    const gross = v.obligations.filter((o) => o.status === "valid").reduce((s, o) => s + Number(o.obligation.amount), 0) / 1e6;
    const planned = plan.reduce((s, p) => s + Number(p.amount), 0) / 1e6;
    // A posted transfer is not a settled payment: qledger skips one it cannot apply (balance, nonce, signature) with
    // no trace on chain. Re-execute the inbox and count as settled only the payments qledger APPLIED (src/payments.ts);
    // the others are recorded with the reason.
    const applied = await paymentsOf(next);
    const ok = applied.filter((p) => p.applied);
    const settled = Math.round(ok.reduce((s, p) => s + Number(p.amount), 0) / 1e4) / 100;
    record.payments = applied.map((p) => (p.applied ? { index: p.index, qor: Number(p.amount) / 1e6, applied: true, inbox: Number(p.seq), batch: p.batch } : { index: p.index, qor: Number(p.amount) / 1e6, applied: false, reason: p.reason }));
    const failed = applied.length - ok.length;
    if (failed) log(`  ! epoch ${next}: ${failed} of ${plan.length} payments NOT applied by qledger: ${applied.filter((p) => !p.applied).map((p) => `#${p.index} (${p.reason})`).join(", ")}`);
    // The net plan is public on the ledger; the gross is not, for a confidential epoch.
    const common = { payments: plan.length, plannedQor: Math.round(planned * 100) / 100, appliedPayments: ok.length, settledQor: settled };
    record.netting = confidential ? { obligations: obls.length, ...common } : { obligations: obls.length, grossQor: gross, ...common };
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
    // Wall-clock wait: Node's timers stop while the Mac sleeps, so a single 12-hour sleep() could stretch over days.
    const due = Date.now() + CYCLE_MS;
    while (Date.now() < due) await sleep(Math.min(60_000, due - Date.now()));
  }
}

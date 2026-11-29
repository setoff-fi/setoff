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
// other one is confidential) → 5–8 sealed obligations, 17–24 in every fourth (busy) cycle (at most 64: the netting
// proof's capacity since court v8; 16 before) → statement and the operator's announced commitment C → three
// co-signatures (court v8: each member's cosign3 over the C IT recomputed and the opening's member order; a member
// refuses if the operator's C differs) → the netting STARK proved and verified on chain (court v8's epochs:
// NettingVerifierV3, 8 members / 64 obligations, 80 queries, every member's cosign3 checked with pqcVerify; court v7's:
// NettingVerifierV2; earlier: v1) → margin locks in the court (v8 checks the debtor's cosign3) →
// net transfers → batch → one member withdraws to L1 → pay finalized withdrawals → both watchtowers' rounds →
// record new anchors in the AnchorVerifier and the AnchorRegistry (attested final once finalized) → re-execute the inbox
// and record which net payments qledger APPLIED (`settledQor` counts only those; a skipped transfer is recorded with its
// reason). Results are appended to evidence/operations.jsonl.
//
//   tsx src/daemon.ts                 every CYCLE_MINUTES (default 30, as on the testnet deployment)
//   tsx src/daemon.ts --once
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { ledgerAt } from "./inbox.ts";
import { rdk } from "./chain.ts";
import { replayAs, ROLLUP_ID } from "./epoch.ts";
import { roleKeys, type Role } from "./keys.ts";
import { log, sleep } from "./util.ts";

export const PERSONAS: Record<string, string> = { "member-a": "Halden Pay", "member-b": "Corvid Remit", "member-c": "Tessel Wallet" };
const OUT = new URL("../../evidence/operations.jsonl", import.meta.url).pathname;
const CYCLE_MS = Number(process.env.CYCLE_MINUTES ?? 30) * 60_000;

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

/**
 * A cycle's obligations: 5–8 of the flows; every fourth cycle is a busy one with 17–24 (each flow two or three times,
 * different amounts), past v2's 16-obligation capacity, which court v8's NettingVerifierV3 proves (64 at most).
 */
function obligations(epoch: number) {
  const r = rng();
  const busy = epoch % 4 === 0 && courtCapacity() > 16;
  const n = busy ? 17 + Math.floor(r() * 8) : 5 + Math.floor(r() * 4);
  const pool = busy ? [...FLOWS, ...FLOWS, ...FLOWS] : FLOWS;
  const picks = [...pool].sort(() => r() - 0.5).slice(0, n);
  return picks.map(([d, c, what, [lo, hi]]) => {
    const amount = Math.round((lo + r() * (hi - lo)) * 100) / 100;
    const count = 40 + Math.floor(r() * 900);
    return { debtor: d, creditor: c, amount: amount.toFixed(2), memo: `${what}, cycle ${epoch} (${count} payments)` };
  });
}

/** The live court's netting-proof capacity in obligations (src/epoch.ts PROOF_SLOTS: 64 with court v8, 16 before). */
function courtCapacity(): number {
  const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
  const live = String(dep.clearingCourt).toLowerCase();
  return [dep.clearingCourtV8, dep.clearingCourtV9, dep.clearingCourtV10].some((c) => String(c?.address ?? "").toLowerCase() === live) ? 64 : 16;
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
    const live = [dep.clearingCourtV10, dep.clearingCourtV9, dep.clearingCourtV8, dep.clearingCourtV7].find(isLive) ?? dep.clearingCourtV6;
    const first = !!live && epoch >= live.firstEpoch && !refusedAlready;
    const out = cli(["src/stark-onchain.ts", String(epoch), ...(first ? ["--refuse-first"] : [])], {}, 25 * 60_000);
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
      verifyTx: rec.verifyTx, verifyGas: Number(rec.verifyGas), stageTxs: (rec.stageTxs as { tx: string }[]).map((x) => x.tx), stageGas,
      totalGas: stageGas + Number(rec.verifyGas), relayerQor: costQor, ...(window ? { window } : {}),
      ...(rec.refusedBeforeProof ? { refusedBeforeProof: rec.refusedBeforeProof.tx } : {}),
    };
    log(`epoch ${epoch}: netting proven on chain in ${seconds} s (proving ${rec.provingSeconds} s), ${res.totalGas.toLocaleString("en-US")} gas, ${costQor ?? "n/a (relayer topped up during the cycle)"} QOR, proveStaged ${rec.verifyTx}`);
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
  for (let i = 0; i < 120 && existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() !== String(process.pid); i++) await sleep(10_000);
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
  // 3. Prove the epoch's netting with the STARK and verify it on chain (staged upload, proveStaged): courts v6 and v7
  //    refuse lock and claim on a statement that is not netting-proven; v2 also needs every member's cosign2 from
  //    step 2. A failed proof is logged and the cycle goes on (its locks then revert with NettingNotProven).
  const r1 = await replayAs("watchtower");
  const v = r1.epochs.get(BigInt(next));
  const plan = v?.agreed?.statement.payments ?? [];
  if (v?.agreed) record.nettingProof = await proveOnChain(next);
  // 4. Lock every payment's debtor margin in the court, then pay.
  record.locks = [];
  for (let i = 0; i < plan.length; i++) (record.locks as string[]).push(...txs(cli(["src/court.ts", "lock", String(next), String(i)])));
  const debtors = new Set(plan.map((p) => p.debtor));
  for (const m of ["member-a", "member-b", "member-c"] as Role[]) if (debtors.has((await roleKeys(m)).address)) cli(["src/epoch.ts", "pay", m, String(next)]);
  record.batch = txs(cli(["src/epoch.ts", "batch"]));
  // 5. A withdrawal to L1 (rotating member), paying finalized withdrawals, watchtowers, anchors.
  // Two members withdraw each cycle, so every batch's withdrawals root is a Merkle tree with several leaves.
  const ms = ["member-a", "member-b", "member-c"] as Role[];
  const ws = [ms[next % 3], ms[(next + 1) % 3]];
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
    await sleep(CYCLE_MS);
  }
}

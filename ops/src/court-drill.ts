// Court v10's claim and dispute paths, on chain (evidence/court-v10.md). Each step is one relayer transaction and
// appends its record to evidence/court-v10.json. Relayer steps run only while cycle.lock is held by the caller
// (SETOFF_LOCK_OWNER), so they never race a daemon cycle for the relayer's nonce.
//
//   tsx src/court-drill.ts probe-claim <epoch> <index>     claim before the netting proof: RevertProbe records the refusal
//   tsx src/court-drill.ts claim <epoch> <index>           open the claim (the creditor's; the relayer only carries it)
//   tsx src/court-drill.ts probe-execute <epoch> <index>   execute inside the dispute window: RevertProbe records the refusal
//   tsx src/court-drill.ts disprove <epoch> <index> <wt>,<wt>   cancel with those watchtowers' PAID attestations
//   tsx src/court-drill.ts execute <epoch> <index>         settle an undisputed claim from the debtor's margin
//   tsx src/court-drill.ts collect <role>                  pay a creditor what executed claims credited to it
//   tsx src/court-drill.ts state <epoch>                   claims, margins, locks and owed balances (read only)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, decodeErrorResult, decodeEventLog, defineChain, encodeFunctionData, formatEther, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, equalBytes, evmAddress } from "@setoff/core";
import { clearingCourtV10Abi as abi } from "./abi/ClearingCourtV10.ts";
import { revertProbeAbi } from "./abi/RevertProbe.ts";
import { relayerAccount, EVM_RPC } from "./evm.ts";
import { replayAs } from "./epoch.ts";
import { roleKeys, type Role } from "./keys.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const COURT = dep.clearingCourtV10.address as Hex;
const PROBE = dep.revertProbe.address as Hex;
const OUT = `${root}evidence/court-v10.json`;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain, transport: http(EVM_RPC) });
const hx = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;
const STATUS = ["None", "Open", "Cancelled", "Executed"];

function record(key: string, value: unknown) {
  const all = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { court: COURT, steps: {} };
  all.steps[key] = value;
  writeFileSync(OUT, JSON.stringify(all, (_, x) => (typeof x === "bigint" ? x.toString() : x), 1) + "\n");
}

function requireLock() {
  const lock = `${homedir()}/.config/setoff/cycle.lock`;
  const held = existsSync(lock) ? readFileSync(lock, "utf8").trim() : "";
  if (!process.env.SETOFF_LOCK_OWNER || held !== process.env.SETOFF_LOCK_OWNER) throw new Error("hold cycle.lock (SETOFF_LOCK_OWNER) before a relayer step");
}

async function send(to: Hex, contract: readonly unknown[], functionName: string, args: readonly unknown[], gas: bigint) {
  requireLock();
  const acc = await relayerAccount();
  const w = createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
  const hash = await w.writeContract({ address: to, abi: contract as never, functionName: functionName as never, args: args as never, gas, chain, account: w.account } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${functionName} reverted ${hash}`);
  const block = await pub.getBlock({ blockNumber: rc.blockNumber });
  const events = rc.logs.flatMap((l) => {
    for (const a of [abi, revertProbeAbi]) {
      try {
        const d = decodeEventLog({ abi: a as never, data: l.data, topics: l.topics }) as unknown as { eventName: string; args: Record<string, unknown> };
        return [{ name: d.eventName, args: d.args }];
      } catch { /* next */ }
    }
    return [];
  });
  log(`${functionName} → ${hash} gas ${rc.gasUsed} block ${rc.blockNumber}`, events.map((e) => e.name).join(", "));
  return { tx: hash, block: rc.blockNumber, time: Number(block.timestamp), gasUsed: rc.gasUsed, events };
}

/** Sends `data` to the court through RevertProbe; it must be refused, and the reason is decoded from the event. */
async function probe(data: Hex, minGas: bigint) {
  const t = await send(PROBE, revertProbeAbi, "probe", [COURT, data, minGas], minGas * 3n);
  const ev = t.events.find((e) => e.name === "CallRefused" || e.name === "CallAccepted");
  if (ev?.name !== "CallRefused") throw new Error(`probe: the call was NOT refused (${t.tx})`);
  const err = decodeErrorResult({ abi, data: ev.args.revertData as Hex }) as { errorName: string; args?: readonly unknown[] };
  log(`refused: ${err.errorName}(${(err.args ?? []).map(String).join(", ")})`);
  return { ...t, via: PROBE, error: err.errorName, errorArgs: (err.args ?? []).map(String), revertData: ev.args.revertData };
}

async function payment(epoch: bigint, index: number) {
  const r = await replayAs("watchtower");
  const v = r.epochs.get(epoch);
  const st = v?.agreed;
  if (!v || !st) throw new Error(`epoch ${epoch}: no agreed statement`);
  const p = st.statement.payments[index];
  if (!p) throw new Error(`no payment #${index}`);
  const cos = v.cosigns.get(p.debtor);
  if (!cos?.valid || cos.form !== "cosign3" || cos.court?.toLowerCase() !== COURT.toLowerCase()) throw new Error("the debtor has no cosign3 naming court v10");
  const claimId = (await pub.readContract({ address: COURT, abi, functionName: "claimIdOf", args: [hx(st.hash), index] })) as Hex;
  const claimArgs = [hx(st.bytes), hx(st.sig), hx(cos.sig), index] as const;
  return { v, st, p, claimId, claimArgs, settleBy: Number(st.statement.settleBy) };
}

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === "probe-claim") {
  const { claimArgs, st } = await payment(BigInt(a), Number(b));
  const data = encodeFunctionData({ abi, functionName: "claim", args: claimArgs });
  const res = await probe(data, 1_500_000n);
  if (res.error !== "NettingNotProven" || res.errorArgs[0].toLowerCase() !== hx(st.hash).toLowerCase()) throw new Error(`expected NettingNotProven(${hx(st.hash)})`);
  record(`probeClaim-${a}-${b}`, { what: "claim before the netting proof", epoch: Number(a), index: Number(b), statementHash: hx(st.hash), ...res });
} else if (cmd === "claim") {
  const { claimArgs, claimId, p, settleBy, st } = await payment(BigInt(a), Number(b));
  const t = await send(COURT, abi, "claim", claimArgs, 3_000_000n);
  const ev = t.events.find((e) => e.name === "ClaimOpened");
  if (!ev) throw new Error("no ClaimOpened");
  record(`claim-${a}-${b}`, { epoch: Number(a), index: Number(b), statementHash: hx(st.hash), claimId, debtor: p.debtor, creditor: p.creditor, amountUqor: p.amount, settleBy, ...t });
} else if (cmd === "probe-execute") {
  const { claimId } = await payment(BigInt(a), Number(b));
  const data = encodeFunctionData({ abi, functionName: "execute", args: [claimId] });
  const res = await probe(data, 500_000n);
  if (res.error !== "DisputeWindowOpen") throw new Error("expected DisputeWindowOpen");
  record(`probeExecute-${a}-${b}`, { what: "execute inside the dispute window", epoch: Number(a), index: Number(b), claimId, ...res });
} else if (cmd === "disprove") {
  const { v, st, claimId } = await payment(BigInt(a), Number(b));
  const roles = c.split(",") as Role[];
  const chosen: { role: Role; q: (typeof v.paid)[number] }[] = [];
  for (const role of roles) {
    const addr = (await roleKeys(role)).address;
    if (!(await pub.readContract({ address: COURT, abi, functionName: "isWatchtower", args: [evmAddress(addr) as Hex] }))) throw new Error(`${role} holds no seat in court v10`);
    const q = v.paid.find((x) => x.valid && x.by === addr && x.paid.index === Number(b) && equalBytes(x.paid.statementHash, st.hash));
    if (!q) throw new Error(`${role} has not attested payment #${b} of epoch ${a}`);
    chosen.push({ role, q });
  }
  if (!chosen.every((x) => equalBytes(x.q.message, chosen[0].q.message))) throw new Error("the attestations differ");
  const signers = chosen.map((x) => evmAddress(x.q.by) as Hex);
  const t = await send(COURT, abi, "disprove", [claimId, hx(chosen[0].q.message), signers, chosen.map((x) => hx(x.q.sig))], 3_000_000n);
  record(`disprove-${a}-${b}`, {
    epoch: Number(a), index: Number(b), claimId, batchIndex: chosen[0].q.paid.batchIndex, paidMessage: hx(chosen[0].q.message),
    attestations: chosen.map((x) => ({ watchtower: x.role, address: x.q.by, inboxSeq: x.q.seq })), ...t,
  });
} else if (cmd === "execute") {
  const { claimId } = await payment(BigInt(a), Number(b));
  const t = await send(COURT, abi, "execute", [claimId], 1_000_000n);
  record(`execute-${a}-${b}`, { epoch: Number(a), index: Number(b), claimId, ...t });
} else if (cmd === "collect") {
  const addr = evmAddress((await roleKeys(a as Role)).address) as Hex;
  const before = await pub.getBalance({ address: addr });
  const t = await send(COURT, abi, "withdrawOwed", [addr], 500_000n);
  const after = await pub.getBalance({ address: addr });
  record(`collect-${a}`, { creditor: a, address: addr, balanceBeforeWei: before, balanceAfterWei: after, ...t });
} else if (cmd === "balances") {
  // L1 and qledger balances of the drill's members and watchtowers, and the relayer's EVM window (read only).
  const { balanceQor, rdk, REST } = await import("./chain.ts");
  const { ledgerAt } = await import("./inbox.ts");
  const { fetchEvmWindow } = await import("@qorechain/sdk");
  const inbox = await rdk.rest.getInbox("setoff-1");
  const ledger = await ledgerAt("setoff-1", inbox.headSequence);
  for (const role of ["member-d", "member-e", "member-f", "watchtower-3", "watchtower-4"] as Role[]) {
    const k = await roleKeys(role);
    console.log(role, k.address, `L1 ${await balanceQor(k.address)} QOR, qledger ${Number(ledger.get(k.qledger.accountId).balance) / 1e6} QOR`);
  }
  const w = await fetchEvmWindow({ rest: REST, address: (await relayerAccount()).cosmos });
  console.log(JSON.stringify(w, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
} else if (cmd === "state") {
  const r = await replayAs("watchtower");
  const v = r.epochs.get(BigInt(a));
  const st = v?.agreed;
  if (!v || !st) throw new Error("no agreed statement");
  const read = (fn: string, args: readonly unknown[] = []) => pub.readContract({ address: COURT, abi, functionName: fn as never, args: args as never });
  const now = Math.floor(Date.now() / 1000);
  console.log(`epoch ${a}: settleBy ${new Date(Number(st.statement.settleBy) * 1000).toISOString()} (${Number(st.statement.settleBy) - now} s), statement ${hx(st.hash)}`);
  const proven = (await pub.readContract({ address: dep.nettingVerifierV5.address, abi: (await import("./abi/NettingVerifierV5.ts")).nettingVerifierV5Abi, functionName: "proven", args: [hx(st.hash)] })) as readonly unknown[];
  console.log(`  netting proven: ${proven[0]}`);
  for (const [i, p] of st.statement.payments.entries()) {
    const id = (await read("claimIdOf", [hx(st.hash), i])) as Hex;
    const cl = (await read("getClaim", [id])) as { status: number; unlockAt: bigint; paidWei: bigint };
    const lk = (await read("lockOf", [id])) as readonly unknown[];
    const paid = v.paid.filter((q) => q.valid && q.paid.index === i && equalBytes(q.paid.statementHash, st.hash)).map((q) => q.by.slice(0, 12));
    console.log(`  #${i} ${p.debtor.slice(0, 12)} → ${p.creditor.slice(0, 12)} ${Number(p.amount) / 1e6} QOR: claim ${STATUS[cl.status]}${cl.status ? ` unlockAt ${cl.unlockAt} (${Number(cl.unlockAt) - now} s)` : ""}, lock until ${lk[2]} released ${lk[3]}, PAID by [${paid.join(", ")}]`);
  }
  for (const role of ["member-d", "member-e", "member-f"] as Role[]) {
    const ad = evmAddress((await roleKeys(role)).address) as Hex;
    console.log(`  ${role} ${ad}: margin ${formatEther((await read("marginOf", [ad])) as bigint)}, locked ${formatEther((await read("lockedAmountOf", [ad])) as bigint)}, open claims ${await read("openClaimsOf", [ad])}, owed ${formatEther((await read("owed", [ad])) as bigint)}, EVM balance ${formatEther(await pub.getBalance({ address: ad }))}`);
  }
} else {
  console.error("usage: court-drill.ts probe-claim|claim|probe-execute|disprove|execute|collect|state …");
  process.exit(2);
}

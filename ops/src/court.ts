// ClearingCourt client. The relayer submits; every member and operator action is authorized by an ML-DSA-87
// signature the contract checks with pqcVerify against the key pqcKeyStatus returns.
//
//   tsx src/court.ts status
//   tsx src/court.ts bond <qor>                         fund the operator's bond
//   tsx src/court.ts margin <member> <qor>              fund a member's margin
//   tsx src/court.ts slash <epoch>                      two different statements for one epoch: take the bond
//   tsx src/court.ts claim <epoch> <index>              open a claim for an unpaid payment of the agreed statement
//   tsx src/court.ts disprove <epoch> <index>           cancel a claim with the watchtower's PAID attestation
//   tsx src/court.ts lock <epoch> <index>               lock the debtor's margin until the payment's claim window closes
//   tsx src/court.ts execute <epoch> <index>            credit the creditor from the debtor's margin after the dispute window
//   tsx src/court.ts collect <member>                   pay a creditor what executed claims credited to it (v4 pull payment)
//   tsx src/court.ts release-expired                    release every lock whose claim window closed with no claim open
//   tsx src/court.ts cover <member> <qor>               top the member's margin up (relayer-funded, LIMITS §7) so that
//                                                       margin ≥ its locked amount + <qor> (the payments about to lock)
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, formatEther, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, evmAddress, equalBytes, sign, withdrawMessage } from "@setoff/core";
import { CHAIN_ID, connectRole } from "./chain.ts";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { relayerAccount, EVM_RPC } from "./evm.ts";
import { replayAs, ROLLUP_ID } from "./epoch.ts";
import { roleKeys, type Role } from "./keys.ts";
import { TRADING } from "./personas.ts";
import { log } from "./util.ts";

const deployment = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8")) as { clearingCourt: Hex; evmChainId: number };
/** COURT=0x… targets another court (e.g. the v2 one that still holds epoch 2's margin). */
export const COURT = (process.env.COURT as Hex | undefined) ?? deployment.clearingCourt;
const chain = defineChain({ id: deployment.evmChainId, name: "QoreChain Diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
export const pub = createPublicClient({ chain, transport: http(EVM_RPC) });

async function wallet() {
  const acc = await relayerAccount();
  return createWalletClient({ chain, transport: http(EVM_RPC), account: privateKeyToAccount(acc.privateKey as Hex) });
}

const hx = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;

async function send(fn: string, args: readonly unknown[], valueQor?: string) {
  const w = await wallet();
  const { request } = await pub.simulateContract({
    address: COURT, abi: clearingCourtAbi, functionName: fn as never, args: args as never, account: w.account,
    ...(valueQor ? { value: parseEther(valueQor) } : {}),
  });
  const hash = await w.writeContract(request);
  const rcpt = await pub.waitForTransactionReceipt({ hash });
  log(`${fn} → ${hash} status ${rcpt.status} gas ${rcpt.gasUsed}`);
  return { hash, rcpt };
}

async function agreed(epoch: bigint) {
  const r = await replayAs("watchtower");
  const v = r.epochs.get(epoch);
  if (!v?.expected) throw new Error(`epoch ${epoch} not readable`);
  const st = v.statements.find((s) => equalBytes(s.hash, v.expected!.hash));
  if (!st) throw new Error(`no statement of epoch ${epoch} matches its obligations`);
  return { v, st };
}

async function status() {
  const read = (fn: string, args: readonly unknown[] = []) => pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: fn as never, args: args as never });
  console.log(`court ${COURT}: bond ${formatEther((await read("bond")) as bigint)} QOR, total margin ${formatEther((await read("totalMargin")) as bigint)} QOR`);
  for (const m of TRADING) {
    const a = evmAddress((await roleKeys(m)).address);
    console.log(`  ${m} ${a}: margin ${formatEther((await read("marginOf", [a])) as bigint)} QOR, locked ${formatEther((await read("lockedAmountOf", [a])) as bigint)} QOR, open claims ${await read("openClaimsOf", [a])}`);
  }
}

/**
 * Releases every lock of the court whose claim window has closed with no claim open (or whose claim was cancelled or
 * executed): `lockedAmountOf` only goes down through `release`, so without it every payment ever locked would stay
 * counted against the debtor's margin. Locks are found from the court's MarginLocked events; a lock the court still
 * holds (an open claim) fails the simulation and is left alone.
 */
async function releaseExpired() {
  const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
  const key = Object.keys(dep).find((k) => /^clearingCourtV\d+$/.test(k) && String(dep[k].address).toLowerCase() === COURT.toLowerCase());
  const from = BigInt(key && dep[key].block ? dep[key].block : 0);
  const head = await pub.getBlockNumber();
  const ids = new Set<Hex>();
  for (let a = from; a <= head; a += 9_000n) {
    const b = a + 8_999n > head ? head : a + 8_999n;
    const logs = (await pub.getContractEvents({ address: COURT, abi: clearingCourtAbi, eventName: "MarginLocked" as never, fromBlock: a, toBlock: b })) as unknown as { args: { statementHash: Hex; index: number } }[];
    for (const l of logs) ids.add((await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "claimIdOf", args: [l.args.statementHash, l.args.index] })) as Hex);
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  let released = 0;
  for (const id of ids) {
    const [, , until, done] = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "lockOf", args: [id] })) as unknown as [string, bigint, bigint, boolean];
    if (done || until === 0n || until >= now) continue;
    try {
      await send("release", [id]);
      released++;
    } catch (e) {
      log(`  lock ${id.slice(0, 12)}… not released: ${(e as Error).message.split("\n")[0].slice(0, 120)}`);
    }
  }
  log(`release-expired: ${ids.size} locks in the court, ${released} released`);
}

/** Tops the member's margin up so that margin ≥ locked + `dueQor` (+ 6 QOR of headroom when it has to top up). */
async function cover(role: Role, dueQor: string) {
  const a = evmAddress((await roleKeys(role)).address);
  const margin = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "marginOf", args: [a] })) as bigint;
  const locked = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "lockedAmountOf", args: [a] })) as bigint;
  const need = locked + parseEther(dueQor) - margin;
  if (need <= 0n) return log(`cover ${role}: margin ${formatEther(margin)} QOR covers ${formatEther(locked)} locked + ${dueQor} due`);
  const top = (need / 10n ** 18n + 6n).toString();
  log(`cover ${role}: margin ${formatEther(margin)} QOR < ${formatEther(locked)} locked + ${dueQor} due, depositing ${top} QOR`);
  await send("depositMargin", [a], top);
}

const [cmd, x, y] = import.meta.url === `file://${process.argv[1]}` ? process.argv.slice(2) : [];
if (!cmd) {
  // imported as a module
}
if (cmd === "status") await status();
else if (cmd === "bond") await send("bondOperator", [], x);
else if (cmd === "margin") await send("depositMargin", [evmAddress((await roleKeys(x as Role)).address)], y);
else if (cmd === "slash") {
  const r = await replayAs("watchtower");
  const v = r.epochs.get(BigInt(x));
  if (!v?.equivocation) throw new Error(`no equivocation in epoch ${x}`);
  const [a, b] = v.equivocation;
  await send("slashEquivocation", [hx(a.bytes), hx(a.sig), hx(b.bytes), hx(b.sig)]);
} else if (cmd === "claim" || cmd === "lock" || cmd === "disprove" || cmd === "execute") {
  const { v, st } = await agreed(BigInt(x));
  const index = Number(y);
  const p = st.statement.payments[index];
  if (!p) throw new Error(`no payment #${index}`);
  const claimId = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "claimIdOf", args: [hx(st.hash), index] })) as Hex;
  if (cmd === "claim" || cmd === "lock") {
    // v4 accepts only a co-signature that names this court (§3.5); v7 only the cosign2 form (over C and the members),
    // v8 only cosign3 (eight member slots).
    const cos = v.cosigns.get(p.debtor);
    if (!cos?.valid || cos.statementHash !== bytesToHex(st.hash)) throw new Error("the debtor has not co-signed this statement");
    if ((cos.form !== "court" && cos.form !== "cosign2" && cos.form !== "cosign3" && cos.form !== "cosign6") || cos.court?.toLowerCase() !== COURT.toLowerCase()) throw new Error(`the debtor's co-signature does not name this court (${cos.court ?? "legacy form"})`);
    log(`${cmd}: epoch ${x} payment #${index}, ${p.debtor.slice(0, 12)} owes ${p.creditor.slice(0, 12)} ${Number(p.amount) / 1e6} QOR (claim ${claimId.slice(0, 12)}…)`);
    await send(cmd, [hx(st.bytes), hx(st.sig), hx(cos.sig), index]);
  } else if (cmd === "disprove") {
    // One attestation per distinct watchtower, all over the same `paid` bytes; the court needs `quorum` of them.
    const quorum = Number(await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "quorum" }));
    const atts = v.paid.filter((q) => q.valid && q.paid.index === index && equalBytes(q.paid.statementHash, st.hash));
    // Only the court's own watchtower set counts (fixed at deployment); other watchtowers' attestations are ignored.
    const inCourt = async (a: string) => (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "isWatchtower", args: [evmAddress(a) as Hex] })) as boolean;
    const counted: typeof atts = [];
    for (const q of atts) if (await inCourt(q.by)) counted.push(q);
    const byWatchtower = new Map(counted.map((q) => [q.by, q] as const));
    const chosen = [...byWatchtower.values()].filter((q) => equalBytes(q.message, counted[0]?.message ?? new Uint8Array())).slice(0, quorum);
    if (chosen.length < quorum) throw new Error(`${chosen.length} watchtower attestation(s) for payment #${index}, quorum is ${quorum}`);
    log(`disprove with ${chosen.length} attestations (${chosen.map((q) => q.by.slice(0, 12)).join(", ")}), quorum ${quorum}`);
    await send("disprove", [claimId, hx(chosen[0].message), chosen.map((q) => evmAddress(q.by)), chosen.map((q) => hx(q.sig))]);
  } else await send("execute", [claimId]);
} else if (cmd === "collect") {
  await send("withdrawOwed", [evmAddress((await roleKeys(x as Role)).address)]);
} else if (cmd === "withdraw-request") {
  // The member signs the request with its ML-DSA-87 key; the relayer only carries it.
  const m = await connectRole(x as Role);
  const member = evmAddress(m.address);
  const nonce = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "withdrawNonce", args: [member] })) as bigint;
  const amountWei = parseEther(y);
  const msg = withdrawMessage({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, court: COURT, member, amountWei, nonce });
  log(`${x} signs a withdrawal of ${y} QOR (nonce ${nonce}) with ML-DSA-87`);
  await send("requestWithdrawal", [member, amountWei, nonce, hx(sign(m.pqcKeypair.secretKey, msg))]);
} else if (cmd === "release-expired") {
  await releaseExpired();
} else if (cmd === "cover") {
  await cover(x as Role, y);
} else if (cmd === "withdraw") {
  await send("withdrawMargin", [evmAddress((await roleKeys(x as Role)).address)]);
} else if (cmd) console.error("usage: court.ts status|bond|margin|slash|claim|disprove|execute|release-expired|cover|withdraw-request|withdraw …");

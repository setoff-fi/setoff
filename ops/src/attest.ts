// Bonded watchers (contracts/src/WatchtowerBond.sol): any account with a registered ML-DSA-87 key bonds QOR and posts
// signed verdicts on rollup batches, "SETOFF/v1/attest" | chain | rollup | batch | stateRoot | verdict (1 honest,
// 2 wrong). Anyone slashes a bond with evidence the contract checks with pqcVerify: two different attestations for one
// batch (equivocation), or a verdict that contradicts the rollup creator's recorded ML-DSA-87 anchor. The relayer
// only pays gas: every attestation, unbonding and the key behind every bond is the watcher's own.
//
//   npm run attest -- message <batch> <stateRoot hex> <honest|wrong> [rollup]   the bytes a watcher signs
//   npm run attest -- status [role|qor1…|0x…] ...                                bonds and attestations on chain
//   npm run attest -- bond <role> <qor>          the role sends <qor> from its own balance to the relayer (MsgSend,
//                                                memo naming the bond), the relayer bonds that amount for the role
//   npm run attest -- cycle [role ...]           each role (default watchtower-3, watchtower-4) re-executes setoff-1,
//                                                signs its verdict on the newest batches it has not attested yet and
//                                                the relayer posts them; then relays the kind-13 attestation posts other
//                                                watchers (watchtower-ci) put in the inbox, and slashes any watcher whose
//                                                posts equivocate
//   npm run attest -- demo                       the on-chain slash of a THROWAWAY watcher (its own fresh seed,
//                                                ~/.config/setoff/watcher-test.mnemonic, never printed) that equivocates;
//                                                writes evidence/watchtower-bonds.json
//
// Native transactions and relayer EVM sends run between clearing cycles: the command waits for
// ~/.config/setoff/cycle.lock, writes its own string in it and removes it at the end (a run started by the daemon,
// SETOFF_LOCK_OWNER = the lock's content, goes ahead). ≤ 2 requests/s to the public endpoints.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveNativeAccount, derivePqcCanonical, toBase, type PqcKeypair } from "@qorechain/sdk";
import {
  KIND, VERDICT, attestMessage, bytesToHex, decodeAttestMessage, evmAddress, hexToBytes, isEquivocation, keyHash, parsePost, sign,
  splitSigned, verify, type Attestation, type Verdict,
} from "@setoff/core";
import { watchtowerBondAbi } from "./abi/WatchtowerBond.ts";
import { CHAIN_ID, balanceQor, connect, connectRole } from "./chain.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import { readInboxOrArchive } from "./inbox.ts";
import { ROLES, loadMnemonic, roleKeys, roleSeed, type Role } from "./keys.ts";
import { verdicts } from "./verdicts.ts";
import { log, sleep } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const depFile = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(depFile, "utf8"));
const ROLLUP: string = dep.rollupId;
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const transport = http(EVM_RPC, { retryCount: 6, retryDelay: 1_000 });
export const pub = createPublicClient({ chain, transport, pollingInterval: 2_000 });
const PAUSE = 600;
const WEI = 10n ** 18n;
const ATTEST_GAS = 1_500_000n;
const SLASH_GAS = 2_500_000n;
const BOND_GAS = 600_000n;
/** How many of the newest batches a watcher attests per round (older ones stay unattested: a verdict is about now). */
const PER_ROUND = Number(process.env.ATTEST_BATCHES ?? 2);

export const bondAddress = () => {
  const a = dep.watchtowerBond?.address as Hex | undefined;
  if (!a) throw new Error("WatchtowerBond is not deployed (npm run attest:deploy)");
  return a;
};
const asEvm = (a: string) => (a.startsWith("0x") ? a : evmAddress(a)).toLowerCase() as Hex;
const h0x = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;
const qor = (wei: bigint) => Number(wei) / 1e18;

export interface WatcherState { keyHash: Hex; bonded: bigint; unbonding: bigint; unbondReadyAt: bigint; unbondNonce: bigint; attestations: bigint; slashed: boolean }
export interface OnchainAttestation { stateRoot: Hex; verdict: number; at: bigint }

async function read<T>(functionName: string, args: unknown[]): Promise<T> {
  await sleep(PAUSE);
  return pub.readContract({ address: bondAddress(), abi: watchtowerBondAbi, functionName, args } as never) as Promise<T>;
}
export const watcherOf = (a: string) => read<WatcherState>("watcherOf", [asEvm(a)]);
export const attestationOf = (a: string, rollupId: string, batch: number | bigint) => read<OnchainAttestation>("attestationOf", [asEvm(a), rollupId, BigInt(batch)]);

/** The custom error a call reverts with, from an eth_call at the latest block (undefined = it would succeed). */
export async function revertOf(functionName: string, args: unknown[], from: Hex, value?: bigint): Promise<string | undefined> {
  await sleep(PAUSE);
  try {
    await pub.simulateContract({ address: bondAddress(), abi: watchtowerBondAbi, functionName, args, account: from, ...(value ? { value } : {}) } as never);
    return undefined;
  } catch (e) {
    const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
    if (r instanceof ContractFunctionRevertedError) return r.data?.errorName ?? r.signature ?? r.shortMessage;
    throw e;
  }
}

export interface Sent { tx: Hex; status: string; gasUsed: string; block: number }
let relayerCache: Promise<{ evm: Hex; cosmos: string; send: (fn: string, args: unknown[], gas: bigint, value?: bigint) => Promise<Sent> }> | undefined;
/** The relayer (gas only). Sends with an explicit gas limit, so a refused call is mined and its revert is on chain. */
export function relayer() {
  relayerCache ??= (async () => {
    const acc = await relayerAccount();
    const wallet = createWalletClient({ chain, transport, account: privateKeyToAccount(acc.privateKey as Hex) });
    const send = async (functionName: string, args: unknown[], gas: bigint, value?: bigint): Promise<Sent> => {
      await sleep(PAUSE);
      const hash = await wallet.writeContract({ address: bondAddress(), abi: watchtowerBondAbi, functionName, args, gas, chain, ...(value ? { value } : {}) } as never);
      const rc = await pub.waitForTransactionReceipt({ hash });
      return { tx: hash, status: rc.status, gasUsed: String(rc.gasUsed), block: Number(rc.blockNumber) };
    };
    return { evm: acc.evm.toLowerCase() as Hex, cosmos: acc.cosmos, send };
  })();
  return relayerCache;
}

// ---------------------------------------------------------------- the lock

const LOCK = `${homedir()}/.config/setoff/cycle.lock`;
/** Whether cycle.lock is held for this process: SETOFF_LOCK_OWNER names it, or it holds the pid of an ancestor (the daemon). */
export function lockIsOurs(): boolean {
  if (!existsSync(LOCK)) return false;
  const held = readFileSync(LOCK, "utf8").trim();
  if (process.env.SETOFF_LOCK_OWNER && held === process.env.SETOFF_LOCK_OWNER) return true;
  let pid = process.ppid;
  for (let i = 0; i < 12 && pid > 1; i++) {
    if (String(pid) === held) return true;
    pid = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).trim() || 0);
  }
  return false;
}

/** Runs `fn` holding cycle.lock: waits for it to be free (LOCK_WAIT_MINUTES, default 40), writes its own string, removes it after. */
export async function withLock<T>(what: string, fn: () => Promise<T>): Promise<T> {
  if (lockIsOurs()) return fn();
  const mine = `attest-${what}-${process.pid}`;
  for (let i = 0; existsSync(LOCK); i++) {
    if (i === 0) log(`waiting for cycle.lock (${readFileSync(LOCK, "utf8").trim()})`);
    if (i > 6 * Number(process.env.LOCK_WAIT_MINUTES ?? 40)) throw new Error("cycle.lock held for longer than LOCK_WAIT_MINUTES (default 40)");
    await sleep(10_000);
  }
  writeFileSync(LOCK, mine);
  try {
    return await fn();
  } finally {
    if (existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() === mine) rmSync(LOCK, { force: true });
  }
}

// ---------------------------------------------------------------- a watcher's keys

export interface WatcherKeys { name: string; address: string; evm: Hex; pqc: PqcKeypair; mnemonic: string; index: number }
export async function watcherKeys(role: Role): Promise<WatcherKeys> {
  const { mnemonic, index } = roleSeed(role);
  const address = (await roleKeys(role)).address;
  return { name: role, address, evm: asEvm(address), pqc: derivePqcCanonical(address, mnemonic), mnemonic, index };
}

export function signedAttestation(a: Attestation, pqc: PqcKeypair) {
  const message = attestMessage(a);
  return { message, sig: sign(pqc.secretKey, message) };
}

/** Bond `amountQor` for `w`: its own MsgSend to the relayer (memo naming the bond contract), then the relayer's bond. */
async function fundAndBond(w: { address: string; evm: Hex; send: (to: string, uqor: string, memo: string) => Promise<string> }, amountQor: number) {
  const rel = await relayer();
  const value = BigInt(Math.round(amountQor * 1e6)) * 10n ** 12n;
  const pre = await revertOf("bond", [w.evm], rel.evm, value);
  if (pre) throw new Error(`WatchtowerBond would refuse the bond: ${pre}`);
  const fundTx = await w.send(rel.cosmos, toBase(String(amountQor)), `SETOFF/v1/bond ${bondAddress()} ${w.evm}`);
  log(`${w.address} sent ${amountQor} QOR to the relayer ${rel.cosmos} for its bond: ${fundTx}`);
  await sleep(6_000);
  const bonded = await rel.send("bond", [w.evm], BOND_GAS, value);
  if (bonded.status !== "success") throw new Error(`bond reverted ${bonded.tx}`);
  log(`bonded ${amountQor} QOR for ${w.address} (${w.evm}): ${bonded.tx}`);
  return { fundTx, bondTx: bonded.tx, block: bonded.block, gasUsed: bonded.gasUsed };
}

async function bondRole(role: Role, amountQor: number) {
  if (!(amountQor > 0 && amountQor <= 50)) throw new Error("bond 1-50 QOR");
  const k = await watcherKeys(role);
  const acct = await connectRole(role);
  const res = await fundAndBond({ address: k.address, evm: k.evm, send: async (to, uqor, memo) => {
    const r = await acct.tx.bankSend(to, [{ denom: "uqor", amount: uqor }], { memo });
    if (r.code !== 0) throw new Error(`MsgSend failed code ${r.code}`);
    return r.transactionHash;
  } }, amountQor);
  const w = await watcherOf(k.address);
  // Re-read: another tool may have written the file meanwhile.
  const fresh = JSON.parse(readFileSync(depFile, "utf8"));
  fresh.watchtowerBond.bonds = { ...(fresh.watchtowerBond.bonds ?? {}), [role]: { address: k.address, evm: k.evm, qor: amountQor, ...res, keyHash: w.keyHash } };
  writeFileSync(depFile, JSON.stringify(fresh, null, 2) + "\n");
  return res;
}

// ---------------------------------------------------------------- rounds

export interface Posted extends Sent { batch: number; verdict: string; stateRoot: Hex }

/** Signs `role`'s verdicts on the newest batches it has not attested and has the relayer post them. */
export async function attestRound(role: Role, all?: Awaited<ReturnType<typeof verdicts>>) {
  const k = await watcherKeys(role);
  const w = await watcherOf(k.address);
  if (w.slashed || w.bonded === 0n) return { role, skipped: w.slashed ? "slashed" : "not bonded", posted: [] as Posted[] };
  all ??= await verdicts(ROLLUP);
  const rel = await relayer();
  const posted: Posted[] = [];
  for (const v of [...all].sort((a, b) => b.batchIndex - a.batchIndex).slice(0, PER_ROUND)) {
    if ((await attestationOf(k.address, ROLLUP, v.batchIndex)).at !== 0n) continue;
    const a: Attestation = { chainId: CHAIN_ID, rollupId: ROLLUP, batchIndex: BigInt(v.batchIndex), stateRoot: v.stateRoot, verdict: v.verdict };
    const { sig } = signedAttestation(a, k.pqc);
    const args = [ROLLUP, BigInt(v.batchIndex), h0x(v.stateRoot), v.verdict, k.evm, h0x(sig)];
    const why = await revertOf("attest", args, rel.evm);
    if (why) {
      log(`${role}: attestation of batch ${v.batchIndex} would be refused (${why}); not sent`);
      continue;
    }
    const s = await rel.send("attest", args, ATTEST_GAS);
    const verdict = v.verdict === VERDICT.honest ? "honest" : "wrong";
    log(`${role} attested batch ${v.batchIndex} ${verdict} (root ${bytesToHex(v.stateRoot).slice(0, 12)}…): ${s.tx} ${s.status} gas ${s.gasUsed}`);
    if (s.status === "success") posted.push({ batch: v.batchIndex, verdict, stateRoot: h0x(v.stateRoot), ...s });
  }
  return { role, posted };
}

interface InboxAttestation { seq: bigint; poster: string; watcher: Hex; a: Attestation; message: Uint8Array; sig: Uint8Array }

/** Every well-formed kind-13 post of the inbox whose signature verifies under its poster's pinned bond key. */
async function inboxAttestations(): Promise<InboxAttestation[]> {
  const { entries } = await readInboxOrArchive(ROLLUP);
  const out: InboxAttestation[] = [];
  const keys = new Map<string, Uint8Array | undefined>();
  for (const e of entries) {
    const p = parsePost(e.payload);
    if (!p || p.kind !== KIND.attest) continue;
    try {
      const { message, sig } = splitSigned(p.body);
      const a = decodeAttestMessage(message);
      if (a.chainId !== CHAIN_ID) continue;
      const watcher = asEvm(e.poster);
      if (!keys.has(watcher)) {
        const st = await watcherOf(watcher);
        let key: Uint8Array | undefined;
        if (st.keyHash !== `0x${"0".repeat(64)}`) {
          await sleep(PAUSE);
          const [registered, , k] = (await pub.readContract({ address: "0x0000000000000000000000000000000000000a02", abi: [{ type: "function", name: "pqcKeyStatus", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bool" }, { type: "uint8" }, { type: "bytes" }, { type: "bool" }] }], functionName: "pqcKeyStatus", args: [watcher] })) as [boolean, number, Hex, boolean];
          if (registered && h0x(keyHash(hexToBytes(k.slice(2)))) === st.keyHash) key = hexToBytes(k.slice(2));
        }
        keys.set(watcher, key);
      }
      const key = keys.get(watcher);
      if (key && verify(key, message, sig)) out.push({ seq: e.seq, poster: e.poster, watcher, a, message, sig: sig.slice() });
    } catch {
      // malformed: ignored like any other garbage in the inbox
    }
  }
  return out;
}

/** Posts on chain the inbox attestations not recorded yet, and slashes a watcher whose posts equivocate. */
export async function relayInbox() {
  const rel = await relayer();
  const found = await inboxAttestations();
  const relayed: unknown[] = [];
  const slashed: unknown[] = [];
  const seen = new Map<string, InboxAttestation>();
  for (const x of found) {
    const id = `${x.watcher}/${x.a.rollupId}/${x.a.batchIndex}`;
    const first = seen.get(id);
    if (!first) {
      seen.set(id, x);
      if ((await attestationOf(x.watcher, x.a.rollupId, x.a.batchIndex)).at !== 0n) continue;
      const args = [x.a.rollupId, x.a.batchIndex, h0x(x.a.stateRoot), x.a.verdict, x.watcher, h0x(x.sig)];
      const why = await revertOf("attest", args, rel.evm);
      if (why) {
        log(`inbox attestation of ${x.poster} for batch ${x.a.batchIndex} would be refused (${why})`);
        continue;
      }
      const s = await rel.send("attest", args, ATTEST_GAS);
      log(`relayed ${x.poster}'s attestation of batch ${x.a.batchIndex} (inbox #${x.seq}): ${s.tx} ${s.status}`);
      relayed.push({ watcher: x.poster, batch: Number(x.a.batchIndex), inboxSeq: Number(x.seq), ...s });
    } else if (isEquivocation(first.a, x.a)) {
      const args = [x.watcher, x.a.rollupId, x.a.batchIndex, h0x(first.a.stateRoot), first.a.verdict, h0x(first.sig), h0x(x.a.stateRoot), x.a.verdict, h0x(x.sig), "0x"];
      const why = await revertOf("slashEquivocation", args, rel.evm);
      if (why) {
        log(`equivocation by ${x.poster} on batch ${x.a.batchIndex} not slashable now (${why})`);
        continue;
      }
      const s = await rel.send("slashEquivocation", args, SLASH_GAS);
      log(`SLASHED ${x.poster} for equivocating on batch ${x.a.batchIndex} (inbox #${first.seq} and #${x.seq}): ${s.tx} ${s.status}`);
      slashed.push({ watcher: x.poster, batch: Number(x.a.batchIndex), ...s });
    }
  }
  return { posts: found.length, relayed, slashed };
}

// ---------------------------------------------------------------- status

async function status(who: string[]) {
  const list = who.length ? who : ["watchtower-3", "watchtower-4", "watchtower-ci"];
  const totals = { totalBonded: qor(await read<bigint>("totalBonded", [])), totalSlashed: qor(await read<bigint>("totalSlashed", [])), slashCount: Number(await read<bigint>("slashCount", [])) };
  const rows = [];
  for (const x of list) {
    const address = (ROLES as readonly string[]).includes(x) ? (await roleKeys(x as Role)).address : x;
    const w = await watcherOf(address);
    rows.push({ who: x, address, evm: asEvm(address), bondedQor: qor(w.bonded), unbondingQor: qor(w.unbonding), unbondReadyAt: Number(w.unbondReadyAt), attestations: Number(w.attestations), slashed: w.slashed, keyHash: w.keyHash });
  }
  return { bond: bondAddress(), ...totals, watchers: rows };
}

// ---------------------------------------------------------------- the demo

async function demo() {
  const SEED = "watcher-test";
  const mnemonic = loadMnemonic(SEED); // created on first run, mode 600, never printed
  const native = await deriveNativeAccount(mnemonic, { accountIndex: 0 });
  const address = native.address;
  const evm = asEvm(address);
  const roles = await Promise.all(ROLES.map(async (r) => (await roleKeys(r)).address));
  if (roles.includes(address)) throw new Error("the throwaway watcher is a Setoff role");
  const pqc = derivePqcCanonical(address, mnemonic);
  const rel = await relayer();
  const out: Record<string, unknown> = { bond: bondAddress(), watcher: address, watcher20: evm, keyHash: h0x(keyHash(pqc.publicKey)), steps: [] as unknown[] };
  const step = (s: Record<string, unknown>) => {
    (out.steps as unknown[]).push(s);
    log(JSON.stringify(s));
  };
  if ((await balanceQor(address)) < 7) throw new Error(`fund ${address} first: npm run fund -- ${address}=9`);

  // 1. Register its ML-DSA-87 key (MsgRegisterPQCKey with proof of possession) on first use.
  const acct = await connect(SEED, 0, mnemonic);
  step({ step: "ML-DSA-87 key registered with proof of possession (pqcKeyStatus)", keyHash: out.keyHash });

  // 2. Bond 6 QOR from its own balance.
  let w = await watcherOf(evm);
  if (w.slashed) throw new Error("the throwaway watcher is already slashed (see evidence/watchtower-bonds.json)");
  if (w.bonded === 0n) {
    const b = await fundAndBond({ address, evm, send: async (to, uqor, memo) => {
      const r = await acct.tx.bankSend(to, [{ denom: "uqor", amount: uqor }], { memo });
      if (r.code !== 0) throw new Error(`MsgSend failed code ${r.code}`);
      return r.transactionHash;
    } }, 6);
    step({ step: "bond 6 QOR (own MsgSend to the relayer, then bond)", ...b });
  }

  // 3. An honest attestation of the newest batch, posted on chain.
  const all = await verdicts(ROLLUP);
  const v = [...all].sort((a, b) => b.batchIndex - a.batchIndex)[0];
  const A: Attestation = { chainId: CHAIN_ID, rollupId: ROLLUP, batchIndex: BigInt(v.batchIndex), stateRoot: v.stateRoot, verdict: v.verdict };
  const sa = signedAttestation(A, pqc);
  if ((await attestationOf(evm, ROLLUP, v.batchIndex)).at === 0n) {
    const s = await rel.send("attest", [ROLLUP, A.batchIndex, h0x(A.stateRoot), A.verdict, evm, h0x(sa.sig)], ATTEST_GAS);
    if (s.status !== "success") throw new Error(`attest reverted ${s.tx}`);
    step({ step: `attest batch ${v.batchIndex} ${v.verdict === VERDICT.honest ? "honest" : "wrong"} (root ${bytesToHex(v.stateRoot)})`, ...s });
  }

  // 4. It equivocates: a second signed attestation for the same batch, with another root.
  const otherRoot = v.stateRoot.slice();
  otherRoot[31] ^= 0xff;
  const B: Attestation = { ...A, stateRoot: otherRoot };
  const sb = signedAttestation(B, pqc);
  out.equivocation = { batch: v.batchIndex, rootA: h0x(A.stateRoot), verdictA: A.verdict, rootB: h0x(B.stateRoot), verdictB: B.verdict, messageA: h0x(sa.message), messageB: h0x(sb.message) };

  // 5. Refused: the same evidence with B signed by another key (the relayer's own ML-DSA-87 key, not the watcher's).
  const forged = sign((await relayerAccount()).pqc.secretKey, sb.message);
  const forgedArgs = [evm, ROLLUP, A.batchIndex, h0x(A.stateRoot), A.verdict, h0x(sa.sig), h0x(B.stateRoot), B.verdict, h0x(forged), "0x"];
  const r1 = await revertOf("slashEquivocation", forgedArgs, rel.evm);
  if (r1 !== "BadSignature") throw new Error(`forged evidence should be refused with BadSignature, got ${r1}`);
  step({ step: "REFUSED: equivocation evidence whose second signature is not the watcher's", expected: r1, ...(await rel.send("slashEquivocation", forgedArgs, SLASH_GAS)) });

  // 6. Accepted: both signatures the watcher's; 10% to the reporter (the relayer's address), 90% to 0x…dEaD.
  const args = [evm, ROLLUP, A.batchIndex, h0x(A.stateRoot), A.verdict, h0x(sa.sig), h0x(B.stateRoot), B.verdict, h0x(sb.sig), "0x"];
  const pre = await revertOf("slashEquivocation", args, rel.evm);
  if (pre) throw new Error(`the slash would revert: ${pre}`);
  await sleep(PAUSE);
  const burnBefore = await pub.getBalance({ address: "0x000000000000000000000000000000000000dEaD" });
  const s = await rel.send("slashEquivocation", args, SLASH_GAS);
  if (s.status !== "success") throw new Error(`slash reverted ${s.tx}`);
  await sleep(PAUSE);
  const burnAfter = await pub.getBalance({ address: "0x000000000000000000000000000000000000dEaD", blockNumber: BigInt(s.block) });
  const rc = await pub.getTransactionReceipt({ hash: s.tx });
  const ev = (await import("viem")).parseEventLogs({ abi: watchtowerBondAbi, logs: rc.logs, eventName: "Slashed" })[0];
  step({
    step: "SLASHED: two attestations of one batch signed by the watcher (pqcVerify), reported by the relayer",
    ...s, amountQor: qor(ev.args.amount), reporterRewardQor: qor(ev.args.reward), burnedQor: qor(burnAfter - burnBefore), reporter: ev.args.reporter,
  });

  // 7. After: slashed for good; the same evidence and a new bond are refused (eth_call).
  w = await watcherOf(evm);
  out.after = {
    slashed: w.slashed, bondedQor: qor(w.bonded), unbondingQor: qor(w.unbonding),
    replay: await revertOf("slashEquivocation", args, rel.evm),
    rebond: await revertOf("bond", [evm], rel.evm, 6n * WEI),
  };
  log(JSON.stringify(out.after));
  out.recordedAt = new Date().toISOString();
  writeFileSync(`${root}evidence/watchtower-bonds.json`, JSON.stringify(out, null, 2) + "\n");
  log("wrote evidence/watchtower-bonds.json");
}

// ---------------------------------------------------------------- CLI

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "message") {
    const [batch, rootHex, verdict, rollup] = args;
    if (!verdict || !["honest", "wrong"].includes(verdict)) throw new Error("usage: attest message <batch> <stateRoot hex> <honest|wrong> [rollup]");
    console.log(h0x(attestMessage({ chainId: CHAIN_ID, rollupId: rollup ?? ROLLUP, batchIndex: BigInt(batch), stateRoot: hexToBytes(rootHex.replace(/^0x/, "")), verdict: VERDICT[verdict as keyof typeof VERDICT] as Verdict })));
  } else if (cmd === "status") {
    console.log(JSON.stringify(await status(args), null, 2));
  } else if (cmd === "bond") {
    const [role, amount] = args;
    if (!(ROLES as readonly string[]).includes(role)) throw new Error("usage: attest bond <role> <qor>");
    await withLock("bond", () => bondRole(role as Role, Number(amount)));
  } else if (cmd === "cycle") {
    const roles = (args.length ? args : ["watchtower-3", "watchtower-4"]) as Role[];
    const res = await withLock("cycle", async () => {
      const all = await verdicts(ROLLUP);
      const rounds = [];
      for (const r of roles) rounds.push(await attestRound(r, all));
      return { rounds, inbox: await relayInbox() };
    });
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === "demo") {
    await withLock("demo", demo);
  } else {
    console.error("usage: attest message|status|bond|cycle|demo (see the header of src/attest.ts)");
    process.exit(2);
  }
}

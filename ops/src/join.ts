// Run your own Setoff watchtower: a key made on YOUR machine, a bond from YOUR balance, verdicts and challenges signed
// by YOUR keys. Nothing here reads a Setoff team seed, and nothing is sent to the team. See WATCHTOWER.md.
//
//   npm run join -- --name <label>             first run: makes a fresh 24-word BIP-39 seed in
//                                               ~/.config/setoff-watch/<label>.mnemonic (mode 600), prints it ONCE so
//                                               you can back it up, prints your addresses and how to get test QOR.
//                                               Once funded: registers your ML-DSA-87 key (proof of possession), opens
//                                               your EVM window scoped to WatchtowerBond, bonds from your own balance,
//                                               then watches: re-executes setoff-1 from the chain, attests each new
//                                               batch (ML-DSA-87, on chain), challenges a wrong batch with your key
//   npm run join -- --name <label> --status    your bond, attestations and challenges, read from the chain
//   npm run join -- --list                     every watcher bonded in WatchtowerBond, and whether the Setoff team
//                                               declares it as its own (deployments/qorechain-diana.json)
//   options: --bond <QOR> (default 10, minimum 5)   --once (one round, then exit)   --interval <minutes> (default 5)
//            --fleet (also re-execute every active optimistic qledger-v1 rollup on the chain and challenge a wrong batch)
//
// The account is eth-native (m/44'/60'/0'/0/0, one secp256k1 key for the qor1… and 0x… forms of one address) with the
// chain's address-bound ML-DSA-87 key. Why eth-native: on QoreChain an EVM transaction is admitted only from an account
// that holds a registered ML-DSA key AND has opened its own EVM authorisation window (MsgOpenEVMWindow, hybrid-signed
// with that ML-DSA key; at most 17,280 blocks, 1,000 transactions, a uqor budget that counts value plus maximum fees,
// up to 16 target contracts). A Cosmos-type account (coin type 118) has no key that can sign an EVM transaction for its
// own address, which is why the team's watchers go through the team relayer. Yours does not: it opens its own window,
// scoped to the WatchtowerBond contract only, and sends bond() and attest() itself. The team relayer's window is not
// involved at any point.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createWalletClient, defineChain, http, parseEventLogs, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  buildRegisterPqcKeyMsg, deriveUnifiedAccount, fetchEvmWindow, generateMnemonic, openEvmWindowMsg, signProofOfPossession,
  validateMnemonic, type UnifiedAccount,
} from "@qorechain/sdk";
import { challengeBatchMsg, createRdkRegistry } from "@qorechain/rdk";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { VERDICT, bytesToHex, hexToBytes, type Attestation } from "@setoff/core";
import { watchtowerBondAbi } from "./abi/WatchtowerBond.ts";
import { attestationOf, bondAddress, pub, revertOf, signedAttestation, watcherOf } from "./attest.ts";
import { CHAIN_ID, REST, balanceQor, getJson } from "./chain.ts";
import { EVM_RPC, sendNative } from "./evm.ts";
import { RollupCache, scanWindows, watchedRollups } from "./fleet.ts";
import { blockFeed } from "./race.ts";
import { verdicts } from "./verdicts.ts";
import { log, sleep } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const DEP_FILE = `${root}deployments/qorechain-diana.json`;
const dep = JSON.parse(readFileSync(DEP_FILE, "utf8"));
const ROLLUP: string = dep.rollupId;
const DIR = join(homedir(), ".config", "setoff-watch");
const FAUCET = "https://dashboard.qorechain.io/faucet";
const FAUCET_DOCS = "https://docs.qorechain.io/dashboard/faucet";
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const BOND_GAS = 600_000n;
const ATTEST_GAS = 1_500_000n;
const WINDOW_TXS = 200;
const PER_ROUND = Number(process.env.ATTEST_BATCHES ?? 2);
const qor = (wei: bigint) => Number(wei) / 1e18;
let lane: Promise<unknown> = Promise.resolve();
/** Runs `fn` after every transaction this process started before it: the account has one sequence for both lanes. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = lane.then(fn);
  lane = run.catch(() => undefined);
  return run;
}
const h0x = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const usage = () => {
  console.error("usage: npm run join -- --name <label> [--status] [--bond <QOR>] [--once] [--interval <min>] [--fleet]\n       npm run join -- --list");
  process.exit(2);
};

// ---------------------------------------------------------------- your key, on your machine

function seed(label: string): { mnemonic: string; created: boolean } {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(label)) throw new Error("--name: lowercase letters, digits and '-', up to 32 characters");
  const file = join(DIR, `${label}.mnemonic`);
  if (existsSync(file)) {
    if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
    const mnemonic = readFileSync(file, "utf8").trim();
    if (!validateMnemonic(mnemonic)) throw new Error(`${file} does not hold a valid BIP-39 mnemonic`);
    return { mnemonic, created: false };
  }
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const mnemonic = generateMnemonic(256);
  writeFileSync(file, mnemonic + "\n", { mode: 0o600, flag: "wx" });
  return { mnemonic, created: true };
}

function showSeedOnce(label: string, mnemonic: string) {
  const line = "=".repeat(78);
  console.log(`\n${line}\nYOUR WATCHTOWER SEED (24 words). Shown this once. Write it down and keep it offline.\n` +
    `It is saved only here, on this machine: ${join(DIR, `${label}.mnemonic`)} (mode 600).\n` +
    `Anyone with these words controls your bond. Never send them to anyone, the Setoff team included:\n` +
    `nobody needs them to verify your watchtower.\n${line}\n\n  ${mnemonic}\n\n${line}\n`);
}

const journalFile = (label: string) => join(DIR, `${label}.journal.jsonl`);
function journal(label: string, entry: Record<string, unknown>) {
  appendFileSync(journalFile(label), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
}

function readJournal(label: string): Record<string, unknown>[] {
  return existsSync(journalFile(label)) ? readFileSync(journalFile(label), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}
function signedBefore(label: string, rollup: string, batch: number) {
  const e = readJournal(label).find((j) => j.what === "signed" && j.rollup === rollup && j.batch === batch);
  return e ? { root: String(e.root), verdict: Number(e.verdict) } : undefined;
}

/** Whether an address is one the Setoff team declares in its deployments file (any role, relayer or test watcher). */
function declaredByTeam(evm: string, cosmos?: string): boolean {
  const text = readFileSync(DEP_FILE, "utf8").toLowerCase();
  return text.includes(evm.toLowerCase().slice(2)) || (!!cosmos && text.includes(cosmos.toLowerCase()));
}

// ---------------------------------------------------------------- chain steps (all signed by your keys)

async function ensurePqc(acc: UnifiedAccount) {
  const st = await getJson<{ found?: boolean; account?: { possession_proven?: boolean | string } }>(`/qorechain/pqc/v1/account/${acc.cosmos}`);
  if (st?.found) return { already: true, possessionProven: String(st.account?.possession_proven) === "true" };
  // MsgRegisterPQCKeyV2 with proof of possession: the ML-DSA-87 key signs the chain id and this account, so nobody
  // can register a key they do not hold. Classical signature: the account has no ML-DSA key on chain yet.
  const proof = signProofOfPossession({ chainId: CHAIN_ID, account: acc.cosmos, algorithmId: 1, keypair: acc.pqc });
  const msg = buildRegisterPqcKeyMsg(acc.cosmos, { pqcKeypair: acc.pqc, ecdsaPubkey: hexToBytes(acc.publicKey.slice(2)), proofOfPossession: proof });
  const tx = await serial(() => sendNative(acc, [msg], "classical"));
  log(`ML-DSA-87 key registered with proof of possession: ${tx}`);
  return { already: false, tx };
}

/** Your EVM window, scoped to WatchtowerBond, re-opened (hybrid-signed) when it lacks `needUqor` or `needTxs`. */
async function ensureWindow(acc: UnifiedAccount, needUqor: bigint, needTxs = 1) {
  const w = await fetchEvmWindow({ rest: REST, address: acc.cosmos });
  const scoped = w.allowedTargets.length === 1 && w.allowedTargets[0].toLowerCase() === bondAddress().toLowerCase();
  if (w.live && scoped && w.remainingValue >= needUqor && w.remainingTxs >= BigInt(needTxs) && w.remainingBlocks > 50n) return undefined;
  const gasPrice = await pub.getGasPrice();
  const fees = (BigInt(WINDOW_TXS) * ATTEST_GAS * gasPrice) / 10n ** 12n + 1n;
  // The budget: what this call needs, plus the maximum fee of every attestation the window admits, capped by the
  // balance (the chain does not let the window spend what the account does not have anyway).
  const bal = BigInt(Math.floor((await balanceQor(acc.cosmos)) * 1e6));
  const maxValue = needUqor + fees < bal ? needUqor + fees : bal;
  const msg = openEvmWindowMsg({ sender: acc.cosmos, blocks: 17_280, maxTxs: WINDOW_TXS, maxValue: String(maxValue), allowedTargets: [bondAddress()] });
  const tx = await serial(() => sendNative(acc, [msg], "hybrid"));
  log(`EVM window opened by your ML-DSA-87 key, scoped to WatchtowerBond ${bondAddress()} (${WINDOW_TXS} txs, ${Number(maxValue) / 1e6} QOR, 17,280 blocks): ${tx}`);
  await sleep(2_000);
  return tx;
}

function wallet(acc: UnifiedAccount) {
  const w = createWalletClient({ chain, transport: http(EVM_RPC, { retryCount: 4, retryDelay: 1_000 }), account: privateKeyToAccount(acc.privateKey as Hex) });
  return async (functionName: string, args: unknown[], gas: bigint, value?: bigint) => {
    return serial(async () => {
      const gasPrice = await pub.getGasPrice();
      const hash = await w.writeContract({ address: bondAddress(), abi: watchtowerBondAbi, functionName, args, gas, gasPrice, chain, ...(value ? { value } : {}) } as never);
      const rc = await pub.waitForTransactionReceipt({ hash });
      return { tx: hash, status: rc.status, block: Number(rc.blockNumber), gasUsed: String(rc.gasUsed) };
    });
  };
}

async function ensureBond(acc: UnifiedAccount, bondQor: number, label: string) {
  const evm = acc.evm.toLowerCase() as Hex;
  const w = await watcherOf(evm);
  if (w.slashed) throw new Error("this watcher was slashed in WatchtowerBond; a slashed watcher can never bond again (make a new --name)");
  if (w.bonded > 0n) return undefined;
  const value = BigInt(Math.round(bondQor * 1e6)) * 10n ** 12n;
  await ensureWindow(acc, value / 10n ** 12n + (BOND_GAS * (await pub.getGasPrice())) / 10n ** 12n + 1n, 2);
  const why = await revertOf("bond", [evm], evm, value);
  if (why) throw new Error(`WatchtowerBond would refuse the bond: ${why}`);
  const r = await wallet(acc)("bond", [evm], BOND_GAS, value);
  if (r.status !== "success") throw new Error(`bond reverted: ${r.tx}`);
  log(`bonded ${bondQor} QOR from your own balance (msg.sender = you, ${evm}): ${r.tx}`);
  journal(label, { what: "bond", qor: bondQor, ...r });
  return r;
}

// ---------------------------------------------------------------- one round of watching

async function attestNewest(acc: UnifiedAccount, label: string) {
  const evm = acc.evm.toLowerCase() as Hex;
  const all = await verdicts(ROLLUP);
  const posted: unknown[] = [];
  const send = wallet(acc);
  for (const v of [...all].sort((a, b) => b.batchIndex - a.batchIndex).slice(0, PER_ROUND)) {
    if ((await attestationOf(evm, ROLLUP, v.batchIndex)).at !== 0n) continue;
    // Never sign two different verdicts for one batch: a signature sent once is public (mempool) even if it was never
    // mined, and two of them are an equivocation anyone can slash. A batch replaced at the same index after a fraud
    // rollback keeps the verdict signed first.
    const before = signedBefore(label, ROLLUP, v.batchIndex);
    const root = bytesToHex(v.stateRoot);
    if (before && (before.root !== root || before.verdict !== v.verdict)) {
      log(`batch ${v.batchIndex}: already signed ${before.verdict === VERDICT.honest ? "honest" : "wrong"} for root ${before.root.slice(0, 12)}…; not signing another verdict for it`);
      continue;
    }
    const a: Attestation = { chainId: CHAIN_ID, rollupId: ROLLUP, batchIndex: BigInt(v.batchIndex), stateRoot: v.stateRoot, verdict: v.verdict };
    const { sig } = signedAttestation(a, acc.pqc);
    const args = [ROLLUP, BigInt(v.batchIndex), h0x(v.stateRoot), v.verdict, evm, h0x(sig)];
    const why = await revertOf("attest", args, evm);
    if (why) {
      log(`attestation of batch ${v.batchIndex} would be refused (${why}); not sent`);
      continue;
    }
    await ensureWindow(acc, (ATTEST_GAS * (await pub.getGasPrice())) / 10n ** 12n + 1n);
    if (!before) journal(label, { what: "signed", rollup: ROLLUP, batch: v.batchIndex, root, verdict: v.verdict });
    const r = await send("attest", args, ATTEST_GAS);
    const verdict = v.verdict === VERDICT.honest ? "honest" : "wrong";
    log(`attested ${ROLLUP} batch ${v.batchIndex} ${verdict} (root ${bytesToHex(v.stateRoot).slice(0, 12)}…, re-executed ${v.reexecuted.slice(0, 12)}…): ${r.tx} ${r.status}`);
    journal(label, { what: "attest", rollup: ROLLUP, batch: v.batchIndex, verdict, ...r });
    posted.push({ batch: v.batchIndex, verdict, ...r });
  }
  return { judged: all.length, posted };
}

/** A native MsgChallengeBatch signed by your account (hybrid: secp256k1 + your ML-DSA-87 key). */
function challenger(acc: UnifiedAccount, label: string) {
  const sent = new Set<string>();
  return async (rollupId: string, index: string, proof: Uint8Array) => {
    const id = `${rollupId}/${index}/${bytesToHex(proof.slice(0, 64))}/${proof.length}`;
    if (sent.has(id)) return; // the block feed and the round may both find the same wrong batch
    sent.add(id);
    const gas = 3_000_000 + 15 * proof.length; // the chain charges 10 gas per tx byte before executing anything
    try {
      const tx = await serial(() => sendNative(acc, [challengeBatchMsg({ challenger: acc.cosmos, rollupId, batchIndex: index, proof })], "hybrid", gas));
      const t = await getJson<{ tx_response?: { events?: { type: string; attributes: { key: string; value: string }[] }[] } }>(`/cosmos/tx/v1beta1/txs/${tx}`);
      const up = t?.tx_response?.events?.find((e) => e.type === "rdk_fraud_upheld");
      const by = up?.attributes.find((a) => a.key === "challenger")?.value;
      const result = up ? (by === acc.cosmos ? `UPHELD for you, reward ${up.attributes.find((a) => a.key === "challenger_reward")?.value}` : `upheld for ${by}`) : "included, no fraud_upheld event";
      log(`challenged ${rollupId} batch ${index}: ${tx}: ${result}`);
      journal(label, { what: "challenge", rollup: rollupId, batch: Number(index), tx, result });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 200);
      log(`challenge of ${rollupId} batch ${index} not accepted (another watcher may have won the race): ${msg}`);
      const onChain = /native tx ([0-9A-F]{64}) failed/.exec(msg)?.[1]; // included in a block and refused there
      journal(label, { what: "challenge", rollup: rollupId, batch: Number(index), ...(onChain ? { tx: onChain } : {}), result: `not accepted: ${msg}` });
    }
  };
}

/**
 * Every committed block, over the consensus websocket: a MsgSubmitBatch of a watched rollup is judged at once from
 * the chain's batch record and the cached inbox, and challenged with your key if wrong (one block or two after it,
 * not a mempool race: a faster watcher may get there first, and the chain then refuses the late challenge).
 */
function watchBlocks(ids: () => Set<string>, caches: Map<string, RollupCache>, challenge: ReturnType<typeof challenger>) {
  const registry = createRdkRegistry();
  const done = new Set<string>();
  let queue: Promise<void> = Promise.resolve();
  const judge = async (id: string, index: string) => {
    type Raw = { status: string; inbox_start: string; inbox_end: string; data_hash: string; prev_state_root: string; state_root: string; withdrawals_root: string };
    const b = (await getJson<{ batch: Raw }>(`/qorechain/rdk/v1/batch/${id}/${index}`))?.batch;
    if (!b || (b.status !== "submitted" && b.status !== "rejected")) return log(`${id} batch ${index}: ${b ? b.status : "no record"}, not judged`);
    if (!caches.has(id)) caches.set(id, new RollupCache(id));
    const c = caches.get(id)!;
    await c.extendTo(Number(b.inbox_end));
    const v = c.judge({ inboxStart: Number(b.inbox_start), inboxEnd: Number(b.inbox_end), dataHash: b.data_hash, prevStateRoot: b.prev_state_root, stateRoot: b.state_root, withdrawalsRoot: b.withdrawals_root });
    const verdict = v.fraud ? "WRONG" : "honest";
    const roots = `(published ${b.state_root.slice(0, 12)}…, re-executed ${bytesToHex(v.honest.stateRoot).slice(0, 12)}…)`;
    if (b.status === "rejected") {
      // Another watcher's challenge was upheld first. A late challenge is refused by the chain and costs a fee, so it
      // is sent only on request (JOIN_CHALLENGE_LATE=1, to see the challenge path end to end on chain).
      log(`${id} batch ${index}: ${verdict} ${roots}, already rejected on another watcher's challenge`);
      if (v.fraud && process.env.JOIN_CHALLENGE_LATE === "1") await challenge(id, index, v.proof);
      return;
    }
    log(`${id} batch ${index} committed: ${v.fraud ? "WRONG, challenging with your key" : "honest"} ${roots}`);
    if (v.fraud) await challenge(id, index, v.proof);
  };
  // The node drops a subscription whose client falls behind (a round's re-execution keeps this process busy for
  // seconds) without closing the socket: when no block arrives for 30 s, the feed is opened again. Blocks missed in
  // between are covered by the rounds' scan of every batch still in its challenge window.
  let last = Date.now();
  let feed = blockFeed(onBlock);
  setInterval(() => {
    if (Date.now() - last < 30_000) return;
    log("block feed silent for 30 s, reconnecting");
    feed.close();
    last = Date.now();
    feed = blockFeed(onBlock);
  }, 10_000);
  function onBlock(blk: Parameters<Parameters<typeof blockFeed>[0]>[0]) {
    last = Date.now();
    if (process.env.JOIN_DEBUG && blk.height % 20 === 0) log(`block ${blk.height}: ${blk.txs.length} txs`);
    for (const t of blk.txs) {
      if (t.code !== 0) continue;
      let body: TxBody;
      try {
        body = TxBody.decode(TxRaw.decode(t.bytes).bodyBytes);
      } catch {
        continue;
      }
      for (const any of body.messages) {
        if (any.typeUrl !== "/qorechain.rdk.v1.MsgSubmitBatch") continue;
        const m = registry.decode(any) as { rollupId: string; batchIndex: bigint };
        const key = `${m.rollupId}/${m.batchIndex}/${t.hash}`;
        if (!ids().has(m.rollupId) || done.has(key)) continue;
        done.add(key);
        log(`block ${blk.height}: ${m.rollupId} batch ${m.batchIndex} submitted, judging`);
        queue = queue.then(() => judge(m.rollupId, String(m.batchIndex))).catch((e) => log(`judging ${m.rollupId} batch ${m.batchIndex}: ${(e as Error).message.slice(0, 160)}`));
      }
    }
  }
}

// ---------------------------------------------------------------- status and list

async function status(acc: UnifiedAccount, label: string) {
  const evm = acc.evm.toLowerCase() as Hex;
  const w = await watcherOf(evm);
  const logs = await pub.getLogs({ address: bondAddress(), fromBlock: BigInt(dep.watchtowerBond.block ?? 0), toBlock: "latest" });
  const mine = parseEventLogs({ abi: watchtowerBondAbi, logs }).filter((l) => ((l.args as { watcher?: string }).watcher ?? "").toLowerCase() === evm);
  const bonds = mine.filter((l) => l.eventName === "Bonded").map((l) => {
    const a = l.args as unknown as { from: string; amount: bigint };
    return { tx: l.transactionHash, block: Number(l.blockNumber), qor: qor(a.amount), from: a.from, fromYourself: a.from.toLowerCase() === evm };
  });
  const attestations = mine.filter((l) => l.eventName === "Attested").map((l) => {
    const a = l.args as unknown as { rollupId: string; batchIndex: bigint; stateRoot: Hex; verdict: number };
    return { rollup: a.rollupId, batch: Number(a.batchIndex), verdict: a.verdict === 1 ? "honest" : "wrong", stateRoot: a.stateRoot, tx: l.transactionHash, sentByYou: false as boolean };
  });
  for (const a of attestations) a.sentByYou = (await pub.getTransaction({ hash: a.tx as Hex })).from.toLowerCase() === evm;
  const txs = await getJson<{ tx_responses?: { txhash: string; height: string; code: number; tx: { body: { messages: { "@type": string; rollup_id?: string; batch_index?: string }[] } }; events?: { type: string; attributes: { key: string; value: string }[] }[] }[] }>(
    `/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`message.sender='${acc.cosmos}'`)}&pagination.limit=100&order_by=2`);
  const challenges = (txs?.tx_responses ?? []).flatMap((t) => t.tx.body.messages.filter((m) => m["@type"].endsWith("MsgChallengeBatch")).map((m) => {
    const up = t.events?.find((e) => e.type === "rdk_fraud_upheld");
    return { rollup: m.rollup_id, batch: Number(m.batch_index), tx: t.txhash, height: Number(t.height), code: t.code, upheldForYou: up?.attributes.find((a) => a.key === "challenger")?.value === acc.cosmos };
  }));
  const local = readJournal(label);
  const window = await fetchEvmWindow({ rest: REST, address: acc.cosmos });
  return {
    label, address: acc.cosmos, evm, balanceQor: await balanceQor(acc.cosmos),
    declaredBySetoffTeam: declaredByTeam(evm, acc.cosmos),
    independenceCheck: `${evm} ${declaredByTeam(evm, acc.cosmos) ? "IS" : "is not"} in deployments/qorechain-diana.json`,
    pqc: await getJson(`/qorechain/pqc/v1/account/${acc.cosmos}`).then((j) => (j as { found?: boolean })?.found ?? false),
    evmWindow: { live: window.live, remainingTxs: Number(window.remainingTxs), remainingQor: Number(window.remainingValue) / 1e6, remainingBlocks: Number(window.remainingBlocks), allowedTargets: window.allowedTargets },
    bond: { contract: bondAddress(), bondedQor: qor(w.bonded), unbondingQor: qor(w.unbonding), slashed: w.slashed, keyHash: w.keyHash, attestationsOnChain: Number(w.attestations), bonds },
    attestations, challenges, challengesNotOnChain: local.filter((j) => j.what === "challenge" && !j.tx),
  };
}

async function list() {
  await sleep(600);
  const accounts = (await pub.readContract({ address: bondAddress(), abi: watchtowerBondAbi, functionName: "watcherAccounts", args: [] } as never)) as Hex[];
  const rows = [];
  for (const a of accounts) {
    const w = await watcherOf(a);
    rows.push({ watcher: a, bondedQor: qor(w.bonded), attestations: Number(w.attestations), slashed: w.slashed, declaredBySetoffTeam: declaredByTeam(a) });
  }
  return { bond: bondAddress(), watchers: rows, outside: rows.filter((r) => !r.declaredBySetoffTeam).length,
    note: "declaredBySetoffTeam = the address appears in deployments/qorechain-diana.json (team roles, relayer, team test watchers). A watcher not in it was bonded by a key the team does not declare." };
}

// ---------------------------------------------------------------- main

if (import.meta.url === `file://${process.argv[1]}`) {
  if (flag("list")) {
    console.log(JSON.stringify(await list(), null, 2));
    process.exit(0);
  }
  const label = opt("name");
  if (!label) usage();
  const { mnemonic, created } = seed(label!);
  const acc = await deriveUnifiedAccount(mnemonic, 0);
  if (created) showSeedOnce(label!, mnemonic);
  if (flag("status")) {
    console.log(JSON.stringify(await status(acc, label!), null, 2));
    process.exit(0);
  }
  const bondQor = Number(opt("bond") ?? 10);
  if (!(bondQor >= 5 && bondQor <= 1000)) throw new Error("--bond: 5 to 1000 QOR (WatchtowerBond's minimum is 5)");
  console.log(`watchtower "${label}"\n  address  ${acc.cosmos}\n  EVM form ${acc.evm} (same account)\n` +
    `  ${declaredByTeam(acc.evm, acc.cosmos) ? "WARNING: this address is in the team's deployments file" : "not in deployments/qorechain-diana.json: an address the Setoff team does not declare"}`);
  const w = await watcherOf(acc.evm.toLowerCase());
  const need = w.bonded > 0n ? 2 : bondQor + 3;
  const balance = await balanceQor(acc.cosmos);
  if (balance < need) {
    console.log(`\nBalance ${balance} QOR; you need about ${need} QOR (${w.bonded > 0n ? "fees" : `${bondQor} for the bond, ~3 for fees`}).\n` +
      `Get testnet QOR (free, no value) for ${acc.cosmos}:\n` +
      `  - the QoreChain testnet faucet: ${FAUCET} (sign in; guide ${FAUCET_DOCS})\n` +
      `  - or ask the Setoff team for 60 test QOR at ${acc.cosmos} (send the address only, never your seed)\n` +
      `Then run the same command again: npm run join -- --name ${label}\n`);
    process.exit(0);
  }
  const pqc = await ensurePqc(acc);
  if (!pqc.already) journal(label!, { what: "register-pqc", tx: pqc.tx });
  await ensureBond(acc, bondQor, label!);
  const caches = new Map<string, RollupCache>();
  const vms = new Map<string, string>();
  const interval = Number(opt("interval") ?? 5);
  let watched = new Set([ROLLUP]);
  const challenge = challenger(acc, label!);
  if (!flag("once")) watchBlocks(() => watched, caches, challenge);
  for (let round = 1; ; round++) {
    try {
      const a = await attestNewest(acc, label!);
      const ids = flag("fleet") ? (await watchedRollups()).filter((r) => r.execution_vm === "qledger-v1").map((r) => r.rollup_id) : [ROLLUP];
      watched = new Set(ids);
      for (const id of ids) {
        if (!caches.has(id)) caches.set(id, new RollupCache(id));
        vms.set(id, "qledger-v1");
      }
      await scanWindows(caches, vms, challenge);
      log(`round ${round}: ${a.judged} ${ROLLUP} batches re-executed, ${a.posted.length} attestation(s) posted, ${ids.length} rollup(s) scanned for wrong batches in their challenge window`);
    } catch (e) {
      log(`round ${round} failed: ${(e as Error).message.slice(0, 200)} (next round in ${interval} min)`);
    }
    if (flag("once")) process.exit(0);
    await sleep(interval * 60_000);
  }
}

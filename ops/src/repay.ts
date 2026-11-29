// Late payments: send now the net payments of past epochs that qledger-v1 never applied (src/applied.ts).
//
//   tsx src/repay.ts <epoch> [<epoch> …]      for each listed epoch, every payment of its settled statement that no
//                                             applied transfer pays: the debtor (with the account the epoch's opening
//                                             names, on its own seed or the shared one) tops its qledger account up if
//                                             needed, posts the transfer, and the operator batches the inbox; then the
//                                             outcome is re-read from the chain and appended to evidence/late-payments.jsonl
//
// It never touches an epoch that is not listed, and refuses one with a claim open in a court: a payment that a court
// is judging is settled by the court (disprove / execute), not by a late transfer.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { encodeQledgerTx, signQledgerTx } from "@qorechain/rdk";
import { CHAIN_ID, connect, rdk, type Account } from "./chain.ts";
import { ledgerAt } from "./inbox.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { ROLES, loadMnemonic, pqcGeneration, roleIndex, roleKeys, roleSeed, type Role, type RoleKeys } from "./keys.ts";
import { outcomes, qor, roleNames } from "./applied.ts";
import { submitNextBatch } from "./sequencer.ts";
import { log, sleep } from "./util.ts";

const OUT = new URL("../../evidence/late-payments.jsonl", import.meta.url).pathname;
const LOCK = `${homedir()}/.config/setoff/cycle.lock`;
const OWNER = `repay:${process.pid}`;

/** The signer for an address: a role on its own seed, or member-a/b/c on the shared seed (their accounts before epoch 44). */
async function signerFor(address: string): Promise<{ name: string; keys: RoleKeys; account: () => Promise<Account> } | undefined> {
  for (const role of ROLES) {
    const keys = await roleKeys(role);
    if (keys.address !== address) continue;
    const { mnemonic, index } = roleSeed(role);
    return { name: role, keys, account: () => connect("testnet", index, mnemonic, pqcGeneration(role)) };
  }
  for (const role of ["member-a", "member-b", "member-c"] as Role[]) {
    const keys = await roleKeys(role, loadMnemonic());
    if (keys.address === address) return { name: `${role} (shared seed)`, keys, account: () => connect("testnet", roleIndex(role), loadMnemonic()) };
  }
  return undefined;
}

async function takeLock() {
  for (let i = 0; existsSync(LOCK); i++) {
    if (i % 6 === 0) log(`waiting for ${LOCK} (held by ${readFileSync(LOCK, "utf8").trim()})`);
    await sleep(10_000);
  }
  writeFileSync(LOCK, OWNER);
}
function releaseLock() {
  if (existsSync(LOCK) && readFileSync(LOCK, "utf8").trim() === OWNER) rmSync(LOCK, { force: true });
}

async function openClaims(epochs: number[]): Promise<string[]> {
  const { createPublicClient, http, parseAbiItem } = await import("viem");
  const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
  const evm = createPublicClient({ transport: http("https://evm-testnet.qore.host") });
  const ev = parseAbiItem("event ClaimOpened(bytes32 indexed claimId, bytes32 indexed statementHash, uint8 index, uint64 epoch, address indexed debtor, address creditor, uint256 amountWei, uint64 unlockAt)");
  const head = await evm.getBlockNumber();
  const found: string[] = [];
  for (const k of Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k) && dep[k].block)) {
    for (let a = BigInt(dep[k].block); a <= head; a += 9_000n) {
      const b = a + 8_999n > head ? head : a + 8_999n;
      for (const l of await evm.getLogs({ address: dep[k].address, event: ev, fromBlock: a, toBlock: b })) {
        if (epochs.includes(Number(l.args.epoch))) found.push(`${k} epoch ${l.args.epoch} #${l.args.index} ${l.transactionHash}`);
      }
      await sleep(500);
    }
  }
  return found;
}

const epochs = process.argv.slice(2).map(Number).filter((n) => Number.isInteger(n) && n > 0);
if (!epochs.length) {
  console.error("usage: repay.ts <epoch> [<epoch> …]");
  process.exit(1);
}
const names = await roleNames();
// Under the lock (the daemon and drills share it), so no claim or payment lands between the check and the transfers.
await takeLock();
const sent: { epoch: number; index: number; debtor: string; creditor: string; qor: string; wasNot: string; deposit?: string; tx: string }[] = [];
try {
  const claims = await openClaims(epochs);
  if (claims.length) throw new Error(`claims are open for listed epochs, refusing: ${claims.join("; ")}`);
  const todo = (await outcomes()).filter((p) => epochs.includes(Number(p.epoch)) && !p.applied);
  if (!todo.length) log("every payment of the listed epochs is applied");
  const inbox = await rdk.rest.getInbox(ROLLUP_ID);
  const ledger = await ledgerAt(ROLLUP_ID, inbox.headSequence);
  // The creditor's account is the one the epoch's opening names (replayed again here for the account ids).
  const { replayAs } = await import("./epoch.ts");
  const r = await replayAs("watchtower");
  const byDebtor = new Map<string, typeof todo>();
  for (const p of todo) byDebtor.set(p.debtor, [...(byDebtor.get(p.debtor) ?? []), p]);
  for (const [debtor, list] of byDebtor) {
    const s = await signerFor(debtor);
    if (!s) {
      log(`  ! no key for debtor ${debtor}: skipping ${list.length} payment(s)`);
      continue;
    }
    const acc = await s.account();
    if (acc.address !== debtor) throw new Error(`${s.name}: signer ${acc.address} is not ${debtor}`);
    const id = s.keys.qledger.accountId;
    const due = list.reduce((t, p) => t + p.amount, 0n);
    const { balance } = ledger.get(id);
    let nonce = ledger.get(id).nonce;
    let deposit: string | undefined;
    if (balance < due) {
      const topUp = due - balance + 1_000_000n;
      const res = await acc.rollup.depositToRollup({ rollupId: ROLLUP_ID, account: id, amount: topUp });
      if (res.code !== 0) throw new Error(`${s.name}: deposit failed: ${res.rawLog}`);
      deposit = res.transactionHash;
      log(`${s.name}: qledger balance ${qor(balance)} < ${qor(due)} QOR due, deposited ${qor(topUp)} QOR ${deposit}`);
    }
    for (const p of list) {
      const v = r.epochs.get(p.epoch)!;
      const to = v.opening!.members.find((m) => m.member === p.creditor)!.accountId;
      const tx = signQledgerTx({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, secretKey: s.keys.qledger.secretKey, publicKey: s.keys.qledger.publicKey, nonce, amount: p.amount, to });
      nonce += 1n;
      const res = await acc.rollup.postRollupData({ rollupId: ROLLUP_ID, data: encodeQledgerTx(tx) });
      if (res.code !== 0) throw new Error(`${s.name}: transfer for epoch ${p.epoch} #${p.index} failed: ${res.rawLog}`);
      log(`${s.name} paid epoch ${p.epoch} #${p.index} late: ${qor(p.amount)} QOR to ${names.get(p.creditor) ?? p.creditor} ${res.transactionHash}`);
      sent.push({ epoch: Number(p.epoch), index: p.index, debtor: s.name, creditor: names.get(p.creditor) ?? p.creditor, qor: qor(p.amount), wasNot: p.reason!, ...(deposit ? { deposit } : {}), tx: res.transactionHash });
      deposit = undefined;
    }
  }
  // Batch everything posted (a batch holds at most 64 inbox entries), once the node has indexed the posts.
  await sleep(15_000);
  const op = await (async () => {
    const { connectRole } = await import("./chain.ts");
    return connectRole("operator");
  })();
  const batches: { batch: number; tx: string }[] = [];
  for (let i = 0; i < 6; i++) {
    const out = await submitNextBatch(op, ROLLUP_ID);
    if (!out) break;
    batches.push({ batch: Number(out.plan.input.batchIndex), tx: out.txHash });
    log(`batch ${out.plan.input.batchIndex} submitted (${out.plan.entries.length} entries) ${out.txHash}`);
  }
  // Re-read the outcome from the chain.
  const after = new Map((await outcomes()).map((p) => [`${p.epoch}/${p.index}`, p]));
  const at = new Date().toISOString();
  for (const x of sent) {
    const p = after.get(`${x.epoch}/${x.index}`)!;
    const line = { at, ...x, applied: p.applied, ...(p.applied ? { inbox: Number(p.seq), batch: p.batch, batchTx: batches.find((b) => b.batch === p.batch)?.tx } : { reason: p.reason }) };
    appendFileSync(OUT, JSON.stringify(line) + "\n");
    log(`epoch ${x.epoch} #${x.index}: ${p.applied ? `APPLIED at inbox ${p.seq}, batch ${p.batch}` : `NOT APPLIED: ${p.reason}`}`);
  }
} finally {
  releaseLock();
}

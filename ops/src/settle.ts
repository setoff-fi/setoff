// Settlement receipts and L1 withdrawals for setoff-1.
//
//   tsx src/settle.ts receipt <batch>              build the ML-DSA-87 settlement receipt of a batch, verify it against
//                                                 live chain state, save it (and a tampered copy that must fail) in
//                                                 evidence/receipts/
//   tsx src/settle.ts withdraw <member> <qor>      the member signs a qledger-v1 withdrawal to its own L1 address
//   tsx src/settle.ts execute                      pay every withdrawal of every finalized batch that is not paid yet
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EMPTY_INBOX_ACC, QledgerLedger, buildSettlementReceipt, encodeQledgerTx, executeQledger, fetchQledgerEntries,
  qledgerWithdrawalProof, signQledgerTx, verifySettlementReceipt,
} from "@qorechain/rdk";
import { CHAIN_ID, connectRole, getJson, rdk } from "./chain.ts";
import { ledgerAt } from "./inbox.ts";
import { chainBatchRecords, paidWithdrawals } from "./batches.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { roleKeys, type Role } from "./keys.ts";
import { log } from "./util.ts";

const RECEIPTS = new URL("../../evidence/receipts/", import.meta.url).pathname;

async function receipt(batch: number) {
  const r = await buildSettlementReceipt(rdk, ROLLUP_ID, batch);
  const ok = await verifySettlementReceipt(r, { client: rdk });
  const tampered = { ...r, stateRoot: r.stateRoot.slice(0, -2) + (r.stateRoot.endsWith("00") ? "01" : "00") };
  const bad = await verifySettlementReceipt(tampered, { client: rdk });
  mkdirSync(RECEIPTS, { recursive: true });
  const base = join(RECEIPTS, `${ROLLUP_ID}-batch-${batch}`);
  writeFileSync(`${base}.json`, JSON.stringify(r, null, 2) + "\n");
  writeFileSync(`${base}.tampered.json`, JSON.stringify(tampered, null, 2) + "\n");
  writeFileSync(`${base}.verification.json`, JSON.stringify({ receipt: ok, tampered: bad }, (_, v) => (typeof v === "bigint" ? String(v) : v), 2) + "\n");
  log(`batch ${batch} receipt: valid=${ok.valid} mode=${ok.mode}`, ok.checks);
  log(`tampered copy: valid=${bad.valid}`, bad.checks);
}

async function withdraw(role: Role, qor: string) {
  const acc = await connectRole(role);
  const inbox = await rdk.rest.getInbox(ROLLUP_ID);
  const nonce = (await ledgerAt(ROLLUP_ID, inbox.headSequence)).get(acc.keys.qledger.accountId).nonce;
  const tx = signQledgerTx({
    chainId: CHAIN_ID, rollupId: ROLLUP_ID, secretKey: acc.keys.qledger.secretKey, publicKey: acc.keys.qledger.publicKey,
    nonce, amount: BigInt(Math.round(Number(qor) * 1e6)), recipient: acc.address,
  });
  const res = await acc.rollup.postRollupData({ rollupId: ROLLUP_ID, data: encodeQledgerTx(tx) });
  log(`${role} posted a ${qor} QOR withdrawal to ${acc.address} ${res.transactionHash} (code ${res.code})`);
}

async function execute() {
  // Each withdrawal is executed by its recipient when the recipient is one of our members (it signs its own
  // MsgExecuteWithdrawal with its hybrid key and the Merkle proof it rebuilt from the public inbox); otherwise by the
  // operator, which anyone may stand in for.
  const op = await connectRole("operator");
  const byAddress = new Map<string, Role>();
  for (const m of ["member-a", "member-b", "member-c", "member-d", "member-e", "member-f"] as Role[]) byAddress.set((await roleKeys(m)).address, m);
  const env = { chainId: CHAIN_ID, rollupId: ROLLUP_ID };
  // Every batch record (the list endpoint answers 50 at a time, so page with start_index), and the withdrawals the
  // chain already paid (rdk_withdrawal_executed events), which are skipped.
  const paid = new Set((await paidWithdrawals(ROLLUP_ID)).map((w) => `${w.batchIndex}:${w.withdrawalIndex}`));
  const final = (await chainBatchRecords(ROLLUP_ID)).filter((b) => b.status === "finalized" && b.withdrawalsRoot);
  if (!final.length) return log("no finalized batch with withdrawals");
  const maxEnd = Math.max(...final.map((b) => b.inboxEnd));
  const entries = await fetchQledgerEntries(rdk.rest, { ...env, from: 0, to: maxEnd, accFrom: EMPTY_INBOX_ACC });
  for (const b of final) {
    const parent = new QledgerLedger();
    executeQledger(env, parent, entries.slice(0, b.inboxStart));
    const result = executeQledger(env, parent, entries.slice(b.inboxStart, b.inboxEnd));
    for (const [i, w] of result.withdrawals.entries()) {
      if (paid.has(`${b.batchIndex}:${w.index}`)) continue;
      const proof = qledgerWithdrawalProof(CHAIN_ID, ROLLUP_ID, result.withdrawals, i);
      const role = byAddress.get(w.recipient);
      const sender = role ? await connectRole(role) : op;
      try {
        const res = await sender.rollup.executeWithdrawal({
          rollupId: ROLLUP_ID, batchIndex: b.batchIndex, withdrawalIndex: w.index, recipient: w.recipient,
          denom: "uqor", amount: w.amount, proof,
        });
        log(`paid withdrawal ${w.index} of batch ${b.batchIndex}: ${Number(w.amount) / 1e6} QOR to ${w.recipient}, executed by ${role ?? "operator"}, proof of ${proof.length} hash(es) over ${result.withdrawals.length} withdrawal(s) ${res.transactionHash} (code ${res.code})`);
      } catch (e) {
        log(`withdrawal ${w.index} of batch ${b.batchIndex} not executed: ${(e as Error).message.slice(0, 160)}`);
      }
    }
  }
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "receipt") await receipt(Number(a));
else if (cmd === "withdraw") await withdraw(a as Role, b);
else if (cmd === "execute") await execute();
else console.error("usage: settle.ts receipt <batch> | withdraw <member> <qor> | execute");

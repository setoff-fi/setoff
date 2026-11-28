// Failover drill: the operator stops submitting batches; a standby submitter with its own key and bond picks up the
// pending inbox entries (including a member's withdrawal) and submits the batch. On a based qledger-v1 rollup any
// bonded account may submit, so the rollup does not depend on the operator's liveness.
//
// The RDK anchors a batch only with the rollup creator's ML-DSA-87 signature, so the standby's batch is settled and
// fraud-provable but not anchored (recorded in LIMITS.md); the operator's next batch is anchored again.
//
//   tsx src/failover.ts
import { toBase } from "@qorechain/sdk";
import { encodeQledgerTx, signQledgerTx } from "@qorechain/rdk";
import { CHAIN_ID, balanceQor, connectRole, rdk } from "./chain.ts";
import { ledgerAt } from "./inbox.ts";
import { submitNextBatch } from "./sequencer.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { log } from "./util.ts";
import { roleKeys } from "./keys.ts";

const operator = await connectRole("operator");
const standbyAddress = (await roleKeys("standby")).address;
if ((await balanceQor(standbyAddress)) < 1_100) {
  const res = await operator.tx.bankSend(standbyAddress, [{ denom: "uqor", amount: toBase("1150") }]);
  log(`funded the standby ${standbyAddress} with 1,150 QOR ${res.transactionHash}`);
}
const standby = await connectRole("standby"); // registers its ML-DSA-87 key on first use
const bond = await rdk.rest.getSubmitterBond(ROLLUP_ID, standby.address);
if (BigInt(bond.amount) < 1_000_000_000n) {
  const res = await standby.rollup.bondRollupSubmitter({ rollupId: ROLLUP_ID, amount: 1_000_000_000n });
  log(`standby bonded 1,000 QOR ${res.transactionHash}`);
}

log("── the operator is now considered down: it submits nothing from here");
const b = await connectRole("member-b");
const inbox = await rdk.rest.getInbox(ROLLUP_ID);
const nonce = (await ledgerAt(ROLLUP_ID, inbox.headSequence)).get(b.keys.qledger.accountId).nonce;
const w = signQledgerTx({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, secretKey: b.keys.qledger.secretKey, publicKey: b.keys.qledger.publicKey, nonce, amount: 1_500_000n, recipient: b.address });
const posted = await b.rollup.postRollupData({ rollupId: ROLLUP_ID, data: encodeQledgerTx(w) });
log(`member-b (Corvid Remit) posts a 1.5 QOR withdrawal to L1 ${posted.transactionHash}`);

const out = await (async () => {
  // The standby cannot produce the creator's anchor signature: submit unanchored.
  const orig = standby.rollup.submitBatch.bind(standby.rollup);
  standby.rollup.submitBatch = ((input: Parameters<typeof orig>[0], opts?: Parameters<typeof orig>[1]) => orig(input, { ...opts, anchor: "off" })) as typeof orig;
  return submitNextBatch(standby, ROLLUP_ID);
})();
if (!out) throw new Error("nothing to batch");
log(`STANDBY submitted batch ${out.plan.input.batchIndex} (${out.plan.entries.length} entries, ${out.plan.result.withdrawals.length} withdrawal) ${out.txHash}`);
log("the withdrawal is paid from this batch after the challenge window (npm run settle -- execute, run by the daemon)");

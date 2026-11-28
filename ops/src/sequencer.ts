// The operator's batch submitter: plan the next qledger-v1 batch from the chain and submit it, anchored with the
// creator's ML-DSA-87 key.
import { planQledgerBatch } from "@qorechain/rdk";
import { CHAIN_ID, rdk, type Account } from "./chain.ts";
import { ledgerAt } from "./inbox.ts";

export async function submitNextBatch(submitter: Account, rollupId: string) {
  const inbox = await rdk.rest.getInbox(rollupId);
  if (inbox.headSequence === inbox.consumedSequence) return undefined;
  const ledger = await ledgerAt(rollupId, inbox.consumedSequence);
  const plan = await planQledgerBatch(rdk.rest, { chainId: CHAIN_ID, rollupId, submitter: submitter.address, ledger });
  const res = await submitter.rollup.submitBatch(plan.input, { anchor: "require" });
  if (res.code !== 0) throw new Error(`submitBatch failed: ${res.rawLog}`);
  return { txHash: res.transactionHash, plan };
}

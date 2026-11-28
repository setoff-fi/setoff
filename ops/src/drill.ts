// Fraud drill on the money layer. A second bonded submitter ("rogue") publishes a batch whose state root moves
// member-c's balance to the rogue's own qledger account without any signature, and the Setoff watchtower challenges
// it in the next block. The chain re-executes the batch from the fraud proof, rejects it and slashes the rogue's bond.
//
//   tsx src/drill.ts
import { planQledgerBatch, qledgerAccountId } from "@qorechain/rdk";
import { CHAIN_ID, connectRole, rdk } from "./chain.ts";
import { roleKeys } from "./keys.ts";
import { ledgerAt } from "./inbox.ts";
import { ROLLUP_ID } from "./epoch.ts";
import { round } from "./watchtower.ts";
import { log } from "./util.ts";
import { signQledgerTx, encodeQledgerTx } from "@qorechain/rdk";

const rogue = await connectRole("rogue");
const wt = await connectRole("watchtower");
const a = await connectRole("member-a");
const c = await roleKeys("member-c");

// Something for the next batch to consume: member-a pays member-c 1 QOR on the ledger.
const inbox0 = await rdk.rest.getInbox(ROLLUP_ID);
const nonce = (await ledgerAt(ROLLUP_ID, inbox0.headSequence)).get(a.keys.qledger.accountId).nonce;
const tx = signQledgerTx({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, secretKey: a.keys.qledger.secretKey, publicKey: a.keys.qledger.publicKey, nonce, amount: 1_000_000n, to: c.qledger.accountId });
const posted = await a.rollup.postRollupData({ rollupId: ROLLUP_ID, data: encodeQledgerTx(tx) });
log(`member-a posted a 1 QOR transfer to member-c ${posted.transactionHash}`);

// Wait until the post is older than the 20-block freshness rule allows a batch to stop just before it.
const inbox = await rdk.rest.getInbox(ROLLUP_ID);
const ledger = await ledgerAt(ROLLUP_ID, inbox.consumedSequence);
const plan = await planQledgerBatch(rdk.rest, { chainId: CHAIN_ID, rollupId: ROLLUP_ID, submitter: rogue.address, ledger });

// The forgery: re-execute honestly, then move member-c's whole balance to the rogue's account and publish that root.
const forged = plan.ledger.clone();
const cAcc = forged.get(c.qledger.accountId);
const rogueId = qledgerAccountId(rogue.keys.qledger.publicKey);
forged.set(c.qledger.accountId, 0n, cAcc.nonce);
forged.set(rogueId, forged.get(rogueId).balance + cAcc.balance, 0n);
log(`honest root ${Buffer.from(plan.input.stateRoot).toString("hex").slice(0, 16)}…, forged root ${Buffer.from(forged.root()).toString("hex").slice(0, 16)}… (steals ${Number(cAcc.balance) / 1e6} QOR)`);

const sub = await rogue.rollup.submitBatch({ ...plan.input, stateRoot: forged.root() }, { anchor: "off" });
log(`rogue submitted forged batch ${plan.input.batchIndex}: ${sub.transactionHash} (code ${sub.code})`);

// The watchtower reacts immediately.
if (!process.env.SENTINEL) await round(wt);
else await new Promise((r) => setTimeout(r, 8000));
const after = await rdk.rest.getBatch(ROLLUP_ID, Number(plan.input.batchIndex)).catch(() => undefined);
log(`batch ${plan.input.batchIndex} status now: ${after?.status ?? "gone (rejected and rolled back)"}`);

# Fraud drill 3: the Setoff watchtower wins the race from the mempool (28 Nov 2026)

After losing drills 1 and 2 to network watchers that react to committed blocks, the sentinel gained a mempool path:
it polls `unconfirmed_txs`, decodes any `MsgSubmitBatch` for `setoff-1`, re-executes it against the inbox already on
chain and, if it is wrong, broadcasts the fraud proof before the batch's block commits. CheckTx does not execute
messages, so the challenge is admitted while the batch is still pending and executes right after it.

The forger is **our own** `rogue` account (`qor1y7w5khdt75u8cfp5ahhy7aavhxem5u8gqed6wc`, in
[`deployments/qorechain-diana.json`](../deployments/qorechain-diana.json)): a second bonded submitter that we run only
for these drills. What the chain records is the forged batch, the upheld challenge and the slashed bond; the mempool
timing (591 ms) is from our sentinel's log below, not from the chain.

| Step | Height | Transaction |
|---|---|---|
| member-a posts a 1 QOR transfer to member-c | | `9E1177810945CB17F8A78AD40F8457B38DE56408F776E587B54CA3D6A9A8725B` |
| The rogue submits batch 8 with a forged root that moves member-c's 43.5 QOR to itself | 10,920,328 | `9715461D9B5CF029A1A47D5737BEF96BDD72539350D5758AAACA092A940F81B4` |
| **The Setoff watchtower's challenge, upheld**: `rdk_fraud_upheld` with challenger `qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv` (our watchtower), the rogue's 1,000 QOR bond slashed, **500 QOR paid to our watchtower**, inbox rolled back | 10,920,329 | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` |
| The operator resubmits the honest batch 8 (anchored with ML-DSA-87) | | `33580F774C2D25EE9D45D12441930B5D9A996979E820AB6C513CFCA56CEC0D5B` |

## Sentinel log

```
16:45:33 sentinel on setoff-1: 73 inbox entries cached; watching the mempool and MsgSubmitBatch
16:45:59 mempool: MsgSubmitBatch for setoff-1 batch 8
16:46:00 MEMPOOL batch 8 WRONG (a4eb7de800ad… vs f5ec63934fd7…): challenging before its block commits (591 ms)
16:46:00 MsgSubmitBatch for setoff-1 batch 8 at height 10920328
16:46:00 batch 8 WRONG (a4eb7de800ad… vs f5ec63934fd7…), challenging after 83 ms
16:46:00 challenge not accepted: {"code":-32603,"message":"Internal error","data":"tx already exists in cache"}
16:46:03 challenge 770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95 code 0 at height 10920329
```

The block-event path (second line at 16:46:00) reached the same verdict 83 ms after the block; its duplicate broadcast
was refused by the node's cache because the mempool path had already sent the same challenge.

# Withdrawal from setoff-1 to L1 (28 Nov 2026)

| Step | Transaction |
|---|---|
| member-b signs a `qledger-v1` withdrawal of 10 QOR to its own L1 address (ML-DSA-44) and posts it | `89A2B7D846424683FB3F54BF2EFF5800EAD45DA2806DC4514976B9D497064705` |
| Batch 2 commits it in its withdrawals root (anchored with ML-DSA-87) | `2F593AB566DFD80CD8E8AEADA79DA83A7BE7062E73E48C6683F68A6FDE7D1553` |
| After the challenge window, `MsgExecuteWithdrawal` pays 10 QOR (batch 2 holds this one withdrawal, so its proof is the empty path of a one-leaf tree; it was sent by the operator, which anyone may do). Since 28 Nov 19:50 UTC every daemon cycle makes two withdrawals in one batch and each member executes its own with a non-empty Merkle path to `qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue` | `4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1` |

The settlement receipt of batch 2 is in [`receipts/setoff-1-batch-2.json`](receipts/setoff-1-batch-2.json) (6/6
checks against chain state; the tampered copy fails).

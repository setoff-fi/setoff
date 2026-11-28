# Withdrawal from setoff-1 to L1 (28 Nov 2026)

| Step | Transaction |
|---|---|
| member-b signs a `qledger-v1` withdrawal of 10 QOR to its own L1 address (ML-DSA-44) and posts it | `89A2B7D846424683FB3F54BF2EFF5800EAD45DA2806DC4514976B9D497064705` |
| Batch 2 commits it in its withdrawals root (anchored with ML-DSA-87) | `2F593AB566DFD80CD8E8AEADA79DA83A7BE7062E73E48C6683F68A6FDE7D1553` |
| After the challenge window, `MsgExecuteWithdrawal` pays 10 QOR (batch 2 holds this one withdrawal, so its proof is the empty path of a one-leaf tree; it was sent by the operator, which anyone may do). Since 28 Nov 19:50 UTC every daemon cycle makes two withdrawals in one batch and each member executes its own with a non-empty Merkle path to `qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue` | `4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1` |

The settlement receipt of batch 2 is in [`receipts/setoff-1-batch-2.json`](receipts/setoff-1-batch-2.json) (6/6
checks against chain state; the tampered copy fails).

## Two withdrawals in one batch, each executed by its member with a Merkle path

Since 28 Nov 19:50 UTC every daemon cycle posts two withdrawals, so a batch's withdrawals root is a tree with several
leaves. Batch 27 holds two; each member rebuilt its own proof from the public inbox and sent `MsgExecuteWithdrawal`
itself, signed with its hybrid key:

| Withdrawal | Executed by | Proof path | Transaction |
|---|---|---|---|
| #8 of batch 27: 1 QOR to `qor1hzlg85ct…` | member-a | 1 sibling hash (2 leaves) | `DB3052D2EABC2F3C6EE7ABA7F2AD89FA8CD70C3E7EF73E4104DEBA3CAC677D47` |
| #9 of batch 27: 2 QOR to `qor1jud6h285…` | member-b | 1 sibling hash (2 leaves) | `99BC69E6E3D982462A88E5E2732EE4492B8B456239CF652A5C91BF59B88931C1` |

## Re-checked by a second implementation

`tools/independent_check.py` re-executes qledger-v1 in Python ([`tools/qledger.py`](../tools/qledger.py), no RDK code,
ML-DSA-44 through `dilithium-py`) from the inbox it reads off the chain, and checks the path carried by every
`MsgExecuteWithdrawal` the chain paid against the withdrawals root it recomputed. Run of 29 Nov 2026: 42/42 batches of
`setoff-1` reproduced (parent, state and withdrawals roots; 8 deposits, 65/65 qledger transactions with a valid
ML-DSA-44 signature), 18 paid withdrawals' Merkle paths checked, batch 27's two leaves included; 471 checks, 0 failed,
in about 17 s at 2 requests a second.

# Withdrawals from setoff-1 to L1 (28–29 Nov 2026)

| Step | Transaction |
|---|---|
| member-b signs a `qledger-v1` withdrawal of 10 QOR to its own L1 address (ML-DSA-44) and posts it | `89A2B7D846424683FB3F54BF2EFF5800EAD45DA2806DC4514976B9D497064705` |
| Batch 2 commits it in its withdrawals root (anchored with ML-DSA-87) | `2F593AB566DFD80CD8E8AEADA79DA83A7BE7062E73E48C6683F68A6FDE7D1553` |
| After the challenge window, `MsgExecuteWithdrawal` pays 10 QOR to `qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue` (batch 2 holds this one withdrawal, so its proof is the empty path of a one-leaf tree; it was sent by the operator, which anyone may do). Since 28 Nov 19:50 UTC every daemon cycle makes two withdrawals in one batch, executed with a non-empty Merkle path (those of batches 51–72 were paid late, see the backlog below) | `4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1` |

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

## Three withdrawals end to end, three leaves in one batch (29 Nov 2026)

member-d (`qor13w7z56ch…`) and member-e (`qor1yxt6drp8…`), each with its own seed, deposited L1 QOR into their qledger
accounts, signed three withdrawals back to their own L1 addresses, and, after batch 74's one-hour challenge window, each
executed its own with a two-hash Merkle path over the batch's three withdrawals.

| Step | Transaction | Height |
|---|---|---|
| member-d deposits 6 QOR into its qledger account | `F2F4E23007815916CA880FFF3E4AC1486B7B86D9BBDCDF28B8DBFDFE16E0345C` | 10,979,769 |
| member-e deposits 6 QOR into its qledger account | `3577E84784D04E34811FF16210CD9CAFBFA99C588BF9C700C1FC8D45491743A1` | 10,979,774 |
| member-d signs (ML-DSA-44) and posts a 1.5 QOR withdrawal | `16FBE4148294D0F85EB9F2E2B8544BBA504EE8ECE55600F5089859287D705880` | 10,979,786 |
| member-e signs and posts a 2.5 QOR withdrawal | `EDC6484BA5E18678F6C168A7F4D92BC154E6EF979F3A28D3B355F46A34572FE6` | 10,979,797 |
| member-d signs and posts a 1.25 QOR withdrawal (next nonce) | `73D647B7D28D5A4A7A997C6D5A3077628A4BF832B2F4AA5145C70F8D49C173B1` | 10,979,810 |
| Batch 74 (5 entries, 3 withdrawals) commits them in one withdrawals root, anchored with ML-DSA-87 (16:51 UTC) | `2CD25227DB3B318E0DC33337DE2382E132F51FB9E2278FE7A424D6CB8073C5EB` | 10,979,829 |
| #50 of batch 74: 1.5 QOR paid to member-d, executed by member-d (2 sibling hashes) | `8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34` | 10,982,785 |
| #51 of batch 74: 2.5 QOR paid to member-e, executed by member-e (2 sibling hashes) | `E0BB9A8C454DA25A3229BC5F7473DA7B54FBBE4507023D0EFFD8485DA3994016` | 10,982,787 |
| #52 of batch 74: 1.25 QOR paid to member-d, executed by member-d (2 sibling hashes) | `851CC8F51090DDAFB52A920DA28BE6BDF78CABAE42DDB350EACCDA1A140E766C` | 10,982,789 |

Batch 74's anchor is recorded in the AnchorRegistry (`0x11c05728…2859`) and attested final by both watchtowers
(`0x45f3928b…0870`); `npm run judge` checks its settlement receipt against that registered root
([anchor-registry.md](anchor-registry.md#setoff-1-the-notary-kept-current)). member-d then sent 1 QOR of it to Osmosis
testnet over IBC ([ibc-exit.md](ibc-exit.md)).

**A backlog found and paid.** From batch 50 on, `settle.ts execute` never saw a finalized batch: the chain's batch list
endpoint answers 50 records and the script did not page, so the daemon's withdrawals of batches 51 to 72 were committed
but not paid. It now pages with `start_index` and skips withdrawals already paid; the same run (18:03 UTC) paid those 18,
16 by the operator (anyone may execute; the members of batches 51–69 now derive other addresses from their own seeds, so
they were not the senders) and 2 by their recipients. `npm run judge` lists every one: **<!-- n:withdrawals -->152<!-- /n --> withdrawals executed on L1
as of height <!-- n:height -->11,231,623<!-- /n -->** (`npm run docs:numbers`; the count grows with each daemon cycle).

## Re-checked by a second implementation

`tools/independent_check.py` re-executes qledger-v1 in Python ([`tools/qledger.py`](../tools/qledger.py), no RDK code,
ML-DSA-44 through `dilithium-py`) from the inbox it reads off the chain, and checks the path carried by every
`MsgExecuteWithdrawal` the chain paid against the withdrawals root it recomputed: every batch of `setoff-1` (parent,
state and withdrawals roots, every qledger transaction's ML-DSA-44 signature) and every paid withdrawal's Merkle path,
whatever their number when it runs (`python3 tools/independent_check.py`, about 2 requests a second). Its earlier
runs, with the counts of their day: [History](../docs/HISTORY.md#earlier-runs-of-the-python-re-execution).

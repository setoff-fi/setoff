# Net payments qledger applied, and the ones paid late (29 Nov)

`npm run applied -w ops` re-executes the whole `setoff-1` inbox entry by entry with the RDK's `executeQledger`
(`ops/src/payments.ts`). For each payment of each epoch's statement it prints whether `qledger-v1` **applied** a
transfer for it, at which inbox position and in which batch, or why not. A posted transfer is not a payment. The
ledger skips one with a bad signature, a stale nonce, a zero amount or an amount above the balance, and leaves no
trace on chain. Machine-readable log of the late payments: [`late-payments.jsonl`](late-payments.jsonl).

## Batch 71 and epoch 45

Batch 71 (`FDD75B76…3019`, the daemon's `batch` for epoch 45) has `state_root` equal to `prev_state_root`
(`aed99442…`). It covers inbox 1163–1226, 64 entries, which is the most a batch holds. They are the backlog of hand-run
epochs 43 and 44: openings, epoch keys, sealed obligations, statements and co-signatures, with no transfer and no
deposit. Epoch 45's two transfers were applied in the next batch, which the daemon submitted after the withdrawals:

| Epoch | Payment | Debtor → creditor | QOR | Transfer | Inbox | Batch | Applied |
|---|---|---|---|---|---|---|---|
| 43 | #0–#4 | (members d, e and shared-seed c) | 8.66 | none posted | – | – | no; paid late, below |
| 44 | #0–#4 | (members a, c, f) | 18.10 | none posted | – | – | no; paid late, below |
| 45 | #0 | member-a → member-b | 2.34 | `A81B5201…AF6C` | 1280 | 72 (`53B1A091…FD14`) | yes |
| 45 | #1 | member-a → member-c | 5.06 | `43191431…7BD4` | 1281 | 72 | yes |
| 46 | #0 | member-a → member-b | 0.99 | `61FCDB3A…7683` | 1344 | 78 (`776879F3…A37E`) | yes |
| 46 | #1 | member-a → member-c | 4.55 | `CEA572A5…616C` | 1345 | 78 | yes |
| 47 | #0 | member-f → member-e | 1.25 | `F1AD4FDC…B9C4` | 1368 | 80 (`47C0CA9C…457D`) | yes |
| 47 | #1 | member-d → member-e | 2.50 | none posted | – | – | no; left to the court (below) |

The new own-seed accounts of member-a, b and c were funded: the daemon's deposit step tops them up, and at the time
they held 40.06, 30.08 and 43.36 QOR on the ledger. No transfer was skipped for lack of funds. Member-f held 1 QOR
and owed 14.37 for epoch 44, so it deposited first. Member-d also topped up 1.35 QOR.

## Paid late

Epoch 11 #1 is a daemon cycle whose line in `operations.jsonl` recorded 4.9 QOR settled, but the transfer for
payment #1 was never posted. Epochs 35, 37, 40, 43 and 44 were run by hand for the netting proofs and member-f's key
rotation. Their pay step never ran. Each payment was sent from the account named in the epoch's opening (member-a, b
and c on the shared seed before epoch 44), under the same statement, and checked with no claim open in courts v6 to
v10. Epoch 43's statement is the one `NettingVerifierV5` proved (`0x56de493f…6964`). A replay now checks member-f's
epoch-43 obligations against its rotated key and reads them as badly signed (LIMITS §20). All 19 were applied in
batch 86 (`9E9C9A79C52F7D2991DE58CD95619D55790B3017606F226DE71878AD142535B8`):

| Epoch | Debtor → creditor | QOR | Transfer | Inbox | Batch |
|---|---|---|---|---|---|
| 11 #1 | member-a (shared seed) → member-b (shared seed) | 3.98 | `65B55009…E0A2` | 1432 | 86 |
| 35 #0 | member-b (shared seed) → member-c (shared seed) | 3.81 | `2FAE421D…EB14` | 1433 | 86 |
| 35 #1 | member-b (shared seed) → member-a (shared seed) | 4.88 | `76F0741F…82C2` | 1434 | 86 |
| 37 #0 | member-b (shared seed) → member-c (shared seed) | 3.81 | `1DC60A99…02BF` | 1435 | 86 |
| 37 #1 | member-b (shared seed) → member-a (shared seed) | 6.46 | `30DEBA92…0413` | 1436 | 86 |
| 40 #2 | member-b (shared seed) → member-c (shared seed) | 0.80 | `83A36D75…972E` | 1437 | 86 |
| 40 #3 | member-b (shared seed) → member-a (shared seed) | 5.00 | `BCB39E9F…7E1E` | 1438 | 86 |
| 40 #0 | member-e → member-c (shared seed) | 0.80 | `0BFACA07…562D` | 1439 | 86 |
| 43 #2 | member-e → member-b (shared seed) | 1.43 | `EBF092C3…6C7D` | 1440 | 86 |
| 40 #1 | member-d → member-c (shared seed) | 1.60 | `2554DF1D…0A05` (after a top-up deposit `2C61BC76…F978`) | 1442 | 86 |
| 43 #3 | member-d → member-b (shared seed) | 1.16 | `C0C065F5…DE6F` | 1443 | 86 |
| 43 #4 | member-d → member-a (shared seed) | 0.84 | `94192822…3234` | 1444 | 86 |
| 43 #0 | member-c (shared seed) → member-f | 0.01 | `28E3373F…6DDE` | 1445 | 86 |
| 43 #1 | member-c (shared seed) → member-b (shared seed) | 5.22 | `41E184B3…E450` | 1446 | 86 |
| 44 #0 | member-a → member-e | 0.03 | `5FEB8B45…3D4E` | 1447 | 86 |
| 44 #1 | member-a → member-b | 2.43 | `269A268A…9840` | 1448 | 86 |
| 44 #2 | member-f → member-b | 6.29 | `A0679FE0…F87B` (after a top-up deposit `D37175BB…97F0`) | 1450 | 86 |
| 44 #3 | member-f → member-d | 8.08 | `BB026AE5…CBC9` | 1451 | 86 |
| 44 #4 | member-c → member-d | 1.27 | `8E1593EB…B889` | 1452 | 86 |

Epoch 40 #2 was attested PAID at batch 69 under the old matching rule, using epoch 41 #0's 3.69 QOR transfer
(inbox 1131). Those attestations stay on chain. Under the exact-amount-first rule, that transfer pays epoch 41 #0, and
epoch 40 #2 is paid by inbox 1437.

## Epoch 105 (6 Dec)

Epoch 105 was opened on 5 Dec while every daemon cycle was failing on the same read: `@qorechain/rdk` 0.9.0's
`searchTxs` stops after 50 pages of 100 transactions, and `setoff-1`'s inbox had just passed 5,000 posts (entry 5097),
so the cycle could not read its own inbox past that point and stopped before sending the net payments. After the fix
(`ops/src/chain.ts` lifts the cap), `npm run repay -w ops -- 105` sent its five payments late on 6 Dec, from the
accounts epoch 105's opening names, under the same statement: 10.15 + 5.42 + 5.08 + 7.23 + 7.17 QOR, all applied at
inbox 5153–5157, batch 200 (`12D708FC…2D26`).

## Epoch 78 #3 (6 Dec)

Epoch 78's payment #3 (member-f → member-c, 3.48 QOR) was never applied by `qledger`. It was sent late on 6 Dec with
`npm run repay -w ops -- 78`, under the same statement, and applied at inbox 5193, batch 203 (`7B59C487…D715`).

## Not paid

- **Epoch 47 #1** (member-d → member-e, 2.50 QOR): not sent. Epoch 47 is a court-v10 epoch run outside the daemon.
  Its claim window is open until 30 Nov 17:57 UTC (`settleBy` + 86,400 s), so whether this payment settles is left
  to the court.
- **Court drill epochs 2, 5, 6 and 17** (7 payments): the defaults were the drills. Epoch 5's was settled by an
  executed claim ([court.md](court.md)). Their courts are retired.

How to re-check: `npm run applied -w ops` (as the watchtower), or `npm run judge`, which gives the same count with no
key from the public statements.

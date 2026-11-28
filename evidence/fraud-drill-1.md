# Fraud drill 1: a forged batch on setoff-1 (28 Nov 2026)

`npm run drill` in `ops/`.

| Step | Height | Transaction |
|---|---|---|
| member-a posts a 1 QOR qledger transfer to member-c (the input of the next batch) | | `6BD2D616C550E2BF97927B340166C39DDA2249DB5A5D0E678F08801C8C96826C` |
| The rogue submitter (bonded 1,000 QOR) submits batch 1 with a forged state root that moves member-c's 25.5 QOR to the rogue's own qledger account, with no signature from member-c | 10,916,132 | `00329BE570EDD7324879072915C782CE4051B53FF98A9F14A3922E4F3278AA86` |
| `MsgChallengeBatch` with the qledger-v1 fraud proof: `rdk_fraud_upheld`, the rogue's 1,000 QOR bond slashed (500 burned, 500 to the challenger), `rdk_inbox_rolled_back` | 10,916,133 | `0207397CCA0CBB662E9875CC0856D9ECD4D78F0096C23DCCE602C4E45843C50D` |
| The operator resubmits the honest batch 1 (anchored with ML-DSA-87) | | `CE30FEAEB8B169242940ED7E4D0C24C81ED83D0FB8F11DF229D36072218DBB1F` |

**Who caught it.** The upheld challenge came from `qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw`, a watcher we do not run,
in the block right after the forgery. Our watchtower's round, started a second later, found the batch already
rejected. We keep this result as it is: on `setoff-1` the money layer does not depend on our watchtower. Any account
that re-executes the public inbox can prove a wrong batch, and one did within one block.

What no outside watcher can check is the private layer: whether the operator's statement matches the sealed
obligations. Only members, and the Setoff watchtower as a member of every epoch, hold the keys to do that (see the
statement drill).

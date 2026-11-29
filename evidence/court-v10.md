# Court v10's claims on qorechain-diana (29 Nov 2026): a default paid from margin, a false claim cancelled

Court v10 (`0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f`, `NettingVerifierV5`; dispute window 4,200 s, claim window
86,400 s after `settleBy`, watchtowers `watchtower-3`, `watchtower-4`, `watchtower`, `watchtower-ci`, quorum 2) had
locked payments of epochs 43–46 but had never opened a claim. This page runs its claim and dispute paths end to end on
one dedicated demo epoch, so the daemon's epochs are untouched. Every court transaction is sent by the relayer
(`0xf0bb13b3…5080`) while holding `~/.config/setoff/cycle.lock` (`ops/src/court-drill.ts`; the record is
[`court-v10.json`](court-v10.json)); the relayer authorizes nothing: the court checks the operator's statement
signature and the debtor's cosign3 (both ML-DSA-87, `pqcVerify`, keys from `MemberKeys`) for a claim, and two
watchtowers' ML-DSA-87 attestations for a disproof.

## Demo epoch 47: three members with their own seeds, two payments

Opened by the operator for `member-d`, `member-e` and `member-f` (`MEMBERS=member-d,member-e,member-f`, the published
observer included, so anyone can open it), `settleBy` 17:57:01 UTC (`EPOCH_OPEN` `617D0A09…9920`). Obligations (each
signed by its debtor as a v2 obligation): member-d owes member-e 3.00 QOR, member-e owes member-d 0.50 QOR, member-f
owes member-e 1.25 QOR. The statement (`50014124…D030`, hash `0x81b4821f…4ac8`) nets them to two payments:

| # | Debtor → creditor | Amount | What the debtor did |
|---|---|---|---|
| 0 | member-f → member-e | 1.25 QOR | **paid** before `settleBy`: qledger transfer `F1AD4FDC…B9C4` (17:38:41 UTC), batch 80 `47C0CA9C…457D` |
| 1 | member-d → member-e | 2.50 QOR | **did not pay** |

All three members co-signed (cosign3, each `C` recomputed: member-d `259C5BAE…BD4F`, member-e `AA06DC6B…47B6`,
member-f `9860AEEE…C7EE`).

## The steps, in order

| # | Step | Transaction | Result |
|---|---|---|---|
| 1 | **Refused:** `claim` of payment 0 before the netting proof, through `RevertProbe` | `0x548983654872e94e137fb53bc599fd5c4d369628394d9d85b47e9a99741ce0c4` | `CallRefused`, reason **`NettingNotProven(0x81b4821f…4ac8)`** |
| 2 | The netting proven by `NettingVerifierV5` (3 debtor signatures checked on chain first, `0xe0328b35…ad3a`) | `0xfc61178f7bbce5d43cf3e739d5693e139098af29e4f81ef35fef7f77d25f51ea` | `NettingProven`, epoch 47, count 3; 23.6M gas |
| 3 | `lock` of payments 0 and 1 (until `settleBy` + 86,400 s) | `0x2acda14d52df25d34f38af1e9bbb58a748d5bda24040a1b2b8c0971d8170ce03`, `0x4de81daa51c4a61acd321fe5bbb6a10d10d08be5cbdb246d3a3c934e37845a12` | `MarginLocked` ×2 |
| 4 | **The false claim:** payment 0 claimed although member-f paid, 4 min past `settleBy` | `0xe0a4c095de65468d996b883fc098530fe03da132ed31f793446aad10296b0492` | `ClaimOpened` `0xecc5e3e7…3f06`, 1.25 QOR on member-f's margin, `unlockAt` 1795979485 |
| 5 | **The real claim:** the relayer submitted member-e's claim on member-d's unpaid payment 1 (anyone may submit; the contract pays member-e) | `0x210c55df9e1e5a72758ba4443643f5b269d553ff790d5520dcc82aae80243e8e` | `ClaimOpened` `0x115772eb…9984`, 2.50 QOR on member-d's margin, `unlockAt` 1795979510 (claim time + 4,200 s) |
| 6 | **Refused:** `execute` of claim 5 inside its dispute window, through `RevertProbe` | `0x1dce78e9823479f36dd48941c25074b690b2b14276d24e618a042bb0581fb56e` | `CallRefused`, reason **`DisputeWindowOpen(1795979510)`** |
| 7 | `watchtower-3` and `watchtower-4` (court seats, own seeds) each find member-f's transfer executed in finalized batch 80 and post a signed PAID attestation (ML-DSA-87, kind 6) for payment 0 | `25D17A8F388A6A2D7E6D02A65E1548E1F811C37C75C8D0AB2AAC9AFA332BF724`, `34B491DA72AFBC0A89A73EEC3819527AB1D86F35CDFD92CEFB05E76552616A94` (inbox 1465, 1468) | the same `paid` bytes: statement `0x81b4821f…4ac8`, index 0, batch 80 |
| 8 | **The false claim cancelled:** `disprove` with those two attestations (quorum 2 of the 4 seats), 11 min before its `unlockAt` | `0x17b18cbc724aedb9e84abe00a97e5436b2059b4a7dd3fc49c78287784f686444` | `ClaimDisproved` `0xecc5e3e7…3f06`, batch 80; member-f's margin untouched (20 QOR) |
| 9 | **The real claim settled:** `execute` after the dispute window, no disproof (no watchtower attested payment 1: member-d never paid) | `0x92e2f287d1e06880f4828c5352b67f1079e3c15f0c1f27070896460028d200b3` | `ClaimExecuted` `0x115772eb…9984`: 2.50 QOR from member-d's margin (20 → 17.5 QOR) credited to member-e, shortfall 0; payment 1's lock released |
| 10 | **Pull payout:** `withdrawOwed(member-e)` | `0xe13b874bd0fa7aa33b5666f0f82e8f17521cd9fb611076aa22db6b841ad52c58` | `OwedWithdrawn` 2.50 QOR; member-e's EVM balance (the same 20 bytes as its `qor1` address) 40.331145 → 42.831145 QOR |

Timeline (UTC): statement 17:34:59, member-f's transfer 17:38:41, proof 17:43:28, `settleBy` 17:57:01, both claims
18:01:25 / 18:01:50, batch 80 final and attested 18:41–18:43, disproof 19:00:13, execute 19:12:29, payout 19:12:39.
The delays between steps are the court's own windows plus waiting for `cycle.lock` (a daemon cycle and other drills
held it in between).

## What it shows, and what it does not

- **Claims need a proven statement.** Step 1 sends step 4's claim (same statement, signatures and index): refused before step 2,
  accepted after it.
- **A default is paid from margin, by the court alone.** The creditor needed only public data (the operator's signed
  statement and the debtor's posted cosign3); the 2.50 QOR left member-d's margin after 4,200 s with no one's consent,
  and reached member-e's own address.
- **A claim on a paid payment does not cost the payer.** Anyone can open one (statements and co-signatures are
  public, LIMITS §15); two of the court's four watchtower seats attested the payment from a finalized batch and the
  claim was cancelled before it could execute.
- **Not shown here:** the watchtowers are ours (`watchtower-3` and `watchtower-4` have their own seeds but run on our
  machine, LIMITS §4), so the quorum shows the mechanism, not independent operators; the claimant here is the
  relayer acting for member-e (members cannot send EVM transactions; the court pays only the creditor in the
  statement); a disproof arriving after `unlockAt` (the court still accepts it while the claim is open, but anyone may
  execute first) was not exercised; payment 0's lock stays until someone calls `release` (allowed now that its claim
  is cancelled) or the claim window closes.

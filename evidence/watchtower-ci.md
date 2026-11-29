# watchtower-ci: a watchtower on infrastructure we do not run

Every other Setoff watchtower runs on our machine. `watchtower-ci` (`qor1604alu0kh9xe37yvay4cvmcx8q6xc0q4lhh6z5`)
runs on **GitHub's runners**, from [`.github/workflows/watchtower.yml`](../.github/workflows/watchtower.yml), every
15 minutes and on demand. It has:

- **its own seed**, generated for it alone and stored only as the repository Actions secret `WATCHTOWER_CI_MNEMONIC`
  (`SETOFF_MNEMONIC_WATCHTOWER_CI` in the job); nothing is derived from the shared testnet seed, and the job holds no
  operator, member or relayer key;
- **no epoch key**: it is not a member of any epoch, so it sees exactly what any outsider sees;
- **no seat in the court**: the court's watchtower set is fixed at deployment and we did not redeploy a court for it.
  It does not need one: a fraud proof on the money layer and an equivocation alert are open to **anyone**.

Each run ([`ops/src/watchtower-ci.ts`](../ops/src/watchtower-ci.ts), requests to the public endpoints spaced at
2 per second) replays `setoff-1` from the chain and checks:

| What | How | If wrong |
|---|---|---|
| Every batch | re-executed from the public inbox (checked against the chain's inbox accumulator); a pruned batch against its ML-DSA-87 anchor | still in its challenge window: `MsgChallengeBatch` with the `qledger-v1` fraud proof, signed with its own key; already final: the run fails |
| Every anchor | its state root is its batch's; the latest three ML-DSA-87 signatures verified on chain by `AnchorVerifier.verifyAnchor` (`pqcVerify`, `eth_call`) | the run fails |
| Every statement | the operator's ML-DSA-87 signature; two different statements for one epoch | equivocation: a signed `ALERT` posted with its own key (and `slashEquivocation` is open to anyone in the court) |
| Every netting proof | for each statement a `NettingVerifier` (v1–v4) marked proven: the proof's member slots are the opening's trading members (v2+), the proven commitment is the one the operator posted, every trading member co-signed | the run fails |

It writes a JSON report (kept 30 days as the run's artifact) and one log line in the run's job summary. It never
pushes to the repository (`permissions: contents: read`). With `watch_minutes` it then also judges every `setoff-1`
`MsgSubmitBatch` from the mempool and the latest block, for drills. (The netting STARK itself is re-verified in Python
by the scheduled `verify-testnet` workflow, `tools/stark_verify.py`.)

## Setup

| Step | Transaction |
|---|---|
| Funded with 40 QOR by the relayer (`npm run relayer -- send`, capped at 50 QOR) | `188A9F46A4CCFFB28302A31DCCF1AF6309A0DDC00391E2BFA05F466FDF2FA74B` |
| ML-DSA-87 key registered with proof of possession (`algorithm_id` 1, `possession_proven` true, height 10,970,086) | `BB23DC87D4FC86C5C1D810B0B3A6845E5AF9A6FCE6B022C192F923D24D38C0B0` |
| Seed stored as the Actions secret `WATCHTOWER_CI_MNEMONIC`; the local copy (mode 600) is outside the repository | — |

## First run on GitHub (run 46264880779, 29 Nov 2026, 12:57 UTC)

The first round on GitHub's runner found the operator's two equivocations (epochs 2 and 17, both already slashed in
the court) in the public inbox and posted its own signed alerts:

| Action | Transaction |
|---|---|
| `ALERT` equivocation, epoch 2 | `5B005CF988F3C31EA1A641C6D6A78E4815EEBF6F8BA960AB9F9CD8777A8A38AF` |
| `ALERT` equivocation, epoch 17 | `2382027ACEFC9838FD66588ADB32BB376DBF89258AFA27DDE135D29309177A02` |

```
2026-11-29T12:57:19.619Z qor1604alu0kh9xe37yvay4cvmcx8q6xc0q4lhh6z5 | batches 62+0 reproduced, 4 in window, 0 wrong | anchors 61/61, sig ok 61,60,59 | statements 37, equivocations 2 | netting proven 13 | mempool 0 judged, 0 wrong | fraud false | failures 0 | 85 s
```

Later runs find the same equivocations but do not post again: each alert is posted once per epoch.

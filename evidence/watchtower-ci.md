# watchtower-ci: a watchtower on infrastructure we do not run

Every other Setoff watchtower runs on our machine. `watchtower-ci` (`qor1604alu0kh9xe37yvay4cvmcx8q6xc0q4lhh6z5`)
runs on **GitHub's runners**, from [`.github/workflows/watchtower.yml`](../.github/workflows/watchtower.yml), every
30 minutes and on demand. It has:

- **its own seed**, generated for it alone, stored as the repository Actions secret `WATCHTOWER_CI_MNEMONIC`
  (`SETOFF_MNEMONIC_WATCHTOWER_CI` in the job) **and as a local copy on our team machine** (where it was generated;
  `~/.config/setoff/watchtower-ci.mnemonic`, mode 600, outside the repository); nothing is derived from the shared
  testnet seed, and the job holds no operator, member or relayer key. So the job's infrastructure is independent of our
  machine, but its key is not: whoever controls our machine could also sign as `watchtower-ci`;
- **no epoch key**: it is not a member of any epoch, so it sees exactly what any outsider sees;
- **a seat in court v10 only**: a court's watchtower set is fixed at deployment; courts v2 to v9 have no seat for it,
  court v10 (`0x0e057831…2a6f`) holds it as its fourth watchtower (`0xd3ebdff1…3c15`, quorum 2 of 4). It signs no
  payment attestations yet (it has no epoch key). Its main checks need no seat: a fraud proof on the money layer and
  an equivocation alert are open to **anyone**.

Each run ([`ops/src/watchtower-ci.ts`](../ops/src/watchtower-ci.ts), requests to the public endpoints spaced at
2 per second) replays `setoff-1` from the chain and checks:

| What | How | If wrong |
|---|---|---|
| Every batch | re-executed from the public inbox (checked against the chain's inbox accumulator); a pruned batch against its ML-DSA-87 anchor | still in its challenge window: `MsgChallengeBatch` with the `qledger-v1` fraud proof, signed with its own key; already final: the run fails |
| Every anchor | its state root is its batch's; the latest three ML-DSA-87 signatures verified on chain by `AnchorVerifier.verifyAnchor` (`pqcVerify`, `eth_call`) | the run fails |
| Every statement | the operator's ML-DSA-87 signature; two different statements for one epoch | equivocation: a signed `ALERT` posted with its own key (and `slashEquivocation` is open to anyone in the court) |
| Every netting proof | for each statement a `NettingVerifier` (v1–V5) marked proven: the proof's member slots are the opening's trading members (v2+), the proven commitment is the one the operator posted, every trading member co-signed | the run fails |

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

## Fraud drill against it, attempt 1 (run 46266861302, 29 Nov 2026, 13:22 UTC)

`npm run drill` with the local watchtower's round turned off (`SENTINEL=1`), while the GitHub run watched the
mempool (`watch_minutes=12`). The rogue, bonded 1,000 QOR, submits batch 62 with a forged root that moves member-c's
70.08 QOR to itself.

| Step | Height | Transaction |
|---|---|---|
| member-a posts a 1 QOR transfer to member-c | | `D663462CF82710805692000A2D9FF9D63E8A89ADCE53E09C94B03FA1354D8DC5` |
| The rogue submits forged batch 62 | 10,971,279 | `0EA5B3AD0F0D5F32631F3A86815DB590FCF0C1ED69392BC9A3DF889201AF89A4` |
| **watchtower-ci, on GitHub's runner, sees it in the mempool and finds it wrong 282 ms later** | | its challenge refused by the node at `CheckTx`: out of gas (below) |
| Upheld challenge by `qor1ratyegj6…9vw`, a network watcher we do not run (the same one as in drill 1) | 10,971,280 | `D29A5CCD41BDB32E…` (not ours, so not in the hybrid-signature check) |
| The operator resubmits the honest batch 62 | | `24FC0B95441AE939D1B79764FEDAF14C463A825856C31D75E32CBE9C00379779` |

```
13:21:17 watching the mempool for setoff-1 batches for 12 min
13:22:20 mempool: MsgSubmitBatch for setoff-1 batch 62
13:22:20 MEMPOOL batch 62 WRONG (d39adc5f54b6… vs ac567e35ff20…), challenging 282 ms after seeing it
13:22:22 challenge batch 62 not accepted (another challenger may have won the race): Broadcasting transaction failed with code 11 (codespace: sdk). Log: out of gas in location: txSize; gasWanted: 1500000, gasUsed: 2369494: out of gas
13:23:10 mempool: MsgSubmitBatch for setoff-1 batch 62
13:23:10 mempool batch 62 honest (234 ms)
```

**What it found in our code.** The verdict was right and fast; the transaction was not. Every fixed-fee challenge path
(`fleet.ts`, `sentinel.ts`, this one) used a flat 1.5M gas, set when `setoff-1`'s batches were small. Batch 62 holds
50 entries, sealed posts of about 5 KB among them, and its fraud proof is 227 KB: the chain charges 10 gas per byte
before executing anything, so the challenge ran out of gas at `txSize`. The fee is now sized from the proof
(`challengeFee` in `ops/src/chain.ts`: 3M + 15 gas per byte), and the watch mode also judges new batches from the
consensus websocket.

## Fraud drill against it, attempt 2, with the fix (run 46268949381, 29 Nov 2026, 13:46 UTC)

Same drill; the rogue re-bonded 1,000 QOR from the funding account (`EA3C4F5E135162ED059331838A160BF2AABB3EFC2BD354A3BF88725B18B5FCF9`)
and forged batch 65 (74.89 QOR of member-c's to itself).

| Step | Height (block time) | Transaction |
|---|---|---|
| member-a posts a 1 QOR transfer to member-c | | `3B5D6EC30C51E23ACE6A88DC1FA6C768FD6F991C3549694F8BCFCE149F87FA18` |
| The rogue submits forged batch 65 | 10,972,249 (13:46:01.85) | `2991A1D46A368A6B27ABFCA6AD839B4056EA9A63EB7C5745C53E9EE0FD5037B9` |
| Upheld challenge by `qor1ua2dl0nu…dj5`, a network watcher we do not run | 10,972,250 (13:46:03.33) | `B1563039BB490524…` (not ours, so not in the hybrid-signature check) |
| **watchtower-ci's own challenge, from GitHub's runner, on chain**: found wrong 267 ms after it saw the batch, included one block after the winner and refused (`batch 65 is rejected`) | 10,972,251 (13:46:04.77) | `E3F80784D7F4B9B189A348EAA6A0A1FB044ED3CC2485B18E1D3785F01A9FFDDA` |
| The operator resubmits the honest batch 65 | | `232DB396751D6DE956EA0A0B5422815C505CAED97AB352202D704E87BFFA46C2` |

```
13:45:21 watching the mempool and new blocks for setoff-1 batches for 10 min
13:46:02 mempool: MsgSubmitBatch for setoff-1 batch 65
13:46:02 MEMPOOL batch 65 WRONG (63c16604df88… vs eea44c673438…), challenging 267 ms after seeing it
13:46:08 challenge batch 65 not accepted (another challenger may have won the race): transaction failed in module "rdk" with code 9: failed to execute message; message index: 0: batch 65 is rejected: batch already finalized (tx E3F80784D7F4B9B189A348EAA6A0A1FB044ED3CC2485B18E1D3785F01
13:46:52 mempool: MsgSubmitBatch for setoff-1 batch 65
13:46:53 mempool batch 65: honest (293 ms)
```

**What this shows, and what it does not.** A watchtower on machines we do not run, with a key nothing else holds,
found the forged batch on its own from public data and put its own fraud proof on chain within three seconds of the
forgery. It did not win the race: a runner polling the public RPC over the internet saw the batch about when its
block committed, and the network watchers that react to committed blocks were one block (1.4 s) ahead. Had they not
been there, its proof was the one in block 10,972,251, and the challenge window is 3,600 s, so a 30-minute schedule is
enough when nobody else is watching. Its value is that it does not depend on our machine; speed is the job of the
mempool sentinel next to the sequencer.

## The race path, and a drill it could not run (29 Nov 2026, 17:24 UTC)

Since drill 2, watch mode uses the race path of the fleet watcher ([fleet-races.md](fleet-races.md)) with its one
key: for a wrong batch in the mempool, a challenge priced one uqor of fee below the batch (the chain orders a block by
gas price, so it lands right after the batch, in the batch's block), and the next transaction in its sequence, at
1 uqor/gas, signed at once and broadcast the moment the batch's block is committed (NewBlock over the websocket).
Broadcasts bypass the 2-requests-a-second spacing of the CI runs and go over an open websocket as well as HTTP. With the
fleet watcher of our machine pausing its challenges on setoff-1 (`~/.config/setoff/fleet-stand-down`), a drill for it is
`npm run fleet:drill -- 1 --ci`: it dispatches this workflow in watch mode under `cycle.lock` and forges only once the
run is watching.

The first such drill did not happen: GitHub refused to start the dispatched run 46289452340 ("The job was not started
because recent account payments have failed or your spending limit needs to be increased"), and the CI runs of the same
minutes failed the same way, so the drill was stopped before anything was forged (the rogue's bond was posted and is
still there). Until the organization's Actions billing is fixed, this watchtower is not running at all, scheduled or
dispatched; the drill is ready to run again as soon as it is.

## Limits

- GitHub runs scheduled workflows late under load (this repository's 6-hourly `verify-testnet` has started up to 80
  minutes after its slot), so "every 30 minutes" is a target, not a guarantee; the 3,600 s challenge window allows
  several missed slots. A forced run is `gh workflow run watchtower.yml` (optionally `-f watch_minutes=N`).
- The secret is held by GitHub and by whoever administers the repository; it is a separate key on separate
  infrastructure, not a separate organization.
- No epoch key, so it cannot check a confidential statement against its obligations (members and the court's
  watchtowers do, and the netting proof covers outsiders, T14); it has court v10's fourth seat but attests no payments
  yet.
- Each run costs about 2 minutes of Actions time; at 96 runs a day that is the main cost of keeping it on.

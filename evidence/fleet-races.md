# Fleet races: who challenges a wrong batch first

`ops/src/fleet.ts watch` judges every `MsgSubmitBatch` of every optimistic rollup on qorechain-diana from the mempool.
Judging was already fast (8–65 ms with a warm cache); it lost races anyway. This file is what was wrong, what the chain
actually does, and the drills since the fix. Every drill forges a batch on **our own rollup, setoff-1**, with our own
second bonded submitter (the rogue, `ops/src/drill.ts` via `ops/src/race-drill.ts`); nothing is sent to another team's
rollup. The other watchers in the tables are watchers on the network we do not run.

## Why it lost (drills of 29 Nov, 13:22 and 13:46 UTC)

| Drill | Batch block | Our fleet challenge | Winner |
|---|---|---|---|
| batch 62 | 10,971,279 | judged wrong in 71 ms, refused by the node at `CheckTx`: out of gas at `txSize` (flat 1.5M gas for a 227 KB proof) | another watcher, block 10,971,280 |
| batch 65 | 10,972,249 | judged wrong in 38 ms; **included in the batch's own block but ordered before it**, so it failed with `batch not found` (`26BBF6C9…`, 0.2 uqor/gas; the batch paid 0.15) | another watcher, block 10,972,250 (`B1563039…`) |

The out-of-gas was fixed the same day (`challengeFee` sized from the proof). The second one is the ordering question.

## How the chain orders a block (`npm run race:probe`, `evidence/race-probe.json`)

Two keys of ours (`qor1e32n…` and `qor1w7rg…`, the higher address) send each other 1 uqor in the same block, in a
chosen order and at chosen prices (block heights in the JSON):

| Sent first | Sent ~150 ms later | First in the block |
|---|---|---|
| higher address, 0.12 uqor/gas | lower address, 0.5 | the later one (price beats arrival) |
| higher address, 0.15 | lower address, 0.1500004 | the later one (a difference of 4e-7 counts) |
| higher address, 0.15 | lower address, 0.9 | the later one (not an integer priority) |
| lower address, 0.15 | higher address, 0.15 | the later one (equal price: higher sender first) |
| higher address, 0.15 | lower address, 0.15 | the first one (equal price: higher sender first) |
| lower address, 0.12 | higher address, 0.5 | the later one |

So a block is ordered by **gas price (fee / gas, exactly), highest first, ties by the higher sender address**, not by
arrival. The blocks of the earlier drills agree: in 10,972,250 and 10,972,251 the equal-price challenges are in
descending sender order and watchtower-ci's, priced 0.15000000 against 0.15000012, comes last. The node's minimum gas
price is 0.1 uqor. Our challenge of batch 65 paid more than the batch, so the proposer put it first and it ran before
the batch existed.

## The race path (`ops/src/race.ts`)

Two keys with their own seeds, `watchtower-fleet` (`qor1e32naykmteye0ce4qdvvru39u6x5z3ae266sg3`) and
`watchtower-fleet-2` (`qor1w7rg6uejyxsejseslpwrde22mxmqvsm2phvcjk`), used by nothing else, so their account number and
sequence are cached and a transaction is hybrid-signed (secp256k1 + ML-DSA-87) offline. For a batch judged wrong in the
mempool:

1. **same block**: at once, a challenge from `watchtower-fleet` priced one uqor of fee below the batch's own price (and
   at least 0.1). The proposer orders it right after the batch, so it executes against it in the same block;
2. **next block**: at the same moment, a challenge from `watchtower-fleet-2` at 1 uqor/gas (the other watchers pay about
   0.15) is signed and held, and broadcast the instant a NewBlock event (consensus websocket) shows the batch committed,
   unless the same-block one already won there. It would be ordered first in the next block.

Broadcasts go to every RPC in `FLEET_RPCS` (the public one by default; it is the only one reachable) over an open
websocket and over HTTP at once; the first accepted answer wins. A batch the mempool read missed is judged from the
NewBlock event and gets the next-block challenge directly. Only batches the chain's own fraud rule
(`checkQledgerFraud`) finds wrong are challenged.

## Races since the fix

Drills under `~/.config/setoff/cycle.lock`; detection = from reading the batch in the mempool to the verdict.

| # | setoff-1 batch | Forged batch (block) | Detection | Our challenges | Winner (block, index) | Our latency after the batch commits |
|---|---|---|---|---|---|---|
| 1 | 73 | `BD6009F3…` (10,979,683) | 45 ms | both broadcasts answered with an HTML page by the CDN in front of the RPC, not accepted (`3E8D5CAA…` at 0.1500004, `3AD66551…` at 1.0) | another watcher, `50249C57…` (10,979,684, 1) | none |
| 2 | 75 | `5DDD2FB4…` (10,980,006) | 394 ms | same-block `C85E6679…` at 0.1500013 (batch 0.1500013) | **us**, `C85E66792DE9663CA3EFF1E6BB3D1B2FC47DE74B5D31FF43E3B4781A49B7C7B3` (10,980,006, index 1, right after the batch), 500 QOR reward | 0 blocks |
| 3 | 76 | `6B585A90…` (10,980,106) | 28 ms | same-block `F4C2189D…` at 0.1500020 (batch 0.1500021) | **us**, `F4C2189D71D002C999392BCC8698DF0E27105B3EE818168C1ACF1F520076DFC1` (10,980,106, index 1), 500 QOR | 0 blocks |
| 4 | 77 | `1669BAE7…` (10,980,212) | 58 ms | same-block `24CC498D…` at 0.1500010 (batch 0.1500010) | **us**, `24CC498DDBF17FDB828F58852B9CB8B241F8AC42BF3FBE04E4E10CCEC493D43E` (10,980,212, index 1), 500 QOR | 0 blocks |

After race 1 the broadcasts also go over a websocket kept open per RPC (and the HTTP one is retried when the answer is
not JSON-RPC); races 2–4 ran on that code. In each, our challenge is the transaction right after the forged batch in
the batch's own block, so no watcher reacting to the committed block can be ahead of it: in 10,980,007 and 10,980,213
one and two other watchers' challenges were refused (`batch already finalized` as rejected). The held next-block
challenges were never needed and never sent. After each race the operator resubmitted the honest batch
(`27376D5C…`, `98B15D5F…`, `61358AA0…`, `0E14DB8C…`), which the fleet judged honest.

What this does not show: a forger that pays a high gas price pushes our same-block challenge to the next block, where
the held one at 1 uqor/gas still goes first unless another watcher pays more; and every drill is on our own rollup, so
"any team's rollup" is the same code path, judged from the same mempool, not a race we have run there.

## watchtower-ci's turn (not run yet)

The same race path runs in [watchtower-ci](watchtower-ci.md)'s watch mode, with its own key on GitHub's runners. A drill
it should win is `npm run fleet:drill -- 1 --ci` with `setoff-1` listed in `~/.config/setoff/fleet-stand-down` (the
fleet watcher then only judges and logs setoff-1's batches). On 29 Nov at 17:24 UTC GitHub refused to start the
dispatched run (46289452340: Actions spending limit or a failed payment), so the drill was stopped before any batch was
forged. No result yet.

## Coverage

- **VMs.** The 21 rollups on the chain: 17 active optimistic `qledger-v1` rollups (all watched), 4 zk rollups (one
  active), whose batches are verified by their proof at submission and cannot be challenged. An optimistic rollup with
  no chain-executed VM would be judged by the chain's canonical transition root rule, and challenged only if its own
  recent batches all follow that rule (otherwise it publishes its own VM's roots, which is not fraud); there is none
  today. New rollups are picked up every 10 minutes.
- **History.** Every 10 minutes, every batch of every watched rollup still inside its challenge window is re-executed
  from the cache; a wrong one is challenged at once. First scans: 22 and 20 batches in their windows, 0 wrong.
  [fleet-audit.md](fleet-audit.md) re-executes every batch the chain still holds: 2,731 of 2,731 reproduced.
- **Anchor equivocation.** Every anchored `MsgSubmitBatch` in a committed block whose ML-DSA-87 anchor verifies under the
  rollup creator's registered key is kept (`~/.config/setoff/fleet-anchors.json`), and each rollup's anchors on chain are
  compared with it every 10 minutes. Two valid anchors over different roots for the same batch index, with no fraud
  rollback of that rollup in between, are recorded as an equivocation (`~/.config/setoff/fleet-equivocations.jsonl`);
  one after a rollback is recorded as re-anchored. None so far.

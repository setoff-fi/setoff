# Every qledger-v1 rollup on qorechain-diana, re-executed by the Setoff watchtower

`npm run fleet -- audit` (2026-11-29T15:56 UTC): the public inbox of each active qledger-v1 rollup is fetched, checked against the chain's inbox accumulator, and every batch the chain still holds is re-executed from it; the state root must equal the one the batch published. Read-only: nothing is sent.

**2731 of 2731 batches reproduced** across the rollups below.

| Rollup | Inbox entries | Batches | Result |
|---|---|---|---|
| `augury-oracle` | 249 | 0 | 0 reproduced |
| `exit-kit-diana` | 2 | 2 | 2 reproduced |
| `lazarus-1` | 2706 | 18 | 18 reproduced |
| `ledgerpump` | 28 | 5 | 5 reproduced |
| `qday-w4-zvtdw` | 8 | 1 | 1 reproduced |
| `quill-ledger-1` | 15 | 3 | 3 reproduced |
| `rdk-v328-e2e-mwd5v89d` | 18 | 7 | 7 reproduced |
| `sdiqt-1` | 109 | 23 | 23 reproduced |
| `sealed-scouts-1` | 26445 | 2388 | 2388 reproduced |
| `setoff-1` | 1258 | 71 | 71 reproduced |
| `skyproof-1` | 257 | 40 | 40 reproduced |
| `tree-rings` | 131 | 14 | 14 reproduced |
| `veil-pay-1` | 21 | 8 | 8 reproduced |
| `veilbooks-rail` | 4 | 2 | 2 reproduced |
| `vigil-1` | 52 | 37 | 37 reproduced |
| `vigil-pay-1` | 65 | 57 | 57 reproduced |
| `wicketgate-pay` | 141 | 55 | 55 reproduced (1 posts wrapped in other messages, read by the second reader) |

Not re-executed: `cloister-dev-1` (stopped, zk, no chain-executed VM), `cloister-dev-2` (stopped, zk, no chain-executed VM), `cloister-dev-3` (stopped, zk, no chain-executed VM), `cloister-dev-5` (active, zk, no chain-executed VM). A zk rollup's batches are verified by their proof when submitted, so there is nothing to challenge; an optimistic rollup without a chain-executed VM is judged by the chain's canonical transition root rule in `fleet.ts watch`.

This audit is a one-off replay. The live watcher (`npm run fleet -- watch`) judges every new batch from the mempool, re-executes every batch still in its challenge window every 10 minutes and checks anchors for equivocation; its races are in [fleet-races.md](fleet-races.md).

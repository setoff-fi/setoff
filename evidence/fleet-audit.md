# Every qledger-v1 rollup on qorechain-diana, re-executed by the Setoff watchtower

`npm run fleet -- audit` (2026-11-28T20:01 UTC): the public inbox of each active qledger-v1 rollup is fetched, checked against the chain's inbox accumulator, and every batch the chain still holds is re-executed from it; the state root must equal the one the batch published. Read-only: nothing is sent.

**2263 of 2263 batches reproduced** across the rollups below.

| Rollup | Inbox entries | Batches | Result |
|---|---|---|---|
| `augury-oracle` | 249 | 0 | 0 reproduced |
| `exit-kit-diana` | 2 | 2 | 2 reproduced |
| `lazarus-1` | 1731 | 2 | 2 reproduced |
| `ledgerpump` | 28 | 5 | 5 reproduced |
| `qday-w4-zvtdw` | 8 | 1 | 1 reproduced |
| `quill-ledger-1` | 15 | 3 | 3 reproduced |
| `rdk-v328-e2e-mwd5v89d` | 18 | 7 | 7 reproduced |
| `sdiqt-1` | 109 | 23 | 23 reproduced |
| `sealed-scouts-1` | 21858 | 2015 | 2015 reproduced |
| `setoff-1` | 310 | 28 | 28 reproduced |
| `skyproof-1` | 174 | 26 | 26 reproduced |
| `tree-rings` | 131 | 14 | 14 reproduced |
| `veil-pay-1` | 21 | 8 | 8 reproduced |
| `veilbooks-rail` | 4 | 2 | 2 reproduced |
| `vigil-1` | 52 | 37 | 37 reproduced |
| `vigil-pay-1` | 54 | 49 | 49 reproduced |
| `wicketgate-pay` | 127 | 41 | 41 reproduced (1 posts wrapped in other messages, read by the second reader) |

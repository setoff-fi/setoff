# Statement drill and equivocation slash (epoch 2, 28 Nov 2026)

What only members can check: whether the operator's statement matches the sealed obligations.

## The epoch

| Step | Transaction |
|---|---|
| `EPOCH_OPEN 2` (members a, b, c; watchtower and observer as non-trading members) | `AC5AB70B251FA637AF724211FFEA4E029591D1D9D2116854692E74E9FBC90305` |
| Epoch keys → a, b, c, watchtower, observer | `BD8841E9…`, `8BBE85D0…`, `8546725B…`, `F52DB013…`, `CCBE9CED…` |
| Sealed: a owes b 9 QOR "FX forward" | `9C95B32714F5687D021E8640B73E2146C48FFC1DE559690E9049EDEA76D35849` |
| Sealed: b owes c 14 QOR "Securities lending fee" | `FDA851DD00C792C2491291203165AC4BFABD134AEC61C13968A5F4600F6980EE` |
| Sealed: c owes a 4 QOR "Collateral fee" | `262C642C188A96F29F798585019ECC2FC5C9F43D98277ADC29F7B1B469826EF1` |
| Sealed: a owes c 2.5 QOR "Invoice 1203" | `59A80397CD13BD6A8FE0ED00FE7AE5E2E64ECBF8FC5B54B73BFDA406257422E3` |

Correct plan: b → c 5 QOR, a → c 7.5 QOR.

## A false statement is refused

| Step | Transaction |
|---|---|
| The operator publishes a statement that makes b owe c **10** QOR instead of 5 (`npm run epoch -- close --lie`) | `034283A28DDCDCC0F766E77359CE8F1D91D98A5BB2655FCECCFC30C9B99F7F99` |
| member-a, member-b and member-c each recompute the statement from the sealed obligations and **refuse to co-sign** (no transaction) | — |
| The watchtower posts a signed `ALERT` (code 1, statement does not match the obligations) | `356B0918D2F68D0A333D1F5F979E56F09ED63D3C0FF79BEBC6D0C3F811041D39` |

## The honest statement, and the equivocation

| Step | Transaction |
|---|---|
| The operator publishes the correct statement | `9938E1B22DC4F70DC5850E7C0E4F8AB407066C0E16ADD02127627B2691274EBA` |
| member-a co-signs it | `6136DD6F4B2F54F20093C6D47F70C40460B6186462CAB86846B9BF0A5DD82FE4` |
| member-b co-signs it | `B797ACB7C5510E50B59D64BA59EED0456E157668704BC8EE96695892833D4CC7` |
| member-c co-signs it | `F32A74279A52A6B76C6DEA522BEBBDB05E79CECB9BC678E69EBBE60952800F95` |
| The watchtower posts a signed `ALERT` (code 2, equivocation: two different statements for epoch 2) | `DB6DF923DFE0E7D7404C3407B76776338FD13F88AA31F8FEAEE0FAB4F322667B` |
| member-a pays its 7.5 QOR (qledger transfer) | `3D53CB91B3DBAB51253B803DD11EF5CCBE371B7EF50B98F8D3D5ECD80F792893` |
| Batch 3 (18 entries) | `5964557ED420CC57E71806CBF7F5D9DBED4D8EF80C2378163E6229836F89AC24` |

member-b does **not** pay its 5 QOR: that default is settled by the court (see `court.md`).

## The operator's bond is slashed on the EVM lane

ClearingCourt `0xa0d0254976df3a71cd7b169b0719b157826b6366` (see `court.md`).

| Step | Transaction |
|---|---|
| Operator bond funded: 300 QOR | `0xaa6a6416ff64a46ea34a76cbc2923f49a534fe1592d7fc15e798946eac56b763` |
| `slashEquivocation(statementA, sigA, statementB, sigB)`: both statements for chain `qorechain-diana`, rollup `setoff-1`, epoch 2, different SHA-256, both ML-DSA-87 signatures checked with `pqcVerify` against the operator's key from `pqcKeyStatus`. The whole 300 QOR bond goes to the reporter. 456,284 gas. | `0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3` |

Only hashes and the operator's own signed statements reach the contract; no obligation is revealed.

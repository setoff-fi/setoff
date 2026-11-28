# Live red-team replay (2026-11-28T18:01 UTC)

`npm run redteam` in `ops/`. Every attack is an `eth_call` against the **deployed** ClearingCourt v4 `0xCed7212d62f89582f2C13C8cc0c0C8c0EB19a5Ab` and AnchorVerifier `0xfeb1da6d66e5298eb188034341a0d051b4e19988` on qorechain-diana, built from real setoff-1 data (epoch statements, the operator's signatures, the watchtowers' posted attestations, the members' registered keys). Nothing is broadcast. Each attack has an honest control on the same data that must be accepted, so a refusal comes from the rule under test. Synthetic statements use epochs ≥ 9000 and are never posted. The scheduled CI job `verify-testnet` re-runs it every 6 hours.

**25 passed, 0 failed, 0 skipped.**

## Claims and locks

| Attack | Expected | Observed | Honest control | Control | Result |
|---|---|---|---|---|---|
| Statement signed by a member instead of the operator | `BadOperatorSignature` | `BadOperatorSignature` | same claim with the operator's real signature and the debtor's co-signature for this court | accepted | PASS |
| Debtor's co-signature made for another court (v3) | `BadCosignature` | `BadCosignature` | same claim with the operator's real signature and the debtor's co-signature for this court | accepted | PASS |
| Legacy co-signature (no court address) | `BadCosignature` | `BadCosignature` | same claim with the operator's real signature and the debtor's co-signature for this court | accepted | PASS |
| Co-signature by another member than the debtor | `BadCosignature` | `BadCosignature` | same claim with the operator's real signature and the debtor's co-signature for this court | accepted | PASS |
| Co-signature made with the debtor's secp256k1 key (a stolen classical key) | `BadSignatureLength` | `BadSignatureLength` | same claim with the operator's real signature and the debtor's co-signature for this court | accepted | PASS |
| Payment index outside the plan | `IndexOutOfRange` | `IndexOutOfRange` | same claim with the operator's real signature and the debtor's co-signature for this court | accepted | PASS |
| Claim before settleBy | `TooEarly` | `TooEarly` | same synthetic statement with settleBy one minute ago | accepted | PASS |
| Claim after the 24 h claim window | `ClaimWindowClosed` | `ClaimWindowClosed` | same synthetic statement with settleBy one minute ago | accepted | PASS |
| Statement for another rollup | `WrongRollup` | `WrongRollup` | same synthetic statement with settleBy one minute ago | accepted | PASS |
| Statement for another chain (mainnet id) | `WrongChain` | `WrongChain` | same synthetic statement with settleBy one minute ago | accepted | PASS |
| Lock the debtor's margin with a co-signature for another court | `BadCosignature` | `BadCosignature` | lock with the co-signature for this court | accepted | PASS |

## Disproofs (watchtower quorum)

| Attack | Expected | Observed | Honest control | Control | Result |
|---|---|---|---|---|---|
| One watchtower alone (quorum is 2) | `QuorumNotMet` | `QuorumNotMet` | not replayable under a state override (no precompiles); covered by contracts/test/Quorum.t.sol | — | PASS |
| An attester that is not a watchtower (member-b signs the attestation) | `NotWatchtower` | `NotWatchtower` | not replayable under a state override (no precompiles); covered by contracts/test/Quorum.t.sol | — | PASS |
| Attestation for another payment of the statement | `AttestationMismatch` | `AttestationMismatch` | not replayable under a state override (no precompiles); covered by contracts/test/Quorum.t.sol | — | PASS |
| Disproof of a claim that is not open (no override) | `ClaimNotOpen` | `ClaimNotOpen` | — | — | PASS |

## Margin and bond

| Attack | Expected | Observed | Honest control | Control | Result |
|---|---|---|---|---|---|
| Member-a's margin withdrawal signed with member-b's ML-DSA-87 key | `BadMemberSignature` | `BadMemberSignature` | member-a's own ML-DSA-87 signature with the current nonce | accepted | PASS |
| Withdrawal replayed with a stale or future nonce | `BadNonce` | `BadNonce` | member-a's own ML-DSA-87 signature with the current nonce | accepted | PASS |
| Withdrawal signed with member-a's secp256k1 key | `BadSignatureLength` | `BadSignatureLength` | member-a's own ML-DSA-87 signature with the current nonce | accepted | PASS |
| Operator bond withdrawal signed by a watchtower | `BadOperatorSignature` | `BadOperatorSignature` | signed by the operator | accepted | PASS |

## Equivocation

| Attack | Expected | Observed | Honest control | Control | Result |
|---|---|---|---|---|---|
| The same statement submitted twice | `NotEquivocation` | `NotEquivocation` | — | — | PASS |
| Two statements of different epochs (4 and 5) | `NotEquivocation` | `NotEquivocation` | — | — | PASS |
| A second epoch-5 statement whose signature is not the operator's | `BadOperatorSignature` | `BadOperatorSignature` | — | — | PASS |

## AnchorVerifier

| Attack | Expected | Observed | Honest control | Control | Result |
|---|---|---|---|---|---|
| Anchor 0 with one state-root byte flipped | `false` | `false` | the real anchor | accepted | PASS |
| Anchor signed by another registered key (a watchtower), not the rollup creator | `false` | `false` | the real anchor | accepted | PASS |
| Recording anchor 0 a second time | `AlreadyRecorded` | `AlreadyRecorded` | — | — | PASS |

The same rules are covered by the Foundry suite (`contracts/test`) against mock precompiles; this replay shows them holding against the real `pqcVerify` / `pqcKeyStatus` on testnet. Attacks that actually happened on chain are in [`statement-drill.md`](statement-drill.md), [`court.md`](court.md), [`fraud-drill-3.md`](fraud-drill-3.md) and [`qday-twin.md`](qday-twin.md).

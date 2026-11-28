# Setoff threat model

Scope: the `setoff-1` rollup on `qorechain-diana`, the operator, members, watchtower and observer, the
`ClearingCourt` on the EVM lane and the relayer that submits to it. Byte formats: [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Assets

1. **Members' QOR** on the rollup ledger and their margin in the court.
2. **Confidentiality of obligations**: who owes whom, how much, why, and how often.
3. **Correctness of the net**: each member pays and receives exactly what its obligations imply.
4. **Availability**: members can always settle and withdraw.

## Adversaries

| # | Adversary | Can |
|---|---|---|
| A1 | Outside observer, incl. a future quantum computer | read everything public, forever; break secp256k1 and X25519 |
| A2 | Dishonest operator | order posts, publish statements, refuse to relay, sign anything with its own keys |
| A3 | Dishonest submitter | post batches with any roots |
| A4 | Dishonest member | refuse to pay, post garbage, collude with the operator |
| A5 | Removed member | keep every key it ever had |
| A6 | Relayer | submit, reorder or withhold court transactions |
| A7 | Stolen classical key | sign anything with a member's secp256k1 key |

## Threats and what stops them

| Threat | Stopped by | Shown on testnet |
|---|---|---|
| **T1** A1 reads obligations from the chain | Obligations are sealed under a 256-bit epoch key; the key is sealed to each member with ML-KEM-1024 (QoreSeal `mlkem` mode: no X25519, so no harvest-now-decrypt-later through the classical part). The operator relays every post, so the poster is always the operator. | `npm run verify` part 1: no obligation readable without a key ([member-removal](evidence/member-removal.md), [epoch 1](evidence/epoch-1.md)) |
| **T2** A1 forges an obligation, a statement or a co-signature | Every one is ML-DSA-87 (FIPS 204) over domain-separated bytes, checked against the signer's **registered** L1 key with proof of possession | `verify` part 2; forged obligation rejected in `core` tests |
| **T3** A3 publishes a wrong batch (theft) | `qledger-v1` fraud proofs: anyone re-executes the public inbox; the chain rejects the batch, rolls back the inbox and slashes the submitter | [fraud drill 1](evidence/fraud-drill-1.md): 25.5 QOR theft rejected in the next block, bond slashed |
| **T4** A2 publishes a statement that misstates the obligations | Members co-sign only a statement equal to the one they recompute; the watchtower posts a signed ALERT. A statement nobody co-signed cannot be claimed in the court. | [statement drill](evidence/statement-drill.md): all three refused, ALERT posted |
| **T5** A2 publishes two statements for one epoch | `ClearingCourt.slashEquivocation` takes the operator's whole bond | [statement drill](evidence/statement-drill.md): 300 QOR slashed with real `pqcVerify` |
| **T6** A4 does not pay its net | Creditor claims with the operator's statement + the debtor's co-signature; paid from the debtor's margin after the dispute window | [court](evidence/court.md) (epoch 2: member-b's unpaid 5 QOR) |
| **T7** A creditor claims a payment that was made | The debtor (or anyone) disproves with PAID attestations from a quorum of watchtowers (2 of 2 here); the dispute window (4,200 s) is longer than the challenge window (3,600 s), so the payment is final in time | [court](evidence/court.md) (epoch 2: claim against member-a disproved) |
| **T8** A5 reads later epochs | A fresh random epoch key per membership change, sealed only to current members | [member removal](evidence/member-removal.md) |
| **T9** A2 replays or reuses obligations | `(debtor, seq)` unique per epoch; obligations bind chain id, rollup id and epoch; posts after the statement do not count | `core` tests |
| **T10** A6 moves margin or bond | The court authorizes only ML-DSA-87 signatures (`requestWithdrawal`, `requestBondWithdrawal` with nonces); payouts go only to the member's or operator's own address; the relayer's EVM window is scoped to the court | contract tests; [court](evidence/court.md) |
| **T11** A7 (stolen ECDSA key) | Native transactions are hybrid-signed (secp256k1 + ML-DSA-87); the court and every Setoff message check only ML-DSA-87; settlement transfers are ML-DSA-44 | by construction |
| **T12** Inactive precompile returns empty data | `Pqc.sol` fails closed on empty or short return data; keys must be registered, ML-DSA-87, 2,592 bytes, possession proven | contract tests (`Pqc.t.sol`) |
| **T13** Settlement receipt forged | `verifySettlementReceipt` re-reads every field from chain state; a tampered receipt fails | [`evidence/receipts/`](evidence/receipts) (`.tampered.json`) |

## Residual risks

See [`LIMITS.md`](LIMITS.md). The main ones: the operator sees all obligations; payment attestations are trusted
once a quorum of watchtowers signs them; the operator can censor an obligation (members notice, but cannot force inclusion of a
sealed post); one operator and one watchtower in this deployment.

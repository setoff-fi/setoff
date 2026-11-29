# Setoff threat model

Scope: the `setoff-1` rollup on `qorechain-diana`, the operator, members, watchtowers and observer, the live
`ClearingCourtV10` (court v10, `clearingCourt` in the deployments file) with the `NettingVerifierV5`, `DebtorSignatures` and `MemberKeys` it reads on the EVM lane (earlier courts and verifiers: [History](docs/HISTORY.md)) and the relayer that submits to them. Byte formats: [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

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
| **T1** A1 reads obligations from the chain | Obligations are sealed under a 256-bit epoch key; the key is sealed to each member with ML-KEM-1024 (QoreSeal `mlkem` mode, sealed to the key each member registered in the chain's KEM registry; since epoch 19 in QoreSeal's hybrid mode, ML-KEM-1024 + X25519, for every member that published an ML-DSA-87-signed seal card binding its X25519 key to its registered ML-KEM key (§3.11): the epoch key stays safe if either primitive holds; earlier epochs used ML-KEM-1024 alone). The operator relays every post, so the poster is always the operator. | `npm run verify` part 1: no obligation readable without a key ([member-removal](evidence/member-removal.md), [epoch 1](evidence/epoch-1.md)) |
| **T2** A1 forges an obligation, a statement or a co-signature | Every one is ML-DSA-87 (FIPS 204) over domain-separated bytes, checked against the signer's **registered** L1 key with proof of possession | `verify` part 2; a tampered obligation rejected in [`core/test/core.test.ts`](core/test/core.test.ts) |
| **T3** A3 publishes a wrong batch (theft) | `qledger-v1` fraud proofs: anyone re-executes the public inbox; the chain rejects the batch, rolls back the inbox and slashes the submitter | [fraud drill 1](evidence/fraud-drill-1.md): 25.5 QOR theft rejected in the next block, bond slashed |
| **T4** A2 publishes a statement that misstates the obligations | Members co-sign only a statement equal to the one they recompute; the watchtower posts a signed ALERT. A statement nobody co-signed cannot be claimed in the court. For a confidential epoch, outsiders also get an on-chain check: see T14. | [statement drill](evidence/statement-drill.md): all three refused, ALERT posted |
| **T5** A2 publishes two statements for one epoch | `ClearingCourt.slashEquivocation` slashes the operator's bond (courts v4 and v5: 10% to the reporter, 90% burned, so self-reporting does not pay; v5 slashes an epoch once) | [statement drill](evidence/statement-drill.md): 300 QOR slashed with real `pqcVerify` (v2); [court](evidence/court.md): epoch 17 on v5, 30 QOR to the reporter, 270 burned |
| **T6** A4 does not pay its net | Creditor claims with the operator's statement + the debtor's co-signature; paid from the debtor's margin after the dispute window | [court](evidence/court.md) (epoch 2: member-b's unpaid 5 QOR) |
| **T7** A creditor claims a payment that was made | The debtor (or anyone) disproves with PAID attestations from a quorum of watchtowers (2 of 4 in court v10, 2 of 3 in courts v5 to v9; earlier sets in [History](docs/HISTORY.md#watchtower-sets-court-by-court)); the dispute window (4,200 s) is longer than the challenge window (3,600 s), so the payment is final in time | [court](evidence/court.md) (epoch 2: claim against member-a disproved) |
| **T8** A5 reads later epochs | A fresh random epoch key per membership change, sealed only to current members | [member removal](evidence/member-removal.md) |
| **T9** A2 replays or reuses obligations | `(debtor, seq)` unique per epoch; obligations bind chain id, rollup id and epoch; posts after the statement do not count | [`core/test/core.test.ts`](core/test/core.test.ts) (replay tests) |
| **T10** A6 moves margin or bond | The court authorizes only ML-DSA-87 signatures (`requestWithdrawal`, `requestBondWithdrawal` with nonces); payouts go only to the member's or operator's own address; the relayer's EVM window is scoped to the court. Not covered: the relayer's own balance and the QOR it holds in transit (the margins it funds, a watcher's bond between its `MsgSend` and the `bond` call, LIMITS §7, §19) are protected only by its secp256k1 key | contract tests; [court](evidence/court.md) |
| **T11** A7 (stolen ECDSA key) | Native transactions are hybrid-signed (secp256k1 + ML-DSA-87); the court and every Setoff message check only ML-DSA-87; settlement transfers are ML-DSA-44 | [Q-Day twin](evidence/qday-twin.md): a recovered secp256k1 key refused by the court and by the chain |
| **T12** Inactive precompile returns empty data | `Pqc.sol` fails closed on empty or short return data; keys must be registered, ML-DSA-87, 2,592 bytes, possession proven | [`contracts/test/Pqc.t.sol`](contracts/test/Pqc.t.sol) |
| **T13** Settlement receipt forged | `verifySettlementReceipt` re-reads every field from chain state; a tampered receipt fails | [`evidence/receipts/`](evidence/receipts) (`.tampered.json`) |
| **T14** A2 publishes a wrong net plan for a confidential epoch and outsiders cannot tell | **Court v10, `NettingVerifierV5` (from epoch 43):** V4's checks below, plus every obligation's debtor signature over its proven leaf (T17), keys from `MemberKeys` (T16); largest V5 epochs: confidential epochs 43 and 44, 6 trading members, 30 and 24 obligations. **Court v9, `NettingVerifierV4` (epochs 37–42):** a statement is netting proven only with an honest-verifier zero-knowledge STARK (120 distinct queries, 26 bits, salted Merkle leaves, the proof bound to the verifier's chain id and address) that its plan is the netting of the obligations committed by `C`, **and** every listed member's ML-DSA-87 cosign3 over the `C` it recomputed and the member order (so a wrong `C` or a relabelled member list needs every member's signature, audit H-1), and the operator's statement signature; court v9 locks and claims only proven statements. The AIR's capacity is 8 members and 64 obligations (Foundry-tested); the largest epoch proven on chain is epoch 40, a demo epoch: 5 trading members, 36 obligations. Security: ≈ 125 bits classically (the Poseidon commitment `C`); ≈ 83.6 against a quantum adversary as a heuristic, not a proven bound ([derivation](docs/SECURITY.md)). The chain then shows that the netting of the obligations every member attested to is correct; not inclusion; under V4 not the debtors' signatures (members checked them; a RISC Zero receipt for epoch 19 binds `C` to `obligationsHash` off chain, without the debtors' signatures). Not every epoch is proven: from epoch 29 all but 30, 32 and 38 (LIMITS §3); verifiers v1 to v3 and courts v6 to v8: [History](docs/HISTORY.md) | [stark-onchain](evidence/stark-onchain.md): confidential epoch 43 proven on V5 `0x56de493f…6964`, its lock refused before the proof with `NettingNotProven` recorded on chain by RevertProbe `0x66b2b5b2…4ada`; epoch 37 proven `0x5b425ebe…2af2`, its lock refused before the proof `0xa67f7a17…e292` (reverted, no revert data on chain; `NettingNotProven` by `eth_call` replay, [how](evidence/stark-onchain.md#replaying-a-refused-lock)) and accepted after `0x6dbd6b1b…94ba`; epoch 40 proven `0xd07ad708…5c60`; a forged proof with every commitment consistent, signed by everyone, refused `0x4ffb21ec…20c9` (`InvalidProof` on chain; located at the out-of-domain check by the TypeScript and Python verifiers); a one-word tamper refused `0xfb7b003e…a40f`; [stark-netting](evidence/stark-netting.md) |
| **T15** Every watchtower runs on one machine: that machine (or its operator) fails or colludes, and a wrong batch goes unchallenged | A challenger off our machine: `watchtower-ci` runs on GitHub's runners every 30 minutes with its own seed (a GitHub Actions secret, with a local copy on our machine; nothing derived from the shared seed), no operator, member or epoch key. It re-executes every batch from the public inbox, checks every anchor's state root and the latest ML-DSA-87 signatures on chain, every statement signature and every netting proof's member slots, commitment and co-signatures, and challenges a wrong batch (`MsgChallengeBatch`) or posts an equivocation `ALERT` with its own key: fraud proofs need no court seat. It cannot check confidential statements against their obligations or attest payments (no epoch key; court v10 gives it a watchtower seat, but it signs no payment attestations yet); members and the court's watchtowers cover those | [watchtower-ci](evidence/watchtower-ci.md): first run on GitHub posted its own alerts for epochs 2 and 17; in two fraud drills it found the forged batch from the mempool in 282 and 267 ms, and its own challenge `E3F80784…FDDA` landed on chain one block after a network watcher's; workflow [`.github/workflows/watchtower.yml`](.github/workflows/watchtower.yml) |
| **T16** A member, a watchtower or the operator rotates its ML-DSA-87 key (routine hygiene, or a suspected leak) and is locked out of its court by the pin (`KeyChanged`); or an attacker uses a rotation to void what the old key signed, or to take the account over | [`MemberKeys`](contracts/src/MemberKeys.sol) (PROTOCOL §3.14) re-pins per court only with BOTH the **old** key's ML-DSA-87 signature over `SETOFF/v1/rotate \| court \| account \| oldKeyHash \| newKeyHash \| effectiveEpoch` (`pqcVerify`) AND the new key in QoreChain's registry for that account with possession proven (`pqcKeyStatus`, which only the account can set, with `MsgRotatePQCKey` signed by its classical and old ML-DSA-87 keys): a stolen classical key (A7) or a stolen old ML-DSA-87 key alone cannot rotate. It cannot void past signatures: epochs before `effectiveEpoch` keep the old key, `effectiveEpoch` must exceed every epoch noted proven for the court (`noteEpoch`) and the previous rotation's, a statement proven before the rotation keeps the old key, and a key once pinned can never be pinned again (no A→B→A replay; the chain refuses key reuse too). **Enforced by court v10 and `NettingVerifierV5`**, which judge every signature by `MemberKeys.keyHashFor` (courts v4 to v9 keep their own pins and refuse a rotated key with `KeyChanged`; LIMITS §16) | [key-rotation](evidence/key-rotation.md): member-f rotated its key (`401DC717…52B5`), re-pinned for court v10 from epoch 44 (`0x34afe44a…34f8`); epoch 44 proven with the new key (`0x0454c197…8f2d`), the old key refused by DebtorSignatures (`0x3a55404f…430b`) and by the court (`0x424f8534…32ef`, `BadCosignature`), the new key's lock accepted (`0x8bac6d94…72d4`); earlier, a throwaway account rotated K1 → K2 on QoreChain (`D0D85CCD…EFE4`), the re-pin signed by K2 refused with `BadOldKeySignature` (`0xf9e427f1…4cc0`), signed by K1 accepted from epoch 37 (`0x2cb38da5…ce76`), its replay refused with `OldKeyMismatch` (`0xf8620d8d…068a`); [`contracts/test/MemberKeys.t.sol`](contracts/test/MemberKeys.t.sol), [`core/test/rotate.test.ts`](core/test/rotate.test.ts) |
| **T17** The operator nets an obligation its debtor never signed (a fabricated debt, a signed one counted twice, or a signed one with another amount or creditor), or the court enforces it | **Court v10, `NettingVerifierV5` (from epoch 43):** the debtor of a v2 obligation signs, with ML-DSA-87, its **leaf** `L = hades(v, x, 0)[0]` (PROTOCOL §3.2: `v` its packed amount and parties, `x` a hash of its whole body and a blind from the epoch key). The STARK proves, for every obligation slot netted, its `L` and its debtor as public inputs; `DebtorSignatures.attestLeaves` checks each debtor's signature over `L` with `pqcVerify` under the key `MemberKeys` assigns for the epoch, and `proveStaged` refuses a slot without that debtor's attestation (`MissingDebtorSignature`), under a rotated-out key (`DebtorKeyRotated`), or a leaf used twice (`DuplicateLeaf`). Changing amount or creditor changes `L` (Poseidon binding, the same ≈ 125-bit bound as `C`). Revealed: each slot's debtor | [stark-onchain](evidence/stark-onchain.md): epoch 43's 30 debtor signatures checked on chain (`0x1e2a7c45…abfa`, `0xbc8e9439…3537`, `0x695bb0e3…d836`) before the proof; a forged debtor signature refused (`0x90b6ca90…b8d0`, `BadDebtorSignature`) and the proof without the debtors' signatures refused (`0x880ce88c…8a51`, `MissingDebtorSignature`), both reasons in RevertProbe events; [`contracts/test/NettingVerifierV5.t.sol`](contracts/test/NettingVerifierV5.t.sol), [`core/test/stark-v5.test.ts`](core/test/stark-v5.test.ts) |
| **T18** A watcher signs whatever is convenient ("honest" for one party, "wrong" for another, or two verdicts on one batch) because its word costs it nothing | [`WatchtowerBond`](contracts/src/WatchtowerBond.sol): watchers bond QOR (the key comes from `pqcKeyStatus` with proof of possession and is pinned) and sign `SETOFF/v1/attest \| chain \| rollup \| batch \| stateRoot \| verdict`. Anyone slashes with evidence checked by `pqcVerify`: (a) two attestations for one batch that differ, or (b) a verdict that contradicts the creator's unconflicted anchor in the AnchorVerifier and AnchorRegistry. The reporter gets 10% and 90% is burned, so self-reporting does not pay. The stake stays slashable for 3 days of signed unbonding, and a rotated key does not escape (the pinned key comes in calldata). Open to any account. Every bond so far is ours, and rule (b) trusts the creator's anchor (LIMITS §19) | [watchtower-bonds](evidence/watchtower-bonds.md): watchtower-3, watchtower-4 and watchtower-ci bonded 50, 50 and 40 QOR from their own balances and attest setoff-1 batches each cycle. A throwaway watcher equivocated on batch 75: forged evidence was refused (`BadSignature`, `0x33d3f81d…4247`), then it was slashed for 6 QOR, 0.6 to the reporter and 5.4 burned (`0xfc200dc3…86d5`). [`contracts/test/WatchtowerBond.t.sol`](contracts/test/WatchtowerBond.t.sol) |

## Residual risks

See [`LIMITS.md`](LIMITS.md). The main ones: the operator sees all obligations; payment attestations are trusted once a quorum of watchtowers signs them; the operator can censor an obligation (members notice, but cannot force inclusion of a sealed post); one operator and five watchtowers in this deployment, all run by us: four on our machine (`watchtower-3` and `watchtower-4` with their own seeds, `watchtower` and `watchtower-2` from the shared testnet seed), of which courts v6 to v10 seat `watchtower-3`, `watchtower-4` and `watchtower` with a quorum of 2 (read from chain; LIMITS §4); and `watchtower-ci` on GitHub's runners with its own seed (a GitHub Actions secret; a local copy, mode 600, also stays on our machine, where it was generated) and no epoch key: a challenger off our machine for everything public (T3, T5, T15), which court v10 seats as its fourth watchtower (quorum 2). The trading members a–f each have their own seed (a–c since epoch 44), all on our machine. Earlier courts' sets: [History](docs/HISTORY.md#watchtower-sets-court-by-court).

## Red-team round (28 Nov 2026)

An adversarial review of the contracts, `core` and the watchtower, run before submission. Each finding and what
happened to it:

| # | Severity | Finding | Status |
|---|---|---|---|
| C1 | critical | The watchtower attested a decoded transfer without checking that the ledger executed it (bad signature, stale nonce or empty balance are skipped by `qledger-v1`), so a debtor could fake a payment and void a valid claim | fixed (`ops/src/payments.ts`, `ops/src/inbox.ts`, `ops/src/court.ts`, `ops/src/sentinel.ts`; tests in `ops/test/`) |
| H2 | high | One transfer could be attested for payments of several epochs | fixed (`ops/src/payments.ts`, `ops/src/inbox.ts`, `ops/src/court.ts`, `ops/src/sentinel.ts`; tests in `ops/test/`) |
| H3 | high | An opening could list a member twice, with two settlement accounts | **fixed**: such an opening is void (`decodeOpening` throws, `replay` ignores and flags it); a member co-signs only if the opening lists it once with its own account |
| H4 | high | Rotating an ML-DSA-87 key (`MsgRotatePQCKey`) could void co-signatures, claims and slashes | **fixed in court v4**: keys pinned at deployment or first use; a different registered key reverts with `KeyChanged`. The lock-out this causes is answered by MemberKeys re-pinning (T16), which keeps the guarantee: court v10 and `NettingVerifierV5` read it (member-f's rotation enforced on chain, T16); courts v4 to v9 keep their own pins |
| H5 | high | Margin could leave before any claim was possible | **fixed in court v4**: `lock(...)` keeps a co-signed debtor's margin in until its claim window closes |
| H6 | high | Two huge obligations could overflow the statement's u64 fields and stop every replay | **fixed**: per-obligation (10^15 uqor) and per-epoch (2^63 − 1 uqor) caps; status `overflow`; one epoch's failure no longer stops the others |
| M7 | medium | The operator could report its own equivocation and recover its bond | **fixed in court v4**: reporter gets 10%, 90% is burned |
| M8 | medium | The same statement and co-signature could be claimed in two courts | **fixed in court v4**: the co-signature names the court (§3.5) |
| M9 | medium | Only 600 s between the challenge window and the dispute window; the operator controls batch timing | documented limit (LIMITS.md §12) |
| M10 | medium | Partial or split payments are not attested | documented limit (LIMITS.md §13) |
| M11 | medium | Claims never expired | **fixed in court v4**: claims only in `(settleBy, settleBy + claimWindow]` |
| L12 | low | Bond withdrawal is not tied to epochs | documented limit (LIMITS.md §14) |
| L13 | low | A failed key lookup was cached for the whole watchtower process | fixed (`ops/src/payments.ts`, `ops/src/inbox.ts`, `ops/src/court.ts`, `ops/src/sentinel.ts`; tests in `ops/test/`) |
| L14 | low | The disprove tool could miss a quorum split across `batchIndex` values | fixed (`ops/src/payments.ts`, `ops/src/inbox.ts`, `ops/src/court.ts`, `ops/src/sentinel.ts`; tests in `ops/test/`) |
| L15 | low | A creditor that rejects transfers kept a claim open forever | **fixed in court v4**: pull payments (`owed`, `withdrawOwed`) |
| L16 | low | Anyone can open claims on paid payments to block a withdrawal | mitigated by the claim deadline; documented limit (LIMITS.md §15) |
| L17 | low | The mempool sentinel could build a claim with the wrong inbox start | fixed (`ops/src/payments.ts`, `ops/src/inbox.ts`, `ops/src/court.ts`, `ops/src/sentinel.ts`; tests in `ops/test/`) |
| Info | — | Alerts did not name the chain; a second opening was silently ignored | **fixed**: alerts carry `chainId`; replay flags `duplicateOpening` |

Attacks tried that the design already blocked: fake Setoff posts from outsiders (replay filters by poster and every
signature is re-verified); reusing a signature as another message type (distinct `SETOFF/v1/*` prefixes, exact-length
decoding); malleable statement encodings (fixed-width fields, `str8`, exact length); split views through different
epoch keys (`obligationsHash` commits to the ordered set, so diverging views cannot share a co-signed statement);
replaying an obligation across epochs, rollups or chains; replaying a withdrawal or bond-out; reentrancy into payouts;
an inactive precompile returning empty data.

## Why payment attestations do not name a court

A co-signature names the court it may be claimed in (`SETOFF/v1/cosign | court | H(statement)`), because a
co-signature is a debtor's promise and must not be enforceable in a court the debtor did not choose. A watchtower's
`PAID` attestation is different: it states a fact about the ledger (payment `index` of statement `H` was executed in
finalized batch `b`), bound to the chain and the statement hash, which binds the epoch, the rollup and the plan. Shown to
another court, it can only cancel a claim on a payment that really was made; it can never create a claim, move margin or
touch a bond. A claim exists only in the court that accepted the debtor's court-bound co-signature, and every court since v5
accepts no epoch older than its `firstEpoch` (court v10: 43). So binding `PAID` to a court would add bytes without removing an attack.

## What an outsider learns

Confidentiality in Setoff covers the obligations: who owes whom, how much, and why. It does not hide everything. Without
any key, from the public inbox, ledger and court, an outsider learns:

| Visible | Where | Why it is public |
|---|---|---|
| The members of each epoch, their qledger settlement accounts, the settlement deadline | the signed OPEN post | members must be able to check who is in the epoch; sealing the opening is future work |
| Who receives each epoch key | the EPOCH_KEY post header | QoreSeal names the recipient so it can find its envelope |
| How many obligations an epoch has and when each was posted (and, before padding, roughly how long each memo was) | the number of sealed posts, the statement's `count`; sealed posts have one fixed size since epoch 14 | the operator relays every post, so the poster is always the operator, but counts and sizes show |
| The net plan: each net payment, debtor, creditor and amount | the statement, and the qledger transfers that settle it | the net is what settles on the public ledger; it is the only money that moves |
| Who co-signed, who paid, who defaulted, margins and bonds | co-signature posts, PAID posts, the ClearingCourt | enforcement is public by design |
| Since epoch 43 (V5): each obligation slot's debtor, so how many obligations each member owes in the epoch (not to whom or how much), and its leaf `L` (hiding without the epoch key) | the public inputs of `NettingVerifierV5`'s proof, `DebtorSignatures`' `LeafAttested` events | the chain checks each debtor's ML-DSA-87 signature, so it must know the signer |
| Everything in a demo epoch | the published observer seal seed | on purpose, so judges can open those epochs (LIMITS §17) |

A netting STARK (`docs/PROTOCOL.md` §3.12) adds nothing to this list: its journal holds only `H(opening)`,
`H(statement)` and a hash of the parties' public keys, all already public, and RISC Zero receipts are zero-knowledge
by RISC Zero's design (we rely on that claim; we did not audit it). The receipt's public statistics (cycle count,
segments) grow with the number of obligations, so they show roughly what `count` already shows.

What stays private in a confidential epoch: every obligation's counterparties, amount and memo, so the gross flows and
who traded with whom beyond the net. When an epoch has very few obligations, the net plan narrows the possibilities (two
obligations between three members leave only a handful of graphs), so small epochs leak more than large ones. Sealed
posts are padded to one size since epoch 14 (epochs 1 to 13 were not: their post sizes follow the memo lengths, LIMITS
§18); sealing the opening is the next step.

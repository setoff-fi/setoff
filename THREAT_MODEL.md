# Setoff threat model

Scope: the `setoff-1` rollup on `qorechain-diana`, the operator, members, watchtowers and observer, the
`ClearingCourt` (v6 and later; the live one is `clearingCourt` in the deployments file), the `NettingVerifier` it reads and the retired `NettingGate` on the EVM lane and the relayer that submits to them. Byte formats: [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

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
| **T7** A creditor claims a payment that was made | The debtor (or anyone) disproves with PAID attestations from a quorum of watchtowers (2 of 3 in court v5; 2 of 2 in v3–v4); the dispute window (4,200 s) is longer than the challenge window (3,600 s), so the payment is final in time | [court](evidence/court.md) (epoch 2: claim against member-a disproved) |
| **T8** A5 reads later epochs | A fresh random epoch key per membership change, sealed only to current members | [member removal](evidence/member-removal.md) |
| **T9** A2 replays or reuses obligations | `(debtor, seq)` unique per epoch; obligations bind chain id, rollup id and epoch; posts after the statement do not count | [`core/test/core.test.ts`](core/test/core.test.ts) (replay tests) |
| **T10** A6 moves margin or bond | The court authorizes only ML-DSA-87 signatures (`requestWithdrawal`, `requestBondWithdrawal` with nonces); payouts go only to the member's or operator's own address; the relayer's EVM window is scoped to the court | contract tests; [court](evidence/court.md) |
| **T11** A7 (stolen ECDSA key) | Native transactions are hybrid-signed (secp256k1 + ML-DSA-87); the court and every Setoff message check only ML-DSA-87; settlement transfers are ML-DSA-44 | [Q-Day twin](evidence/qday-twin.md): a recovered secp256k1 key refused by the court and by the chain |
| **T12** Inactive precompile returns empty data | `Pqc.sol` fails closed on empty or short return data; keys must be registered, ML-DSA-87, 2,592 bytes, possession proven | [`contracts/test/Pqc.t.sol`](contracts/test/Pqc.t.sol) |
| **T13** Settlement receipt forged | `verifySettlementReceipt` re-reads every field from chain state; a tampered receipt fails | [`evidence/receipts/`](evidence/receipts) (`.tampered.json`) |
| **T14** A2 publishes a wrong net plan for a confidential epoch and outsiders cannot tell | **Since epoch 37 (court v9):** `NettingVerifierV4` proves epochs the same way (cosign3 from every listed member), with salted Merkle leaves, 120 distinct queries and the proof bound to the verifier's chain id and address; its AIR's capacity is 8 members and 64 obligations (Foundry-tested), the epochs proven on chain so far have 3 trading members and at most 20 obligations. Security: 128 bits classically (Keccak-256 cap); ≈ 85 against a quantum adversary as a heuristic (classical FRI term halved, BHT cap), not a derived QROM bound; `C`'s binding a separate cap (Poseidon, ≈ 128). Epoch 37 (18 obligations) proven `0x5b425ebe…2af2`; a one-word tamper of its proof refused at the first Merkle path `0xfb7b003e…a40f`; epoch 38 not proven (its cosign3 name court v8). Court v8 / `NettingVerifierV3` proved epochs 35 (20 obligations, `0xbe0143f8…aa8b`) and 36. **Epochs 29–34 (court v7):** `NettingVerifierV2` proves a statement only with an honest-verifier zero-knowledge STARK (80 queries, 26 bits; 128 bits classically after the Keccak-256 cap, ≈ 73 against a quantum adversary as the same heuristic) that its plan is the netting of the obligations committed by `C`, **and** every listed member's ML-DSA-87 cosign2 over the `C` it recomputed and the member order (so a wrong `C` or a relabelled member list needs every member's signature, audit H-1), and the operator's statement signature; court v7 locks and claims only proven statements and checks the debtor's cosign2. The chain then shows that the netting of the obligations every member attested to is correct; not inclusion, not the debtors' signatures (members check them; a RISC Zero receipt for epoch 19 binds `C` to `obligationsHash` off chain). Epoch 29: proven `0x3d2569bb…7146`, refused before the proof `0x7938816d…c6d5`, locked `0x64b30aaf…2ead`; a consistently committed false statement (nets forged by 1 uqor) signed by everyone refused at the constraint check with `InvalidProof` `0xa3681998…c332`. **Before (v1, epochs 19–28), on chain:** `NettingVerifier` accepts the statement only with an honest-verifier zero-knowledge STARK (hash-based, no elliptic curve; 130 bits conjectured, about 76 proven classically, ≈ 65 / ≈ 38 against a quantum adversary as a heuristic) that its plan is the netting of `count` committed, well-formed obligations between listed members, plus the operator's ML-DSA-87 signature over the commitment `C`; court v6 locks and claims margin only for proven statements (`NettingNotProven` otherwise), and the daemon proved every epoch 25–28 (later gaps: LIMITS §3). **Off chain:** every member's recomputation of `C`, and the RISC Zero receipt of epoch 19 (proved without the debtors' signatures), whose journal's `C` equals the on-chain one and binds it to `obligationsHash` and the plan (without the debtors' signatures, which members check). Neither covers censorship or the link to the sealed posts; courts v2–v5 (epochs 1–24) predate the rule (LIMITS §3) | [stark-onchain](evidence/stark-onchain.md): epoch 29 proven with all three members' cosign2 `0x3d2569bb…7146`, a consistent false statement refused at the constraint check `0xa3681998…c332`, court v7's lock refused before the proof `0x7938816d…c6d5` and accepted after `0x64b30aaf…2ead`; under v1, epoch 19 proven `0x79af99f6…1016`, a tampered proof refused with `InvalidProof` before the honest one `0x66e9ddf6…1b4a`, unproven epoch 18 refused by the gate `0x5e049813…cac3`; epoch 25 proven by the daemon `0x8bde4195…a7ae` and locked on v6 `0x7720f0ab…bfa3`; [stark-netting](evidence/stark-netting.md) |
| **T15** Every watchtower runs on one machine: that machine (or its operator) fails or colludes, and a wrong batch goes unchallenged | An independent challenger: `watchtower-ci` runs on GitHub's runners every 30 minutes with its own seed (Actions secret, nothing derived from the shared seed), no operator, member or epoch key. It re-executes every batch from the public inbox, checks every anchor's state root and the latest ML-DSA-87 signatures on chain, every statement signature and every netting proof's member slots, commitment and co-signatures, and challenges a wrong batch (`MsgChallengeBatch`) or posts an equivocation `ALERT` with its own key: fraud proofs need no court seat. It cannot check confidential statements against their obligations or attest payments (no epoch key, not in the court's set); members and the court's watchtowers cover those | [watchtower-ci](evidence/watchtower-ci.md): first run on GitHub posted its own alerts for epochs 2 and 17; in two fraud drills it found the forged batch from the mempool in 282 and 267 ms, and its own challenge `E3F80784…FDDA` landed on chain one block after a network watcher's; workflow [`.github/workflows/watchtower.yml`](.github/workflows/watchtower.yml) |
| **T16** A member, a watchtower or the operator rotates its ML-DSA-87 key (routine hygiene, or a suspected leak) and is locked out of its court by the pin (`KeyChanged`); or an attacker uses a rotation to void what the old key signed, or to take the account over | [`MemberKeys`](contracts/src/MemberKeys.sol) (PROTOCOL §3.14) re-pins per court only with BOTH the **old** key's ML-DSA-87 signature over `SETOFF/v1/rotate \| court \| account \| oldKeyHash \| newKeyHash \| effectiveEpoch` (`pqcVerify`) AND the new key in QoreChain's registry for that account with possession proven (`pqcKeyStatus`, which only the account can set, with `MsgRotatePQCKey` signed by its classical and old ML-DSA-87 keys): a stolen classical key (A7) or a stolen old ML-DSA-87 key alone cannot rotate. It cannot void past signatures: epochs before `effectiveEpoch` keep the old key, `effectiveEpoch` must exceed every epoch noted proven for the court (`noteEpoch`) and the previous rotation's, a statement proven before the rotation keeps the old key, and a key once pinned can never be pinned again (no A→B→A replay; the chain refuses key reuse too). Deployed and demoed, but not yet read by any deployed court or verifier (courts v4 to v9 keep their own pins and refuse a rotated key with `KeyChanged`; LIMITS §16) | [key-rotation](evidence/key-rotation.md): a throwaway account rotated K1 → K2 on QoreChain (`D0D85CCD…EFE4`), the re-pin signed by K2 refused with `BadOldKeySignature` (`0xf9e427f1…4cc0`), signed by K1 accepted from epoch 37 (`0x2cb38da5…ce76`), its replay refused with `OldKeyMismatch` (`0xf8620d8d…068a`); [`contracts/test/MemberKeys.t.sol`](contracts/test/MemberKeys.t.sol), [`core/test/rotate.test.ts`](core/test/rotate.test.ts) |

## Residual risks

See [`LIMITS.md`](LIMITS.md). The main ones: the operator sees all obligations; payment attestations are trusted
once a quorum of watchtowers signs them; the operator can censor an obligation (members notice, but cannot force inclusion of a
sealed post); one operator and four watchtowers in this deployment (three in ClearingCourt v5 with a quorum of 2; 2 of 2 in v3 and v4), all run by us: watchtower-3 and watchtower-4 have their own seeds, the other two derive from the shared testnet seed, and watchtower-4 is not in v5's set. A fifth, `watchtower-ci`, runs on GitHub's runners with its own seed (an Actions secret) and no epoch key: it is an independent challenger for everything public (T3, T5, T15), not a member of any court's quorum.

## Red-team round (28 Nov 2026)

An adversarial review of the contracts, `core` and the watchtower, run before submission. Each finding and what
happened to it:

| # | Severity | Finding | Status |
|---|---|---|---|
| C1 | critical | The watchtower attested a decoded transfer without checking that the ledger executed it (bad signature, stale nonce or empty balance are skipped by `qledger-v1`), so a debtor could fake a payment and void a valid claim | fixed (`ops/src/payments.ts`, `ops/src/inbox.ts`, `ops/src/court.ts`, `ops/src/sentinel.ts`; tests in `ops/test/`) |
| H2 | high | One transfer could be attested for payments of several epochs | fixed (`ops/src/payments.ts`, `ops/src/inbox.ts`, `ops/src/court.ts`, `ops/src/sentinel.ts`; tests in `ops/test/`) |
| H3 | high | An opening could list a member twice, with two settlement accounts | **fixed**: such an opening is void (`decodeOpening` throws, `replay` ignores and flags it); a member co-signs only if the opening lists it once with its own account |
| H4 | high | Rotating an ML-DSA-87 key (`MsgRotatePQCKey`) could void co-signatures, claims and slashes | **fixed in court v4**: keys pinned at deployment or first use; a different registered key reverts with `KeyChanged`. The lock-out this causes is answered by MemberKeys re-pinning (T16), which keeps the guarantee; deployed, but no court reads it yet |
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
touch a bond. A claim exists only in the court that accepted the debtor's court-bound co-signature, and court v5 accepts
no epoch older than its `firstEpoch`. So binding `PAID` to a court would add bytes without removing an attack.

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
| Everything in a demo epoch | the published observer seal seed | on purpose, so judges can open those epochs (LIMITS §17) |

A netting STARK (`docs/PROTOCOL.md` §3.12) adds nothing to this list: its journal holds only `H(opening)`,
`H(statement)` and a hash of the parties' public keys, all already public, and RISC Zero receipts are zero-knowledge
by RISC Zero's design (we rely on that claim; we did not audit it). The receipt's public statistics (cycle count,
segments) grow with the number of obligations, so they show roughly what `count` already shows.

What stays private in a confidential epoch: every obligation's counterparties, amount and memo, so the gross flows and
who traded with whom beyond the net. When an epoch has very few obligations, the net plan narrows the possibilities (two
obligations between three members leave only a handful of graphs), so small epochs leak more than large ones. Sealed
posts are padded to one size since epoch 14; sealing the opening is the next step.

<p align="center">
  <img src="docs/img/cover.png" alt="Setoff, the confidential STARK rollup on QoreChain: no outsider sees the obligations, anyone can verify the netting." width="100%">
</p>

<p align="center">
  <b>Setoff — the confidential STARK rollup on QoreChain.</b><br>
  <sub>a confidential clearing rollup on QoreChain's qledger-v1 whose netting is proven by a zero-knowledge (honest-verifier) STARK verified on chain</sub><br>
  No outsider sees the obligations. Anyone can verify the netting.
</p>

<p align="center">
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml"><img alt="Live testnet check" src="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-56645D"></a>
</p>

Payment providers record what they owe each other as obligations sealed with ML-KEM-1024 (+ X25519), co-sign the net
plan with ML-DSA-87, and settle only the net on `setoff-1`, a `qledger-v1` rollup with ML-DSA-87 anchors and fraud
proofs. **Proven on chain, since epoch 29:** the netting of the obligations that every member attested to with
ML-DSA-87 is correct. The live court (v9) reads `NettingVerifierV4` on QoreChain's EVM (chain 9800), which verifies an
honest-verifier zero-knowledge, hash-based STARK (Keccak-256 FRI over Stark252, no elliptic curve, no trusted setup)
that the public plan is the netting of the obligations committed by a salted Poseidon commitment `C`, and checks with
`pqcVerify` that **every** listed member signed `C` (which it recomputed from the obligations it opened) and the member
order, and that the operator signed the statement; court v9 refuses `lock`/`claim` for any statement not proven.
Which verifier proved which epoch: V2 29, 31, 33, 34 (court v7); V3 35, 36 (court v8, 80 queries, unsalted leaves);
V4 from 37 (court v9); epoch 38 is not proven (its co-signatures name court v8). The AIR's capacity is 8 trading members
and 64 obligations (Foundry-tested); on chain so far: up to 5 trading members and 36 obligations (epoch 40). Security of V4: 120
distinct queries, 26 bits of proof of work, salted leaves, the proof bound to the verifier's address; 128 bits
classically (capped by Keccak-256); against a quantum adversary ≈ 85 bits as a **heuristic** (the classical FRI terms
halved, then capped by BHT on Keccak-256), not a derived QROM bound; the binding of `C` is a separate cap, Poseidon at
≈ 128 bits. The operator relays the obligations and reads them (LIMITS §1): "no outsider" means the public, the chain
and non-members.
**Not proven on chain:** that the operator relayed every obligation (LIMITS §5), and each obligation's debtor signature
(members check those; a [RISC Zero STARK receipt](evidence/stark-netting.md) for confidential epoch 19, proved without
the debtors' signatures, binds the same `C` to the statement's `obligationsHash` and plan off chain) ([LIMITS §3](LIMITS.md)).

## Verify it yourself, without a key

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci
cd ops && npm run judge        # the six requirements, PASS/FAIL each, in about 30 s
```

More checks, all keyless

```bash
npm run verify                 # outsider vs member view of the inbox, every batch re-executed, every receipt,
                               # the court, the anchors, and the PQ signature status of every evidence transaction
npm run proof:check            # every transaction cited in PROOF.md, re-read from the chain
(cd ../contracts && forge build) && npm run bytecode   # the deployed contracts are exactly the code in contracts/src
cd .. && python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1 && .venv/bin/python tools/independent_check.py
                               # a second implementation, no shared code: every signature and anchor, and qledger-v1
                               # re-executed in Python to every batch's state and withdrawals root
.venv/bin/python tools/stark_verify.py --all   # the netting STARK re-verified in Python from the chain's calldata
```

**[Judge it in 5 minutes](JUDGES.md)** · [Evidence](EVIDENCE.md) · [Claims and transactions](PROOF.md) ·
[Netting STARK](evidence/stark-onchain.md) · [Threat model](THREAT_MODEL.md) · [Limits](LIMITS.md) ·
[Protocol](docs/PROTOCOL.md) · [History](docs/HISTORY.md)

## The six requirements

| Requirement | How Setoff meets it | Best transaction | Check it yourself |
|---|---|---|---|
| **ML-DSA-signed batches** | every `setoff-1` batch anchored with the operator's ML-DSA-87 key in its own submission (the standby submitter's batch is not anchored, see [failover](evidence/failover.md)) | batch 0 `561B7C12…51C6` | `npm run verify` §3–4 · [AnchorVerifier](evidence/anchor-verifier.md) |
| **Withdrawal** | a member's `qledger-v1` withdrawal paid on L1 after finality with its withdrawal proof against the batch's withdrawals root; margin leaves the court only with the member's ML-DSA-87 signature | `4D7A9C05…A4B1` | [withdrawal](evidence/withdrawal.md) · [court](evidence/court.md) |
| **Verified settlement receipt** | three verifiers: the RDK against chain state, the browser, and Solidity (`AnchorVerifier` records every anchored batch after `pqcVerify`, with a conflict latch); and the netting behind the settlement, verified on chain by the live court's `NettingVerifierV4` from an honest-verifier zero-knowledge STARK | `0x94285fa7…144d` · STARK `0x5b425ebe…2af2` (epoch 37) | `npm run verify` §4–5 · [`evidence/receipts/`](evidence/receipts) (tampered copies fail) · [netting STARK](evidence/stark-onchain.md) |
| **Watchtower** | fraud proofs on the ledger (ours won the race from the mempool), statement checks on the private layer no outsider can do, signed alerts, payment attestations for the court's 2-of-3 quorum; plus **`watchtower-ci` on GitHub's runners**, its own seed as an Actions secret, no epoch key, every 30 min: re-checks every batch, anchor, statement and netting proof and challenges with its own key | challenge `770E3EC1…9D95` (500 QOR reward); watchtower-ci's alerts `5B005CF9…38AF`, `2382027A…7A02` and its challenge in a drill `E3F80784…FDDA` (one block behind a network watcher) | [drill 3](evidence/fraud-drill-3.md) · [statement drill](evidence/statement-drill.md) · [watchtower-ci](evidence/watchtower-ci.md) |
| **ML-KEM data protection** | every obligation sealed under an epoch key sealed to each member's **registered** ML-KEM-1024 key (hybrid with X25519 since epoch 19); removed members cannot read new epochs; confidential epochs have no published reader | epoch key `F4D1CEAF…14B9` | `npm run verify` §1–2 · [member removal](evidence/member-removal.md) · [confidential epochs](evidence/confidential-epoch.md) |
| **Threat model** | adversaries, threats, what stops each one, a red-team round (17 findings, each fixed or documented) and 25 court and anchor attacks replayed against the deployed contracts | — | [`THREAT_MODEL.md`](THREAT_MODEL.md) · [`LIMITS.md`](LIMITS.md) · [red team](evidence/redteam.md) |

## Netting proven on chain

A confidential epoch's obligations are readable only by its members. Its net plan is still checkable by anyone: every
member co-signs, with ML-DSA-87, the commitment `C` it recomputed from the obligations it opened and the member order;
the operator proves with an honest-verifier zero-knowledge STARK that the plan is the netting of the obligations committed by `C`;
`NettingVerifierV4` checks the STARK and every member's co-signature on QoreChain's EVM and marks the statement netting
proven, and court v9 requires it. So anyone can verify the netting of the obligations every member attested to. The
AIR takes up to 8 trading members and 64 obligations (Foundry-tested at full capacity; court v7's took 4 and 16); the
epochs proven on chain so far have up to 5 trading members and 36 obligations (epoch 40).

| Step (court v9, NettingVerifierV4; court v8, NettingVerifierV3) | Transaction | Result |
|---|---|---|
| Court v9 and NettingVerifierV4 (`0x5cc11767…2b2b`: salted leaves, 120 distinct queries, bound to its address) deployed | `0xdca1b1f465962b5fafd117c31146dc04c788a1133f90ec5de2e3692c3307d9d6` | firstEpoch 37 |
| Court v9 `lock`, epoch 37, **before** the proof | `0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292` | reverted (`NettingNotProven`) |
| A one-word tamper of epoch 37's v4 proof (a trace value of query 0) through ProofProbeV4 | `0xfb7b003e1a9fcde04d6edbe5e03ed0d06f39fd35da74e046bf40845915cea40f` | refused: `InvalidProof`, at the first Merkle path |
| Confidential epoch 37, 3 trading members, **18 obligations**: `proveStaged` (STARK v4 + operator + three cosign3) | `0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2` | netting proven, 21.4M gas (192M staging) |
| Court v9 `lock`, epoch 37 payment 0 | `0x6dbd6b1b466182f9114ba7bd422ecd17577cf6b49aa81356ff9149bcb39294ba` | margin locked |
| Epoch 35 (court v8, NettingVerifierV3, 80 queries, unsalted), 3 trading members, **20 obligations** | `0xbe0143f8951040bc3e717b2be293461211fa9e6afed3ff7046edb192dfc8aa8b` | netting proven, 14.0M gas (127M staging) |

Hash-based only (Keccak-256, SHA-256, modexp and `pqcVerify`): no elliptic curve, no pairing, no trusted setup.
Epoch 36 was also proven by V3 (`0xa4099b09…56ad`); epoch 38 is not proven by any verifier: its members' cosign3 name
court v8, which V4 refuses, and our submitter sent no proof. `npm run judge` lists every verifier's proven epochs.

| Step (court v7, NettingVerifierV2, epochs 29–34) | Transaction | Result |
|---|---|---|
| Court v7 `lock`, epoch 29, **before** the proof | `0x7938816dc2ddfd3bc024515b1c9304d869925aad963d726f9e89361b84dbc6d5` | reverted (`NettingNotProven`) |
| Epoch 29 `proveStaged`: STARK v2 + operator + all three members' cosign2 | `0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146` | netting proven, ≈ 11.7M gas (93.6M staging), 60 s |
| Court v7 `lock`, epoch 29 payment 0 (debtor's cosign2) | `0x64b30aafd4701221e2e891f38d7d2752488ff1dfc23b29c128124d62c3d62ead` | margin locked |
| A **false statement** (nets forged by 1 uqor; every commitment, Merkle path, FRI layer and the proof of work consistent), signed by the operator and all three members | `0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332` | refused at the constraint check: `InvalidProof` recorded by ProofProbeV2 |

Court v6 and NettingVerifier v1 (epochs 19, 20, 24–28; confidential epoch 19 `0x79af99f6…1016`, a tampered copy
refused `0x66e9ddf6…1b4a`): [stark-onchain](evidence/stark-onchain.md), [History](docs/HISTORY.md).

Security figures: V2 and V3 (80 queries) 128 bits classically and, against a quantum adversary, ≈ 73 from the proven FRI term (≈ 85 from the conjectured one); V4 (120 distinct
queries) 128 and ≈ 85 (the classical FRI term halved is ≈ 102.5, then capped by BHT on Keccak-256). The quantum figures
are a heuristic (classical halved), not a derived QROM bound; the binding of `C` is a separate cap (Poseidon, ≈ 128
bits). The verifier is our code, tested and reviewed internally ([audit](evidence/stark-audit.md)), not externally
audited. What it does not prove on chain (inclusion; the debtors' signatures on each obligation) is in
[LIMITS §3](LIMITS.md). Before epoch 29 (v1) the chain proved only that *some* committed obligations net to the plan,
the link to the real ones resting on the operator's signature over `C`.

**The other half, off chain, for epoch 19 only:** a RISC Zero succinct STARK receipt (FRI, Poseidon2; no Groth16 wrap),
[`evidence/stark/epoch-19-nosig.json`](evidence/stark/epoch-19-nosig.json) (223 KB), proved **without the debtors'
signatures**, proves that the same `C` commits to well-formed obligations whose SHA-256 leaves fold to the statement's
`obligationsHash`. It names guest image `f11b9e32…` (`prover/ONCHAIN_IMAGE_ID`, the local build every deployed verifier
pins); `prover/IMAGE_ID` (`2c29daa6…`) is the later reproducible Docker build of the same guest, which no deployed
verifier pins. `cd ops && npm run stark -- verify ../evidence/stark/epoch-19-nosig.json`
checks it with no key: [`evidence/stark-netting.md`](evidence/stark-netting.md).
Full record, gas and the honest-verifier zero-knowledge argument: [`evidence/stark-onchain.md`](evidence/stark-onchain.md);
format: [`docs/PROTOCOL.md`](docs/PROTOCOL.md) §3.12–3.13. No key needed: `npm run proof:check` re-reads these
transactions (claims C59–C89).

## The numbers

Every count below is generated, never typed: values in [`docs/numbers.json`](docs/numbers.json).

<!-- numbers:start -->

Measured at native height 10,973,245 (EVM block 10,973,245), 2026-11-29 14:10 UTC, by `npm run docs:numbers`; repo numbers re-counted by `npm run docs:check` in CI.

| What | Value |
|---|---|
| `setoff-1` batches | 68 submitted, 62 finalized; 67 ML-DSA-87 anchors on L1 |
| AnchorVerifier (Solidity, `pqcVerify`) | 67 `setoff-1` anchors recorded (`0xfb592327…`) |
| AnchorRegistry (any rollup) | 41 anchors of 16 rollups recorded; 35 (14 rollups) attested final by a watchtower quorum |
| Netting proven on chain (every `NettingVerifier`) | 15 statements: V1 epochs 19, 20, 24, 25, 26, 27, 28; V2 epochs 29, 31, 33, 34; V3 epochs 35, 36; V4 epochs 37, 39 ([evidence](evidence/stark-onchain.md)) |
| Epochs opened | 40 (latest 40): 24 demo (readable with the published observer key), 16 confidential |
| Daemon cycles logged | 23 in [`evidence/operations.jsonl`](evidence/operations.jsonl) (epochs 8–36) |
| Withdrawals executed on L1 | 32 `MsgExecuteWithdrawal` for `setoff-1` |
| ClearingCourt v9 (live) | `lock`/`claim` only for netting-proven statements; bond 300 QOR; margins member-a 40, member-b 40, member-c 40 QOR; 2-of-3 watchtowers; `firstEpoch` 37 |
| Fleet audit | 2,263/2,263 batches of 16 qledger-v1 rollups reproduced (2,235 of 15 other rollups), 2026-11-28T20:01 UTC ([audit](evidence/fleet-audit.md)) |
| Claims | 89/89 hold at height 10,973,190, 2026-11-29 14:09 UTC ([PROOF.md](PROOF.md)) |
| Tests (declared in the test files) | core 57, ops 6, web 71, contracts 284 (Foundry), tools 38 (Python); 456 in all |

<!-- numbers:end -->

<table>
<tr>
<td width="25%" align="center"><h3>88%</h3>of the value never moves<br><sub>8 obligations, 20.33 QOR → 2 transfers, 2.49 QOR (one daemon cycle)</sub></td>
<td width="25%" align="center"><h3>591 ms</h3>to judge a forged batch from the mempool<br><sub>our challenge upheld in the next block</sub></td>
<td width="25%" align="center"><h3>0 bytes</h3>of an obligation readable without an epoch key<br><sub>who owes whom, how much, why: sealed (demo epochs are opened on purpose)</sub></td>
<td width="25%" align="center"><h3><!-- n:registry.rollups -->16<!-- /n --> rollups</h3>with anchors notarised on the EVM lane<br><sub><!-- n:fleet.otherBatches -->2,235<!-- /n --> batches of <!-- n:fleet.otherRollups -->15<!-- /n --> other rollups re-executed</sub></td>
</tr>
</table>

## The problem

A clearing house nets many obligations into a few payments. It also holds the most sensitive data in finance: who
trades with whom, how much, and why. On a public chain that data is either exposed in every transfer or kept off chain
on trust, and either way it is signed and encrypted with keys a quantum computer will break.

**Who it is for.** Payment providers that owe each other money every day. In the demo, three fictional ones:
**Halden Pay** (a card acquirer), **Corvid Remit** (a remittance operator, Europe → West Africa) and **Tessel Wallet**
(a consumer wallet). They owe each other for card top-ups, refunds, remittance payouts, FX conversions and
chargebacks. With Setoff they record those flows as sealed obligations and settle only the net, once per cycle; the
chain never learns the gross flows or who owed whom what (it does see the net transfers; see
[what an outsider learns](THREAT_MODEL.md#what-an-outsider-learns)).

A daemon runs a clearing cycle on testnet every 30 minutes, logged in
[`evidence/operations.jsonl`](evidence/operations.jsonl); 1 QOR stands for 1,000 EUR.

<p align="center"><img src="docs/img/how.png" alt="How Setoff clears a cycle: oblige, seal, settle, watch, enforce" width="100%"></p>

| Step | What happens | Post-quantum primitive |
|---|---|---|
| ① Oblige | each debtor signs what it owes | **ML-DSA-87** |
| ② Seal | the obligation is sealed under the epoch key; the epoch key is sealed to each member's ML-KEM key **read from the on-chain KEM registry**; a new key at every membership change | **ML-KEM-1024** (QoreSeal; hybrid with X25519 since epoch 19) |
| ③ Settle | the operator signs the deterministic net plan (at most members − 1 payments); every member recomputes it and co-signs only if it matches; only the net transfers reach the ledger | **ML-DSA-87**, qledger transfers **ML-DSA-44**, batch anchors **ML-DSA-87** |
| ④ Watch | watchtowers re-execute every batch and challenge fraud, recompute every statement from the sealed obligations, sign alerts, attest real payments | **ML-DSA-87** |
| ⑤ Enforce | margin pays a creditor when a debtor defaults; a watchtower quorum cancels a false claim; an operator that signs two statements loses its bond | `pqcKeyStatus` + `pqcVerify` only |

The byte formats are normative in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## We attacked it on testnet

Every outcome is a transaction, including the races we lost.

| Attack | What stopped it | Evidence |
|---|---|---|
| Forged batch moving 43.5 QOR to the attacker | our watchtower judged it from the mempool in 591 ms; **our challenge upheld in the next block**, 500 QOR reward | [fraud drill 3](evidence/fraud-drill-3.md) |
| Operator publishes a false net plan | every member refuses to co-sign, watchtowers post signed alerts | [statement drill](evidence/statement-drill.md) |
| A forged netting proof for a confidential epoch | `NettingVerifierV2` refuses a consistently committed false statement (nets forged by 1 uqor), signed by the operator and all three members, at the constraint check with `InvalidProof` (`0xa3681998…c332`, via ProofProbeV2); `NettingVerifierV4` refuses a one-word tamper of epoch 37's proof at the first Merkle path (`0xfb7b003e…a40f`) and court v9 a lock before epoch 37's proof (`0xa67f7a17…e292`); court v7 refuses `lock` before epoch 29's proof (`0x7938816d…c6d5`) and accepts the identical lock after it (`0x64b30aaf…2ead`); earlier, v1 refused a tampered proof (`0x66e9ddf6…1b4a`) and court v6 a lock before the proof (`0xf9b764c1…a954`); `NettingGate` refuses to lock for unproven epoch 18 (`NettingNotProven`, `0x5e049813…cac3`) | [netting STARK](evidence/stark-onchain.md) |
| Operator signs two plans for one epoch | members co-sign only the honest one; bond slashed on court v5 (epoch 17): 10% to the reporter, **90% burned**; the same evidence refused after a new bond (`AlreadySlashed`) | [court](evidence/court.md) |
| Debtor does not pay | creditor paid from the debtor's margin after the dispute window | [court](evidence/court.md) |
| Debtor posts a transfer it cannot fund | the ledger skips it; the watchtowers refuse to attest it; the claim is executed | [court](evidence/court.md) |
| One lying watchtower tries to cancel a valid claim | `QuorumNotMet` | [court](evidence/court.md) |
| Forged or replayed margin withdrawal | `BadMemberSignature`, `BadNonce` | [court](evidence/court.md) |
| A removed member reads the next epoch | cannot: the new epoch key is not sealed to it | [member removal](evidence/member-removal.md) |
| **Q-Day**: a classical key recovered from its public key | drains a classical (ecrecover) twin in 36 s; **the same stolen key is refused by the court and by the chain** | [Q-Day twin](evidence/qday-twin.md) |
| 25 more court and anchor attacks, replayed live (`eth_call` on court v4 and the AnchorVerifier) | all 25 refused with the expected error, each next to an honest control | [red team](evidence/redteam.md) |
| The operator goes down | a bonded standby submitter keeps the rollup moving | [failover](evidence/failover.md) |

## What we do not claim

Stated plainly in [`LIMITS.md`](LIMITS.md). The main ones:

- the netting STARK proves on chain that the plan is the netting of the obligations every member attested to (since
  epoch 29, court v7); it does not show that the operator relayed every obligation, nor each obligation's debtor
  signature (members check it; a RISC Zero receipt, proved without the debtors' signatures, is published for epoch 19,
  [evidence](evidence/stark-netting.md)). The AIR's 8 members and 64 obligations are tested capacity: the epochs proven
  on chain so far have up to 5 trading members and 36 obligations (epoch 40).
  Epochs 25–28 were proven under v1, where the link from `C` to the obligations rested on the operator's signature;
  earlier courts predate the proof ([History](docs/HISTORY.md), LIMITS §3);
- the court trusts a quorum of watchtowers for payment attestations, and **every role in this testnet deployment is run
  by us**: the three watchtowers of courts v6 to v9 are `watchtower-3` and `watchtower-4`, which have their own seeds, and
  `watchtower` (shared testnet seed), so every 2-of-3 quorum includes an independently seeded key; still one machine,
  so the quorum shows the mechanism, not independent operators (LIMITS §4). One watchtower does run elsewhere:
  `watchtower-ci`, on GitHub's runners with its own seed, re-checks everything public and challenges fraud with its own
  key; it holds no epoch key and no court seat, so it cannot attest payments or check confidential statements
  ([evidence](evidence/watchtower-ci.md));
- key rotation: `MemberKeys` re-pins a rotated ML-DSA-87 key and is demoed on chain ([evidence](evidence/key-rotation.md)),
  but no deployed court reads it yet; court v9 still refuses a rotated key (`KeyChanged`, LIMITS §16);
- a creditor recovers at most the debtor's margin; the operator can censor an obligation, but not silently.

## Beyond our rollup

- **The netting STARK off chain too.** A RISC Zero succinct receipt for epoch 19 states that `C` commits to
  well-formed obligations folding to the statement's `obligationsHash`; it was proved without the debtors' signatures
  ([evidence](evidence/stark-netting.md)).
- **[`AnchorRegistry`](evidence/anchor-registry.md): a notary for any rollup.** Anyone can record any rollup's anchor:
  the contract rebuilds the v2 anchor bytes and checks the creator's ML-DSA-87 signature with `pqcVerify`. A
  watchtower quorum then attests that the batch **finalized**, so a contract can tell "signed" from "final"; a creator
  that signed two roots for one height is latched as conflicted. Recorded so far: <!-- n:registry.recorded -->41<!-- /n -->
  anchors of <!-- n:registry.rollups -->16<!-- /n --> rollups, <!-- n:registry.final -->35<!-- /n --> of them
  (<!-- n:registry.finalRollups -->14<!-- /n --> rollups) attested final by our watchtowers. Every record so far was
  sent by our relayer; the contract is open to anyone.
- **Our watchtower checks the rest of the network.** In the [last audit](evidence/fleet-audit.md), the batches of the
  other qledger-v1 rollups were re-executed and reproduced (<!-- n:fleet.other -->2,235 of 2,235<!-- /n -->,
  from <!-- n:fleet.otherRollups -->15<!-- /n --> rollups with batches), including a 21,858-entry inbox and posts wrapped in
  authz `MsgExec` that the RDK's reader cannot see (our second reader, `ops/src/inbox2.ts`); the mempool watch covers
  every qledger-v1 rollup.
- **Upstream.** [build-before-qday#1](https://github.com/qorechain/build-before-qday/pull/1): a workshop example, check
  any rollup's ML-DSA-87 anchors from Solidity, with a no-key live check.
  [qorechain-docs#1](https://github.com/qorechain/qorechain-docs/pull/1): Foundry cannot simulate the PQC precompiles,
  and how to deploy and test anyway. [qorechain-rdk#4](https://github.com/qorechain/qorechain-rdk/issues/4): failover
  loses settlement receipts, and a proposal to delegate anchor signing.
- **Out over IBC.** A member's settled QOR leaves QoreChain for Osmosis testnet over ICS-20, credited in about 15 s
  ([evidence](evidence/ibc-exit.md)).
- **Selective disclosure.** A member can hand an auditor one obligation of a confidential epoch, provably part of the
  co-signed statement, while the others stay sealed: `npm run disclose -- check …` ([evidence](evidence/disclosure.md)).
- **An MCP server** to read and verify epochs from an MCP client ([below](#more)).

## The app

<p align="center"><img src="docs/img/app.png" alt="The Setoff web app: the three members and the animated gross-to-net diagram" width="100%"></p>

Live data from the chain: the two views of the inbox (outsider and member), each epoch, batches with in-browser
receipt checks (forge one and watch it fail), the court, the drills, and a **Network** page that reads the
AnchorRegistry for every rollup on the testnet.

```bash
cd web && npm run dev     # http://localhost:5199
```

## Deployed on qorechain-diana

| | |
|---|---|
| Rollup | `setoff-1`: custom profile, optimistic, `qledger-v1`, based sequencing, 10,000 QOR stake |
| ClearingCourt v9 (live) | `0x2090ef4f11dc71d3966c1b0ce52c8da6abf2bc4f`: `lock`/`claim` only for statements `NettingVerifierV4` proved, `firstEpoch` 37, three watchtowers, quorum 2. Court v8 `0x5110226596f0365961902737a0cd34f43e4176d5` (NettingVerifierV3, epochs 35–36); court v7 `0x815ccb6498c58b9ef67ea8bec1a542cd9ded1a37` (NettingVerifierV2, epochs 29–34). The live court is `clearingCourt` in the deployments file |
| ClearingCourt v6 | `0x0c5cd829c6d65dbcf01bce0a826f085a10928e26`: the same rule with NettingVerifier v1, epochs 25–28; courts v2–v5 (epochs 1–24): [History](docs/HISTORY.md) |
| AnchorVerifier | `0xfb59232790d3ed23117c59e61d3d10c8bce35984` (creator key pinned at deployment, conflict latch) |
| AnchorRegistry | `0x77c0b7128fe92b450cb0a87e98560749f549589d` |
| NettingVerifierV4 | `0x5cc1176773e7af06d8573ec62d66181fc9182b2b` (court v9's: capacity 8 members and 64 obligations, salted leaves, 120 distinct queries, bound to its address; the operator's and every member's ML-DSA-87 signatures, keys pinned). V3 `0xcceee0453a1984243d7469c178c5f810e3f83f8b` (court v8), V2 `0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733` (court v7) |
| NettingVerifier (v1) | `0x49e3f5bddb228d510a94b7311426dc5302b9d4b1` (court v6's: the netting STARK and the operator's signature over `C`) |
| Operator | `qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5` |
| Watchtowers in courts v6 to v9 | `qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr` (watchtower-3, own seed), `qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h` (watchtower-4, own seed), `qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv` (shared seed) |

Everything else is in [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json), and the deployed
bytecode is checked against the source in CI.

## More

<details>
<summary><b>Repository</b></summary>

| Path | What | Tests (declared in the test files) |
|---|---|---|
| [`core/`](core) | the protocol: encodings, ML-DSA-87 signing, netting, sealed posts, inbox replay | <!-- n:tests.core -->57<!-- /n -->, shared vectors |
| [`contracts/`](contracts) | `ClearingCourt`, `AnchorVerifier`, `AnchorRegistry`, `MemberKeys` (ML-DSA-87 key re-pinning, read by no deployed court yet), fail-closed `pqcVerify` / `pqcKeyStatus` | <!-- n:tests.contracts -->284<!-- /n --> Foundry, incl. invariants and fuzzing |
| [`ops/`](ops) | operator, members, watchtowers, mempool sentinel, fleet watch, court client, drills, `verify`, `proof`, `docs:numbers`, daemon, MCP | <!-- n:tests.ops -->6<!-- /n --> + live checks |
| [`web/`](web) | the app | <!-- n:tests.web -->71<!-- /n --> |
| [`tools/`](tools) | the independent Python check, with qledger-v1 re-executed in Python | <!-- n:tests.tools -->38<!-- /n --> unit (RDK vectors) + live checks |
| [`docs/`](docs) | [protocol](docs/PROTOCOL.md), [metrics](docs/METRICS.md), [numbers](docs/numbers.json), [CBOM](docs/cbom.cdx.json) | |
| [`evidence/`](evidence) | every drill and deployment ([index](EVIDENCE.md)), [`claims.json`](evidence/claims.json), the checked inbox archive | <!-- n:claims.total -->89<!-- /n --> claims |
</details>

<details>
<summary><b>Run your own instance</b></summary>

```bash
npm ci && npm test
cd contracts && git clone --depth 1 https://github.com/foundry-rs/forge-std lib/forge-std && forge test
```

Operating needs a funded testnet seed in `~/.config/setoff/testnet.mnemonic` (never in the repo; a role can take its
own seed from `~/.config/setoff/<role>.mnemonic`): `npm run setup`, then
`npm run epoch -- open | oblige | close | cosign | deposit | pay | batch | status`, `npm run watchtower`,
`npm run sentinel`, `npm run court -- …`, `npm run settle -- …`, `npm run drill`, `npm run demo` (one full epoch in
about 90 s), `npm run daemon` (one cycle every `CYCLE_MINUTES`; the testnet deployment runs every 30 minutes).
</details>

<details>
<summary><b>MCP server</b></summary>

[`.mcp.json`](.mcp.json) exposes Setoff to an MCP client: read epochs, open demo epochs as the observer and verify
receipts.

```bash
claude mcp add setoff -- npx tsx ops/src/mcp.ts
```
</details>

<details>
<summary><b>The inbox, post by post</b></summary>

```
 ┌──────────────────────────────────────────────────────────────────────────────────────────┐
 │ OPEN │ KEY×n │ SEALED … SEALED │ STATEMENT │ COSIGN×n │ qledger transfers │ PAID │ ALERT │
 └──────────────────────────────────────────────────────────────────────────────────────────┘
        │ batches (anchored ML-DSA-87)            │ any watcher                   │ members + watchtowers
        ▼                                         ▼                               ▼
   settlement receipts, withdrawals       fraud proofs (money layer)     statement checks (private layer)
```

Each Setoff post starts with `STF1` and a kind byte (open, epoch key, sealed obligation, statement, co-signature,
payment attestation, alert); see [`docs/PROTOCOL.md`](docs/PROTOCOL.md).
</details>

## Built with

QoreChain kits, used as published: [`@qorechain/sdk`](https://www.npmjs.com/package/@qorechain/sdk),
[`@qorechain/rdk`](https://www.npmjs.com/package/@qorechain/rdk),
[`@qorechain/qoreseal`](https://www.npmjs.com/package/@qorechain/qoreseal), `@qorechain/qoresign` (both signatures of
every evidence transaction re-verified locally), `@qorechain/qorescan`, `@qorechain/mcp`. Also `@noble/hashes`, `viem`,
`@cosmjs`, React and Vite, Foundry.

All code was written during the fest, from 28 November 2026; how it was built is in [`AI_USAGE.md`](AI_USAGE.md).
MIT licensed, see [LICENSE](LICENSE).

<p align="center"><img src="brand/setoff-mark-black.svg" alt="" width="44"></p>

<p align="center">
  <img src="docs/img/cover.png" alt="Setoff, the confidential STARK rollup on QoreChain: nobody sees the obligations, anyone can verify the netting." width="100%">
</p>

<p align="center">
  <b>Setoff — the confidential STARK rollup on QoreChain.</b> Nobody sees the obligations. Anyone can verify the netting.<br>
  <sub>Netting proven on chain by a post-quantum STARK: confidential epoch 19, <a href="evidence/stark-onchain.md"><code>0x79af99f6…1016</code></a>, verified by <code>NettingVerifier</code> on QoreChain's EVM (chain 9800)</sub>
</p>

<p align="center">
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml"><img alt="Live testnet check" src="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml/badge.svg"></a>
  <!-- n:claims.badge --><a href="PROOF.md"><img alt="claims proven on chain" src="https://img.shields.io/badge/claims_on_chain-69%2F69-1E5A43"></a><!-- /n -->
  <a href="evidence/stark-onchain.md"><img alt="netting STARK verified on chain" src="https://img.shields.io/badge/netting_STARK-verified_on_chain-1E5A43"></a>
  <img alt="ML-DSA-87" src="https://img.shields.io/badge/signatures-ML--DSA--87-12261F">
  <img alt="ML-KEM-1024" src="https://img.shields.io/badge/sealing-ML--KEM--1024-7E1D2A">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-56645D"></a>
</p>

<p align="center">
  <b><a href="JUDGES.md">Judge it in 5 minutes</a></b> ·
  <a href="#verify-it-yourself-without-a-key">Verify without a key</a> ·
  <a href="#netting-proven-on-chain">Netting STARK</a> ·
  <a href="#the-six-requirements">The six requirements</a> ·
  <a href="#the-numbers">Numbers</a> ·
  <a href="#we-attacked-it-on-testnet">Attacks</a> ·
  <a href="PROOF.md">Claims</a> ·
  <a href="THREAT_MODEL.md">Threat model</a> ·
  <a href="LIMITS.md">Limits</a>
</p>

---

**Setoff is a private clearing house on a post-quantum rollup.** Payment providers record what they owe each other all
day as obligations **sealed with ML-KEM-1024** (+ X25519) that only the current members can open. At the close they
**co-sign the net plan with ML-DSA-87**, and only the net transfers reach `setoff-1`, a native QoreChain `qledger-v1`
rollup with ML-DSA-87 anchors and fraud proofs. A **zero-knowledge STARK of the netting**, verified by `NettingVerifier`
on QoreChain's EVM, shows that the plan nets the sealed obligations without revealing them. A **ClearingCourt** on the
EVM lane enforces every promise, moved only by post-quantum signatures checked with `pqcVerify`.

**In one screen**

| | |
|---|---|
| The idea | firms owe each other all day; they record it **sealed** (ML-KEM-1024; hybrid ML-KEM-1024 + X25519 epoch keys since epoch 19), **co-sign** the net (ML-DSA-87), and only the net settles on a fraud-proof rollup |
| What proves the netting | a zero-knowledge, hash-based STARK (Keccak-256 FRI over Stark252, no elliptic curve, no trusted setup; 130 bits conjectured, about 76 proven classically; ≈ 65 / ≈ 38 against a quantum adversary in the QROM), verified on chain by `NettingVerifier`: confidential epoch 19 `0x79af99f6…1016` (18.0M gas), and **every epoch from 25, proven by the daemon in its cycle** (epoch 25 `0x8bde4195…a7ae`); a tampered proof is refused by the STARK itself (`InvalidProof`, `0x66e9ddf6…1b4a`) |
| What you can check | the six requirements: `npm run judge` → **6/6 PASS** in about 10 s with no key; <!-- n:claims.holding -->69/69<!-- /n --> numbered claims re-read from the chain (`npm run proof:check`) |
| What enforces it | ClearingCourt v6 on the EVM lane, moved only by ML-DSA-87 signatures (`pqcVerify`) and **refusing `lock`/`claim` on any statement whose netting is not proven** (`NettingNotProven`): margins, claims, a 2-of-3 watchtower quorum, an equivocation slash (90% burned) |
| What watches it | our watchtower won a fraud race from the mempool, and re-executes every batch of every qledger-v1 rollup on the testnet (<!-- n:fleet.reproduced -->2,263/2,263<!-- /n --> in the last audit) |
| What stays private | who owes whom, how much and why; sealed posts padded to one size since epoch 14; a member can disclose one obligation to an auditor, provably, and nothing else |

> Built for **Build Before Q-Day**, the QoreChain Developer Fest, **Protocol Builders** category. Everything below ran
> on the `qorechain-diana` testnet; every claim links to a transaction that `npm run proof:check` re-reads from the
> chain (every 6 hours in CI).

## Verify it yourself, without a key

No key and no account needed: everything is re-derived from the public chain.

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci
cd ops && npm run judge        # the six requirements, PASS/FAIL each, in about 10 s
npm run verify                 # outsider vs member view of the inbox, every batch re-executed, every receipt,
                               # the court, the anchors, and the PQ signature status of every evidence transaction
npm run proof:check            # the numbered claims of PROOF.md, re-read from the chain (C59–C61: the netting STARKs)
(cd ../contracts && forge build) && npm run bytecode   # the deployed contracts are exactly the code in contracts/src
cd .. && python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1 && .venv/bin/python tools/independent_check.py
                               # a second implementation, no shared code: every signature and anchor, and qledger-v1
                               # re-executed in Python (ML-DSA-44 included) to every batch's state and withdrawals root
```

<details>
<summary>What the public sees, and what a member sees, from the same inbox</summary>

```
$ npm run verify
1. As an outsider (no key)
  ✓ epoch 2: no obligation readable without a key
2. As the observer (published key)
  ✓ epoch 2: readable, 4 valid obligations (each signed ML-DSA-87 by its debtor)
  ✓ epoch 2: a statement equal to the one recomputed from the sealed obligations
    (the first statement did not match: the watchtower posted 2 signed alert(s))
    4 obligations, 29.5 QOR gross → 2 payments, 12.5 QOR
3. Batches re-executed from the inbox
  ✓ batch 0 (finalized): state root 3b748a22b9f6… reproduced
4. Settlement receipts (ML-DSA-87 anchors, checked against chain state)
  ✓ batch 0: receipt valid (6/6 checks)
```
</details>

## The six requirements

| Requirement | How Setoff meets it | Best transaction | Check it yourself |
|---|---|---|---|
| **ML-DSA-signed batches** | every `setoff-1` batch anchored with the operator's ML-DSA-87 key in its own submission (the standby submitter's batch is not anchored, see [failover](evidence/failover.md)) | batch 0 `561B7C12…51C6` | `npm run verify` §3–4 · [AnchorVerifier](evidence/anchor-verifier.md) |
| **Withdrawal** | a member's `qledger-v1` withdrawal paid on L1 after finality with its withdrawal proof against the batch's withdrawals root; margin leaves the court only with the member's ML-DSA-87 signature | `4D7A9C05…A4B1` | [withdrawal](evidence/withdrawal.md) · [court](evidence/court.md) |
| **Verified settlement receipt** | three verifiers: the RDK against chain state, the browser, and Solidity (`AnchorVerifier` records every anchored batch after `pqcVerify`, with a conflict latch); and the netting behind the settlement, verified on chain by `NettingVerifier` from a zero-knowledge STARK | `0x94285fa7…144d` · STARK `0x79af99f6…1016` | `npm run verify` §4–5 · [`evidence/receipts/`](evidence/receipts) (tampered copies fail) · [netting STARK](evidence/stark-onchain.md) |
| **Watchtower** | fraud proofs on the ledger (ours won the race from the mempool), statement checks on the private layer no outsider can do, signed alerts, payment attestations for court v5's 2-of-3 quorum | challenge `770E3EC1…9D95` (500 QOR reward) | [drill 3](evidence/fraud-drill-3.md) · [statement drill](evidence/statement-drill.md) |
| **ML-KEM data protection** | every obligation sealed under an epoch key sealed to each member's **registered** ML-KEM-1024 key (hybrid with X25519 since epoch 19); removed members cannot read new epochs; confidential epochs have no published reader | epoch key `F4D1CEAF…14B9` | `npm run verify` §1–2 · [member removal](evidence/member-removal.md) · [confidential epochs](evidence/confidential-epoch.md) |
| **Threat model** | adversaries, threats, what stops each one, a red-team round (17 findings, each fixed or documented) and 25 court and anchor attacks replayed against the deployed contracts | — | [`THREAT_MODEL.md`](THREAT_MODEL.md) · [`LIMITS.md`](LIMITS.md) · [red team](evidence/redteam.md) |

## Netting proven on chain

A confidential epoch's obligations are readable only by its members. Its net plan is still checkable by anyone: the
operator proves with a zero-knowledge STARK that the plan is the netting of `count` well-formed obligations between the
listed members, committed by a salted Poseidon commitment `C`, and signs (statement, `C`, RISC Zero image) with ML-DSA-87.
`NettingVerifier` checks both on QoreChain's EVM and marks the statement netting-proven. Hash-based only (Keccak-256,
SHA-256, modexp and `pqcVerify`): no elliptic curve, no pairing, no trusted setup.

| Step | Transaction | Result |
|---|---|---|
| Confidential epoch 19 (8 obligations): `proveStaged` | `0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016` | netting proven, 18,011,965 gas |
| A tampered copy (one trace value flipped) on demo epoch 24, **before** its honest proof, via `ProofProbe` | `0x66e9ddf6670280266b9e9f499c20e769943e7ad6b47cf8fe51faa83861881b4a` | refused by the STARK: `InvalidProof` recorded (then `0xf10328fb…181b` proves epoch 24) |
| `NettingGate.lock`, proven epoch 19 | `0x1275d57fc4632ebe2e4e8f1db8f91633adb32b893f4c8e86392bbf84b1eada2e` | court v5 margin locked |
| `NettingGate.lock`, unproven epoch 18 | `0x5e049813b2b6cc86266be50e759681f380c10894b4961307c38298928484cac3` | reverted `NettingNotProven` |
| Demo epoch 20 (8 obligations, readable with the published observer key): `proveStaged` | `0x4932e5cafbee1cdb08645a6e24ac4819134c6a51be41229a26fe0178b13e1593` | netting proven, 18,004,508 gas |
| Court v6 deployed: `lock`/`claim` require `NettingVerifier.proven` | `0x423d4859b2d48a8c53f2a81bb9cb77bcfa5cc295511552a43584627e7a0f4cc7` | `0x0c5cd829…8e26`, `firstEpoch` 25 |
| Confidential epoch 25, proven **by the daemon in its cycle**: `proveStaged` | `0x8bde4195a3ef3abced0fab02c8850a416633f19e915d1e57db29e33da10da7ae` | netting proven, 17,992,638 gas (156.4M with staging, 102 s, 17.6 QOR) |
| Court v6 `lock`, epoch 25 payment 0 | `0x7720f0abf80cc1dcd031fc6e0e869e70c6bd31bdebda6ec068c6618168cebfa3` | margin locked |
| Court v6 `lock`, epoch 26 payment 0, **before** its proof / after | `0xf9b764c131f3158594b2a6df51764306c7cdd0bb593a938fb90277378fe8a954` / `0x87a7a58c62f9790c01e99e1ad4abe5f290de841a3fec9c12c06f6a253549bf63` | reverted (`NettingNotProven`) / margin locked |

Security: 36 FRI queries at blowup 8 and 22 bits of grinding, 130 bits conjectured (ethSTARK), about 76 bits proven; against a quantum adversary (QROM, Grover on Fiat–Shamir) ≈ 65 conjectured, ≈ 38 proven;
the verifier is our code, tested, not audited. What it does not prove on chain (the link from `C` to the signed
obligations, which the operator's signature over `C` and the members' recomputation cover, no RISC Zero receipt being
published yet; inclusion) is in [LIMITS §3](LIMITS.md). The chain proves that *some* at most 16 well-formed committed
obligations net to the public plan.
Full record, gas and the zero-knowledge argument: [`evidence/stark-onchain.md`](evidence/stark-onchain.md);
format: [`docs/PROTOCOL.md`](docs/PROTOCOL.md) §3.12–3.13. No key needed: `npm run proof:check` re-reads these
transactions (claims C59–C61).

## The numbers

Every count below is generated, never typed: values in [`docs/numbers.json`](docs/numbers.json).

<!-- numbers:start -->

Measured at native height 10,961,641 (EVM block 10,961,641), 2026-11-29 09:26 UTC, by `npm run docs:numbers`; repo numbers re-counted by `npm run docs:check` in CI.

| What | Value |
|---|---|
| `setoff-1` batches | 48 submitted, 42 finalized; 47 ML-DSA-87 anchors on L1 |
| AnchorVerifier (Solidity, `pqcVerify`) | 47 `setoff-1` anchors recorded (`0xfb592327…`) |
| AnchorRegistry (any rollup) | 41 anchors of 16 rollups recorded; 35 (14 rollups) attested final by a watchtower quorum |
| Netting proven on chain (`NettingVerifier`) | 5 statements, epochs 19, 20, 24, 25, 26 ([evidence](evidence/stark-onchain.md)) |
| Epochs opened | 26 (latest 26): 16 demo (readable with the published observer key), 10 confidential |
| Daemon cycles logged | 17 in [`evidence/operations.jsonl`](evidence/operations.jsonl) (epochs 8–26) |
| Withdrawals executed on L1 | 24 `MsgExecuteWithdrawal` for `setoff-1` |
| ClearingCourt v6 | `lock`/`claim` only for netting-proven statements; bond 300 QOR; margins member-a 40, member-b 40, member-c 40 QOR; 2-of-3 watchtowers; `firstEpoch` 25 |
| Fleet audit | 2,263/2,263 batches of 16 qledger-v1 rollups reproduced (2,235 of 15 other rollups), 2026-11-28T20:01 UTC ([audit](evidence/fleet-audit.md)) |
| Claims | 69/69 hold at height 10,961,547, 2026-11-29 09:24 UTC ([PROOF.md](PROOF.md)) |
| Tests (declared in the test files) | core 31, ops 6, web 46, contracts 175 (Foundry), tools 11 (Python); 269 in all |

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

A daemon runs a clearing cycle on testnet every 30 minutes since 28 Nov 20:20 UTC (before that, irregularly while the
protocol was being changed; epoch 12 was a manual test run of the live demo). Every cycle is logged in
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
| Two earlier forged batches | rejected in the next block, bonds slashed (an outside watcher challenged first; our sentinel agreed in 614 ms) | [drill 1](evidence/fraud-drill-1.md) · [drill 2](evidence/fraud-drill-2.md) |
| Operator publishes a false net plan | every member refuses to co-sign, watchtowers post signed alerts | [statement drill](evidence/statement-drill.md) |
| A forged netting proof for a confidential epoch | `NettingVerifier` rejects it with `InvalidProof`, recorded on chain before the honest proof (`0x66e9ddf6…1b4a`); a malicious prover's consistently committed bad trace fails in Foundry and TypeScript; court v6 refuses `lock` before the proof (`0xf9b764c1…a954`); `NettingGate` refuses to lock for unproven epoch 18 (`NettingNotProven`, `0x5e049813…cac3`) | [netting STARK](evidence/stark-onchain.md) |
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

- the netting STARK proves on chain the arithmetic of the plan over the committed obligations; that the commitment
  holds the real, debtor-signed obligations rests on the operator's signature over it and the members' recomputation
  (no RISC Zero receipt is published yet). Proofs exist
  for every epoch from 25 (the daemon proves each one in its cycle) and for epochs 19 and 20; court v6 refuses
  `lock` and `claim` without the proof, courts v2–v5 (epochs 1–24) predate it (LIMITS §3);
- the court trusts a quorum of watchtowers for payment attestations, and **every role in this testnet deployment is run
  by us**: court v6's three watchtowers are `watchtower-3` and `watchtower-4`, which have their own seeds, and
  `watchtower` (shared testnet seed), so every 2-of-3 quorum includes an independently seeded key; still one machine,
  so the quorum shows the mechanism, not independent operators (LIMITS §4);
- a creditor recovers at most the debtor's margin; the operator can censor an obligation, but not silently.

## Beyond our rollup

- **The netting STARK off chain too.** A RISC Zero succinct receipt of the same epoch states that `C` commits to the
  debtor-signed obligations folding to the statement's `obligationsHash` ([evidence](evidence/stark-netting.md)).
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
| ClearingCourt v6 (active) | `0x0c5cd829c6d65dbcf01bce0a826f085a10928e26`: `lock`/`claim` only for netting-proven statements, `firstEpoch` 25, three watchtowers, quorum 2; earlier epochs on v5 `0x9f4ab698…d535` (13–24), v4 `0xCed7212d…a5Ab`, v3 `0x1b7aad76…6bc1` and v2 `0xa0d02549…6366` |
| AnchorVerifier | `0xfb59232790d3ed23117c59e61d3d10c8bce35984` (creator key pinned at deployment, conflict latch) |
| AnchorRegistry | `0x77c0b7128fe92b450cb0a87e98560749f549589d` |
| NettingVerifier | `0x49e3f5bddb228d510a94b7311426dc5302b9d4b1` (verifies the netting STARK; operator key and RISC Zero image pinned) · NettingGate `0x546c46b64acec2e8f7b3b4f29ed5e4109f8d0a3b` (retired: in front of v5 only) |
| Operator | `qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5` |
| Watchtowers in court v6 | `qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr` (watchtower-3, own seed), `qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h` (watchtower-4, own seed), `qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv` (shared seed) |
| Other watchtower | `qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj` (watchtower-2, shared seed; in court v5's set) |

Everything else is in [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json), and the deployed
bytecode is checked against the source in CI.

## More

<details>
<summary><b>Repository</b></summary>

| Path | What | Tests (declared in the test files) |
|---|---|---|
| [`core/`](core) | the protocol: encodings, ML-DSA-87 signing, netting, sealed posts, inbox replay | <!-- n:tests.core -->31<!-- /n -->, shared vectors |
| [`contracts/`](contracts) | `ClearingCourt`, `AnchorVerifier`, `AnchorRegistry`, fail-closed `pqcVerify` / `pqcKeyStatus` | <!-- n:tests.contracts -->175<!-- /n --> Foundry, incl. invariants and fuzzing |
| [`ops/`](ops) | operator, members, watchtowers, mempool sentinel, fleet watch, court client, drills, `verify`, `proof`, `docs:numbers`, daemon, MCP | <!-- n:tests.ops -->6<!-- /n --> + live checks |
| [`web/`](web) | the app | <!-- n:tests.web -->46<!-- /n --> |
| [`tools/`](tools) | the independent Python check, with qledger-v1 re-executed in Python | <!-- n:tests.tools -->11<!-- /n --> unit (RDK vectors) + live checks |
| [`docs/`](docs) | [protocol](docs/PROTOCOL.md), [metrics](docs/METRICS.md), [numbers](docs/numbers.json), [CBOM](docs/cbom.cdx.json) | |
| [`evidence/`](evidence) | every drill and deployment ([index](EVIDENCE.md)), [`claims.json`](evidence/claims.json), the checked inbox archive | <!-- n:claims.total -->69<!-- /n --> claims |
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

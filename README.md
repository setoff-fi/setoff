<p align="center">
  <img src="docs/img/cover.png" alt="Setoff: payment firms owe each other all day. Only the difference settles." width="100%">
</p>

<p align="center">
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml"><img alt="Live testnet check" src="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml/badge.svg"></a>
  <a href="PROOF.md"><img alt="claims proven on chain" src="https://img.shields.io/badge/claims_on_chain-58%2F58-1E5A43"></a>
  <img alt="ML-DSA-87" src="https://img.shields.io/badge/signatures-ML--DSA--87-12261F">
  <img alt="ML-KEM-1024" src="https://img.shields.io/badge/sealing-ML--KEM--1024-7E1D2A">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-56645D"></a>
</p>

<p align="center">
  <b><a href="JUDGES.md">Judge it in 5 minutes</a></b> ·
  <a href="#verify-it-yourself-in-60-seconds">Verify without a key</a> ·
  <a href="#the-six-requirements">The six requirements</a> ·
  <a href="#we-attacked-it-on-testnet">Attacks</a> ·
  <a href="PROOF.md">58 claims</a> ·
  <a href="THREAT_MODEL.md">Threat model</a> ·
  <a href="LIMITS.md">Limits</a>
</p>

---

**Setoff is a private clearing house on a post-quantum rollup.** Payment providers record what they owe each other all
day as obligations **sealed with ML-KEM-1024** that only the current members can open. At the close they **co-sign the
net plan with ML-DSA-87**, and only the net transfers reach `setoff-1`, a native QoreChain `qledger-v1` rollup with
ML-DSA-87 anchors and fraud proofs. A **ClearingCourt** on the EVM lane makes every promise enforceable, and nothing
moves it but post-quantum signatures checked with `pqcVerify`.

**In one screen**

| | |
|---|---|
| The idea | firms owe each other all day; they record it **sealed** (ML-KEM-1024, hybrid with X25519), **co-sign** the net (ML-DSA-87), and only the net settles on a fraud-proof rollup |
| What it proves | the six requirements, `npm run judge` → **6/6 PASS** in ~10 s with no key; every claim re-read from the chain (`npm run proof:check`) |
| What enforces it | a court on the EVM lane moved only by ML-DSA-87 signatures (`pqcVerify`): margins, claims, a 2-of-3 watchtower quorum, an equivocation slash (90% burned) |
| What watches it | our watchtowers won a fraud race from the mempool, and re-execute every batch of every qledger-v1 rollup on the testnet (2,263/2,263), judging a new batch in milliseconds |
| What stays private | who owes whom, how much and why; a member can disclose one obligation to an auditor, provably, and nothing else |
| What is next | a post-quantum STARK of the netting, so anyone can check a confidential epoch ([work in progress](docs/PROTOCOL.md)) |

> Built for **Build Before Q-Day**, the QoreChain Developer Fest, **Protocol Builders** category. Everything below ran
> on the `qorechain-diana` testnet, and every claim links to a transaction that `npm run proof:check` re-reads from
> the chain (every 6 hours in CI).

<table>
<tr>
<td width="25%" align="center"><h3>88%</h3>of the value never moves<br><sub>8 obligations, 20.33 QOR → 2 transfers, 2.49 QOR</sub></td>
<td width="25%" align="center"><h3>591 ms</h3>to judge a forged batch from the mempool<br><sub>our challenge upheld in the next block</sub></td>
<td width="25%" align="center"><h3>0 bytes</h3>of an obligation readable without an epoch key<br><sub>who owes whom, how much, why: sealed (demo epochs are opened on purpose)</sub></td>
<td width="25%" align="center"><h3>16 rollups</h3>notarised on the EVM lane<br><sub>2,235 batches of 15 other rollups re-executed</sub></td>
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
chain never learns the gross flows or who owed whom what (it does see the net transfers; see [what an outsider learns](THREAT_MODEL.md#what-an-outsider-learns)). A daemon runs a clearing cycle on testnet every 30 minutes since 28 Nov 20:20 UTC (before that, irregularly while the protocol was being changed; epoch 12 was a manual test run of the live demo); `evidence/operations.jsonl` logs every cycle
([`evidence/operations.jsonl`](evidence/operations.jsonl); 1 QOR stands for 1,000 EUR).

<p align="center"><img src="docs/img/how.png" alt="How Setoff clears a cycle: oblige, seal, settle, watch, enforce" width="100%"></p>

| Step | What happens | Post-quantum primitive |
|---|---|---|
| ① Oblige | each debtor signs what it owes | **ML-DSA-87** |
| ② Seal | the obligation is sealed under the epoch key; the epoch key is sealed to each member's ML-KEM key **read from the on-chain KEM registry**; a new key at every membership change | **ML-KEM-1024** (QoreSeal) |
| ③ Settle | the operator signs the deterministic net plan (at most members − 1 payments); every member recomputes it and co-signs only if it matches; only the net transfers reach the ledger | **ML-DSA-87**, qledger transfers **ML-DSA-44**, batch anchors **ML-DSA-87** |
| ④ Watch | watchtowers re-execute every batch and challenge fraud, recompute every statement from the sealed obligations, sign alerts, attest real payments | **ML-DSA-87** |
| ⑤ Enforce | margin pays a creditor when a debtor defaults; a watchtower quorum cancels a false claim; an operator that signs two statements loses its bond | `pqcKeyStatus` + `pqcVerify` only |

The byte formats are normative in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Verify it yourself, without a key

No key and no account needed: everything is re-derived from the public chain.

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci
cd ops && npm run judge        # the six requirements, PASS/FAIL each, in about 10 s
npm run verify       # outsider vs member view of the inbox, every batch re-executed, every receipt,
                               # the court, the anchors, and the PQ signature status of every evidence transaction
npm run proof:check            # the 58 numbered claims of PROOF.md, re-read from the chain
(cd ../contracts && forge build) && npm run bytecode   # the deployed contracts are exactly the code in contracts/src
cd .. && python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1 && .venv/bin/python tools/independent_check.py
                               # a second implementation, no shared code: every signature and anchor, and qledger-v1
                               # re-executed in Python (ML-DSA-44 included) to every batch's state and withdrawals root
```

What the public sees, and what a member sees, from the same inbox:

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

## The six requirements

| Requirement | How Setoff meets it | Best transaction | Check it yourself |
|---|---|---|---|
| **ML-DSA-signed batches** | every `setoff-1` batch anchored with the operator's ML-DSA-87 key in its own submission | batch 0 `561B7C12…51C6` | `npm run verify` §3–4 · [AnchorVerifier](evidence/anchor-verifier.md) |
| **Withdrawal** | a member's `qledger-v1` withdrawal paid on L1 after finality with its withdrawal proof against the batch's withdrawals root; margin leaves the court only with the member's ML-DSA-87 signature | `4D7A9C05…A4B1` | [withdrawal](evidence/withdrawal.md) · [court](evidence/court.md) |
| **Verified settlement receipt** | three verifiers: the RDK against chain state, the browser, and Solidity (`AnchorVerifier` records every anchored batch after `pqcVerify`, with a conflict latch) | `0x94285fa7…144d` | `npm run verify` §4–5 · [`evidence/receipts/`](evidence/receipts) (tampered copies fail) |
| **Watchtower** | fraud proofs on the ledger (**ours won the race from the mempool**), statement checks on the private layer no outsider can do, signed alerts, payment attestations for a 2-of-3 court quorum (court v5) | challenge `770E3EC1…9D95` (500 QOR reward) | [drill 3](evidence/fraud-drill-3.md) · [statement drill](evidence/statement-drill.md) |
| **ML-KEM data protection** | every obligation sealed under an epoch key sealed to each member's **registered** ML-KEM-1024 key; removed members cannot read new epochs; confidential epochs have no published reader | epoch key `F4D1CEAF…14B9` | `npm run verify` §1–2 · [member removal](evidence/member-removal.md) |
| **Threat model** | adversaries, threats, what stops each one, a red-team round (17 findings, each fixed or documented) and 25 attacks replayed against the live court | — | [`THREAT_MODEL.md`](THREAT_MODEL.md) · [`LIMITS.md`](LIMITS.md) · [red team](evidence/redteam.md) |

## We attacked it on testnet

Every outcome is a transaction, including the races we lost.

| Attack | What stopped it | Evidence |
|---|---|---|
| Forged batch moving 43.5 QOR to the attacker | **our watchtower judged it from the mempool in 591 ms; our challenge upheld in the next block**, 500 QOR reward | [fraud drill 3](evidence/fraud-drill-3.md) |
| Two earlier forged batches | rejected in the next block, bonds slashed (another team's watcher was faster; our sentinel agreed in 614 ms) | [drill 1](evidence/fraud-drill-1.md) · [drill 2](evidence/fraud-drill-2.md) |
| Operator publishes a false net plan | every member refuses to co-sign, watchtowers post signed alerts | [statement drill](evidence/statement-drill.md) |
| Operator signs two plans for one epoch | members co-sign only the honest one; bond slashed on court v5 (epoch 17): 10% to the reporter, **90% burned**; the same evidence refused after a new bond (`AlreadySlashed`) | [court](evidence/court.md) |
| Debtor does not pay | creditor paid from the debtor's margin after the dispute window | [court](evidence/court.md) |
| Debtor posts a transfer it cannot fund | the ledger skips it; the watchtowers refuse to attest it; the claim is executed | [court](evidence/court.md) |
| One lying watchtower tries to cancel a valid claim | `QuorumNotMet` | [court](evidence/court.md) |
| Forged or replayed margin withdrawal | `BadMemberSignature`, `BadNonce` | [court](evidence/court.md) |
| A removed member reads the next epoch | cannot: the new epoch key is not sealed to it | [member removal](evidence/member-removal.md) |
| **Q-Day**: a classical key recovered from its public key | drains a classical (ecrecover) twin in 36 s; **the same stolen key is refused by the court and by the chain** | [Q-Day twin](evidence/qday-twin.md) |
| 25 more court and anchor attacks, replayed live | all 25 refused with the expected error, each next to an honest control | [red team](evidence/redteam.md) |
| The operator goes down | a bonded standby submitter keeps the rollup moving | [failover](evidence/failover.md) |


## Beyond our rollup

- **[A post-quantum STARK of the netting, verified on chain](evidence/stark-onchain.md).** For confidential epoch 19,
  `NettingVerifier` checked in Solidity a zero-knowledge, hash-based STARK (Keccak-256 FRI over Stark252, no elliptic
  curve, 130 bits conjectured) that the statement's plan is the netting of its 8 committed obligations, plus the
  operator's ML-DSA-87 signature binding the commitment to the statement and the RISC Zero guest of
  [§3.12](docs/PROTOCOL.md): tx `0x79af99f6…1016` (18.0M gas). A tampered copy reverted on chain, and `NettingGate`
  locks court margin only for proven statements. `npm run stark:onchain -- <epoch>`.
- **[`AnchorRegistry`](evidence/anchor-registry.md): a notary for every team.** Anyone can record any rollup's anchor:
  the contract rebuilds the v2 anchor bytes and checks the creator's ML-DSA-87 signature with `pqcVerify`. A
  watchtower quorum then attests that the batch **finalized**, so a contract can tell "signed" from "final"; a creator
  that signed two roots for one height is latched as conflicted. **41 anchors of 16 rollups recorded, 35 of them (14 rollups) attested final by our watchtowers.** Every record so far was sent by our relayer: the contract is open to anyone, no other team has used it yet.
- **Our watchtower checks the rest of the network.** [2,235 of 2,235](evidence/fleet-audit.md) batches of the 15 other
  qledger-v1 rollups with batches re-executed and reproduced, every one on the testnet, including a 21,858-entry inbox
  and posts wrapped in authz `MsgExec` that the RDK's reader cannot see (our second reader, `ops/src/inbox2.ts`); the
  mempool watch covers every qledger-v1 rollup.
- **Upstream.** [build-before-qday#1](https://github.com/qorechain/build-before-qday/pull/1): a workshop example, check any rollup's ML-DSA-87 anchors from Solidity, with a no-key live check. [qorechain-docs#1](https://github.com/qorechain/qorechain-docs/pull/1): Foundry cannot simulate the PQC
  precompiles, and how to deploy and test anyway. [qorechain-rdk#4](https://github.com/qorechain/qorechain-rdk/issues/4):
  failover loses settlement receipts, and a proposal to delegate anchor signing.
- **Out over IBC.** A member's settled QOR leaves QoreChain for Osmosis testnet over ICS-20, credited in about 15 s
  ([evidence](evidence/ibc-exit.md)).
- **Selective disclosure.** A member can hand an auditor one obligation of a confidential epoch, provably part of the
  co-signed statement, while the others stay sealed: `npm run disclose -- check …` ([evidence](evidence/disclosure.md)).
- **An MCP server** ([`.mcp.json`](.mcp.json)) so an AI agent can read epochs, open them as the observer and verify
  receipts: `claude mcp add setoff -- npx tsx ops/src/mcp.ts`.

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
| ClearingCourt v4 (active) | `0xCed7212d62f89582f2C13C8cc0c0C8c0EB19a5Ab`; earlier epochs on v3 `0x1b7aad76…6bc1` and v2 `0xa0d02549…6366` |
| AnchorVerifier | `0xfb59232790d3ed23117c59e61d3d10c8bce35984` (creator key pinned at deployment, conflict latch) |
| AnchorRegistry | `0x77c0b7128fe92b450cb0a87e98560749f549589d` |
| NettingVerifier | `0x49e3f5bddb228d510a94b7311426dc5302b9d4b1` (verifies the netting STARK; operator key and RISC Zero image pinned) · NettingGate `0x546c46b64acec2e8f7b3b4f29ed5e4109f8d0a3b` |
| Operator | `qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5` |
| Watchtowers | `qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv`, `qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj` |

Everything else is in [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json), and the deployed
bytecode is checked against the source in CI.

## What we do not claim

Stated plainly in [`LIMITS.md`](LIMITS.md). The main ones: the chain checks the netting arithmetic of proven epochs
but not that the proven obligations are the signed ones (the members, the watchtowers and an off-chain STARK do); the court trusts a quorum of watchtowers for payment attestations, and **in this testnet deployment
both court watchtowers, like every role, are run by us from one seed**, so the quorum shows the mechanism, not
independent operators (a third watchtower has its own seed, but it is still ours and outside the court's quorum); a creditor recovers at most the debtor's margin; the operator can censor an obligation, but not silently.

## Repository

| Path | What | Tests |
|---|---|---|
| [`core/`](core) | the protocol: encodings, ML-DSA-87 signing, netting, sealed posts, inbox replay | 16, shared vectors |
| [`contracts/`](contracts) | `ClearingCourt`, `AnchorVerifier`, `AnchorRegistry`, fail-closed `pqcVerify` / `pqcKeyStatus` | 137 Foundry, incl. invariants and fuzzing |
| [`ops/`](ops) | operator, members, watchtowers, mempool sentinel, fleet watch, court client, drills, `verify`, `proof`, daemon, MCP | 6 + live checks |
| [`web/`](web) | the app | 25 |
| [`tools/`](tools) | the independent Python check, with qledger-v1 re-executed in Python | 11 unit (RDK vectors) + 471 live checks |
| [`docs/`](docs) | [protocol](docs/PROTOCOL.md), [metrics](docs/METRICS.md), [CBOM](docs/cbom.cdx.json) | |
| [`evidence/`](evidence) | every drill and deployment, [`claims.json`](evidence/claims.json), the checked inbox archive | 58 claims |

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
about 90 s), `npm run daemon` (a cycle every two hours).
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
[`@qorechain/qoreseal`](https://www.npmjs.com/package/@qorechain/qoreseal), `@qorechain/qoresign` (both signatures of every evidence transaction re-verified locally),
`@qorechain/qorescan`, `@qorechain/mcp`. Also `@noble/hashes`, `viem`, `@cosmjs`, React and Vite, Foundry.

All code was written during the fest, from 28 November 2026; how it was built is in [`AI_USAGE.md`](AI_USAGE.md).
MIT licensed, see [LICENSE](LICENSE).

<p align="center"><img src="brand/setoff-mark-black.svg" alt="" width="44"></p>

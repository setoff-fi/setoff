<p align="center"><img src="brand/setoff-mark-on-black-1200.png" alt="Setoff" width="220"></p>

# Setoff

**Private clearing for post-quantum rollups.** Members record what they owe each other all day in sealed
ML-KEM-1024 posts that only the current members can open. Only each member's **net** position settles, in QOR, on a
QoreChain `qledger-v1` optimistic rollup whose batches are anchored with ML-DSA-87 and protected by fraud proofs. A
margin contract on the EVM lane pays creditors when a debtor defaults, and slashes an operator that signs two
different statements, using nothing but ML-DSA-87 signatures checked with `pqcVerify`.

Built for the QoreChain *Build Before Q-Day* fest, **Protocol Builders** track. Everything below ran on the testnet
`qorechain-diana`; every claim links to a transaction in [`evidence/`](evidence).


**Judging? Start with [`JUDGES.md`](JUDGES.md): five minutes, ten transactions, every PQ check located in the code.**

## Judge it in 60 seconds, without a key

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci
cd ops && npm run verify     # replays the public inbox as an outsider and as the published observer, re-executes
                             # every batch, verifies every receipt, reads the court and the AnchorVerifier, and checks
                             # that every evidence transaction carries a verified ML-DSA-87 signature
npm run proof:check          # re-reads the transaction behind each of the 46 claims in PROOF.md
npm run demo                 # (with a funded seed) one full clearing epoch on testnet in ~90 s
```

Second opinion, no shared code: `tools/independent_check.py` re-verifies every signed Setoff message and every anchor
with the pure-Python FIPS 204 implementation `dilithium-py` (86 checks, 0 failures; also run every 6 hours in CI).

## The six requirements, each with its best transaction

| Requirement | How Setoff meets it | Best transaction | Check it yourself |
|---|---|---|---|
| ML-DSA-signed batches | every `setoff-1` batch is anchored with the operator's ML-DSA-87 key in the same transaction | batch 0 `561B7C12…51C6` | `npm run verify` §3–4; [AnchorVerifier](evidence/anchor-verifier.md) |
| Withdrawal | a member's `qledger-v1` withdrawal, paid on L1 with its Merkle proof after finality | `4D7A9C05…A4B1` ([withdrawal](evidence/withdrawal.md)) | balance of `qor1jud6h285…utpue` |
| Verified settlement receipt | three verifiers: RDK against chain state, the browser, and Solidity (`AnchorVerifier` recorded all 10 anchors after `pqcVerify`) | `0x7ba16888…91ac` | `npm run verify` §4–5b; [`evidence/receipts/`](evidence/receipts) (tampered copies fail) |
| Watchtower | two watchtower keys with a 2-of-2 quorum in the court (both run by us from one seed in this demo, see [LIMITS §4](LIMITS.md)), members of every epoch: fraud proofs on the ledger (**ours won the race from the mempool**), statement checks on the private layer, signed alerts, payment attestations | challenge `770E3EC1…9D95` (500 QOR reward) | [drill 3](evidence/fraud-drill-3.md), [statement drill](evidence/statement-drill.md) |
| ML-KEM data protection | every obligation sealed under an epoch key that is sealed to each member's **registered** ML-KEM-1024 key; new key at each membership change | epoch key `F4D1CEAF…14B9` | `npm run verify` §1–2; [member removal](evidence/member-removal.md) |
| Threat model | adversaries, threats, what stops each one, a red-team round with every finding and its fix | — | [`THREAT_MODEL.md`](THREAT_MODEL.md), [`LIMITS.md`](LIMITS.md) |

Every claim above, and many more, is numbered in [`PROOF.md`](PROOF.md) with the transaction that proves it, and
re-read from the chain by `npm run proof:check`: 46 of 46 at the last run, and every 6 hours in CI.

## What only Setoff does

- **A private layer that only members can police.** Gross obligations never touch the chain in clear; members and the
  watchtowers recompute every statement from the sealed obligations and refuse a false one. No outside watcher can.
- **Multilateral netting with co-signatures.** N obligations become at most members − 1 payments (57–86% less value
  moved, [`docs/METRICS.md`](docs/METRICS.md)), and a debtor's co-signature is its enforceable promise to pay.
- **A court that only post-quantum signatures can move.** Margin, claims, disproofs, bond and the equivocation slash
  are all decided by ML-DSA-87 signatures checked with `pqcVerify`; the relayer that submits them can move nothing.
- **Membership epochs.** A removed member keeps past epochs and cannot read the next one, shown on testnet.
- **Attacked on testnet, in public.** Forged batches (3), a false statement, an equivocation, a default, a false
  claim, forged and replayed withdrawals: every outcome is in [`evidence/`](evidence), including the races we lost.

### A public good: AnchorRegistry

[`AnchorRegistry`](contracts/src/AnchorRegistry.sol) notarises on the EVM lane the post-quantum settlement anchors of
**every** rollup on qorechain-diana, not only ours. Anyone can record an anchor: the contract rebuilds the v2 anchor
message and checks the rollup creator's ML-DSA-87 signature with `pqcVerify`. A quorum of watchtowers then attests, with
ML-DSA-87, that the batch actually **finalized** with that root, so a contract on any team's side can tell "signed" from
"final"; a creator that signed two roots for one height is latched as conflicted forever. `npm run registry -- record`
and `npm run registry -- final` keep it filled ([`docs/PROTOCOL.md`](docs/PROTOCOL.md) §3.9).

| | |
|---|---|
| Rollup | [`setoff-1`](https://api-testnet.qore.host/qorechain/rdk/v1/rollup/setoff-1): custom profile, optimistic, `qledger-v1`, based sequencing, 10,000 QOR stake |
| ClearingCourt v4, active (EVM 9800) | `0xCed7212d62f89582f2C13C8cc0c0C8c0EB19a5Ab` (court-bound co-signatures, two watchtowers, quorum 2); v3 `0x1b7aad7641a6417006fb50d74eddaf2978726bc1` and v2 `0xa0d0254976df3a71cd7b169b0719b157826b6366` hold earlier epochs |
| AnchorVerifier (EVM 9800) | `0x0fcb82042b2faa232cfe66c269dd62844cb44ded` (with the conflict latch; the first one, `0xfeb1da6d…9988`, had none) |
| Testnet addresses | operator `qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5`, watchtowers `qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv` and `qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj`, all in [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json) |

## Who it's for

Payment providers that owe each other money every day: a card acquirer, a remittance operator and a consumer wallet
(in the live demo: **Halden Pay**, **Corvid Remit** and **Tessel Wallet**, fictional). Today each flow is a separate
transfer, and every transfer tells the world who pays whom, how much and why. In Setoff they record their flows as
sealed obligations all cycle long (card top-ups, refunds, remittance payouts, FX conversions, chargebacks) and settle
only the net, once per cycle. Cycle 8 on testnet: **8 obligations, 20,330 EUR of flows, settled by 2 transfers worth
2,490 EUR** (1 QOR stands for 1,000 EUR in the demo), and the chain never learns the gross flows or who traded with whom.
`npm run daemon` runs a cycle every two hours on testnet ([`evidence/operations.jsonl`](evidence/operations.jsonl)).

## Why

A clearing house nets many obligations into a few payments. It is also where the most sensitive data in finance
sits: who trades with whom, how much, and why. On a public chain that data is either exposed or kept off chain, and
in both cases it is signed and encrypted with keys a quantum computer will break.

Setoff keeps the gross flows private to the members, puts only the net on the ledger, and uses post-quantum
cryptography for every step that matters:

| Step | Primitive |
|---|---|
| An obligation (who owes whom, how much, memo) | signed by the debtor with ML-DSA-87, sealed with the epoch key |
| The epoch key | sealed to each member's registered ML-KEM-1024 key (QoreSeal), new at every membership change |
| The net payment plan | signed by the operator, co-signed by every member (ML-DSA-87) |
| Settlement | `qledger-v1` transfers signed by each debtor (ML-DSA-44), in batches anchored with ML-DSA-87 |
| Default, equivocation | ClearingCourt: `pqcKeyStatus` + `pqcVerify` on testnet; no classical key can move margin |

## What a member sees, and what the chain sees

The operator relays every sealed obligation, so the chain only shows "the operator posted a 4.8 KB blob".

```
$ npm run verify            # no key needed: replays the public inbox as an outsider and as the published observer
1. As an outsider (no key)
  epoch 2: 4 sealed posts, 2 statement(s), payments 2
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

## How it works

```
 member a ──┐ sign obligation (ML-DSA-87)        operator: one epoch key per membership,
 member b ──┼──────────────────────────────────▶ sealed to each member (ML-KEM-1024)
 member c ──┘                                    relays sealed obligations into the inbox
                                                           │
                        setoff-1 inbox (qledger-v1, based) ▼
 ┌──────────────────────────────────────────────────────────────────────────────────────────┐
 │ OPEN │ KEY×n │ SEALED … SEALED │ STATEMENT │ COSIGN×n │ qledger transfers │ PAID │ ALERT │
 └──────────────────────────────────────────────────────────────────────────────────────────┘
        │ batches (anchored ML-DSA-87)            │ any watcher                   │ members + watchtower
        ▼                                         ▼                               ▼
   settlement receipts, withdrawals       fraud proofs (money layer)     statement checks (private layer)
                                                                                  │
                                    ClearingCourt (EVM): margin, claims, disproofs, equivocation slash
```

- **Epochs.** The operator opens an epoch (members, settlement deadline), seals a fresh 32-byte epoch key to each
  member's on-chain ML-KEM-1024 key, and relays obligations sealed under it. A removed member cannot read later
  epochs; a new member cannot read earlier ones.
- **Netting.** At close the operator publishes the deterministic payment plan (at most members − 1 payments). Each
  member recomputes it from the sealed obligations it can read and co-signs only if it matches.
- **Settlement.** Debtors pay with ordinary `qledger-v1` transfers. The chain re-executes any challenged batch: a
  wrong batch is rejected and its submitter slashed, whoever challenges it.
- **Watchtower.** A member of every epoch without a position. It re-executes batches and challenges wrong ones, checks
  every statement against the sealed obligations (which no outside watcher can do), posts signed alerts, and attests
  each payment once its batch is final.
- **ClearingCourt.** Holds margin. A creditor claims an unpaid payment with the operator's statement and the debtor's
  co-signature; the debtor cancels it with the watchtower's payment attestation; otherwise the creditor is paid from
  the debtor's margin after the dispute window (longer than the rollup's challenge window). Two different statements
  signed by the operator for one epoch slash its bond. Margin and bond leave only with ML-DSA-87 signatures.

The byte formats are in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Ran on testnet

| What | Evidence |
|---|---|
| `setoff-1` created, keys registered, submitters bonded | [`evidence/setup.md`](evidence/setup.md) |
| Epoch 1: 6 sealed obligations (39.5 QOR) netted to 2 payments (7.25 QOR), co-signed, settled, batch anchored | [`evidence/epoch-1.md`](evidence/epoch-1.md) |
| **Our watchtower wins the fraud race**: forged batch 8 judged from the mempool in 591 ms, our challenge upheld in the next block, 500 QOR reward | [`evidence/fraud-drill-3.md`](evidence/fraud-drill-3.md) |
| Forged batch stealing 25.5 QOR rejected in the next block, rogue bond slashed | [`evidence/fraud-drill-1.md`](evidence/fraud-drill-1.md) |
| Second forged batch (36 QOR): rejected in the next block; our websocket sentinel reached the same verdict in 614 ms | [`evidence/fraud-drill-2.md`](evidence/fraud-drill-2.md) |
| False statement refused by every member, signed alerts, equivocation slashed in the court | [`evidence/statement-drill.md`](evidence/statement-drill.md) |
| Member removed: cannot read the new epoch | [`evidence/member-removal.md`](evidence/member-removal.md) |
| `pqcVerify` / `pqcKeyStatus` accept Setoff's signatures and members' keys | [`evidence/pqc-precompile-probe.md`](evidence/pqc-precompile-probe.md) |
| ClearingCourt: scoped relayer window, bond, margins, a claim on an unpaid net, an ML-DSA-87-signed margin withdrawal; a forged signature and a replayed nonce refused | [`evidence/court.md`](evidence/court.md) |
| Settlement receipts (and tampered copies that fail) | [`evidence/receipts/`](evidence/receipts) |
| **A public good for every team**: `AnchorRegistry` recorded 41 anchors of 17 rollups after an on-chain `pqcVerify`; 35 attested final by both watchtowers | [`evidence/anchor-registry.md`](evidence/anchor-registry.md) |
| **Our watchtower checks the whole network**: 185 of 185 batches of 14 other rollups re-executed and reproduced; the mempool watch covers all 17 | [`evidence/fleet-audit.md`](evidence/fleet-audit.md) |
| Failover: a bonded standby submitter keeps the rollup moving while the operator is down | [`evidence/failover.md`](evidence/failover.md) |
| A confidential epoch (no published reader) next to the public demo epochs | [`evidence/confidential-epoch.md`](evidence/confidential-epoch.md) |
| Payment providers settling every cycle: the operations daemon's log | [`evidence/operations.jsonl`](evidence/operations.jsonl) |
| Court v3 quorum: a lying watchtower alone cannot cancel a claim (`QuorumNotMet`) | [`evidence/court.md`](evidence/court.md) |

The full index is [`EVIDENCE.md`](EVIDENCE.md). Threats and limits: [`THREAT_MODEL.md`](THREAT_MODEL.md),
[`LIMITS.md`](LIMITS.md).


## Upstream

Problems we hit while building Setoff, sent back to QoreChain:

- [qorechain-docs#1](https://github.com/qorechain/qorechain-docs/pull/1): Foundry cannot simulate the PQC precompiles; deploy with `forge create`, mock them in tests, check against the node with an `eth_call` of the creation code.
- [qorechain-rdk#4](https://github.com/qorechain/qorechain-rdk/issues/4): failover loses settlement receipts (a standby's batch cannot be anchored); proposal to let the creator delegate anchor signing.
- For every team: the [`AnchorRegistry`](evidence/anchor-registry.md) notarises the anchors of all rollups after `pqcVerify`, and our watchtower re-executes the whole network ([fleet audit](evidence/fleet-audit.md)).

## Repository

| Path | What |
|---|---|
| [`core/`](core) | the protocol in TypeScript: encodings, ML-DSA-87 signing, netting, sealed posts, inbox replay (15 tests, shared vectors) |
| [`ops/`](ops) | operator, members, watchtower and its websocket sentinel, court client, drills, `verify`, `proof`, the inbox archive and the MCP server (6 tests) |
| [`contracts/`](contracts) | `ClearingCourt` and `AnchorVerifier` with fail-closed `pqcVerify` / `pqcKeyStatus` (112 Foundry tests incl. invariants and the core's vectors) |
| [`web/`](web) | the app: live rollup, the two views of the inbox (outsider / member), epochs, batches, the court and in-browser receipt checks (14 tests) |
| [`docs/cbom.cdx.json`](docs/cbom.cdx.json) | CycloneDX 1.6 CBOM of every algorithm Setoff uses (`npm run cbom:report` with QoreScan) |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | normative byte formats |
| [`PROOF.md`](PROOF.md), [`evidence/claims.json`](evidence/claims.json) | 46 numbered claims, each re-checked against the chain every 6 hours |
| [`evidence/`](evidence), [`deployments/`](deployments) | transactions, addresses, and the checked inbox archive [`evidence/inbox/`](evidence/inbox) |
| [`.mcp.json`](.mcp.json) | the Setoff MCP server for AI agents and developer tools |

## MCP

[`.mcp.json`](.mcp.json) registers the Setoff MCP server (`npx tsx ops/src/mcp.ts`, stdio). It serves every read-only
tool of [`@qorechain/mcp`](https://www.npmjs.com/package/@qorechain/mcp) plus Setoff's own, with no key:

| Tool | What it returns |
|---|---|
| `setoff_overview` | rollup status, inbox, latest batch, and every epoch as the public sees it |
| `setoff_epoch` | one epoch; `as: "observer"` opens the sealed obligations with the published observer key and recomputes the statement |
| `setoff_verify_receipt` | a batch's ML-DSA-87 settlement receipt, verified against live chain state |
| `setoff_deployment` | every address |
| `get_pq_status`, `get_transaction`, … | QoreChain's own read tools (hybrid-signature status of any transaction, blocks, accounts) |

Example: `claude mcp add setoff -- npx tsx ops/src/mcp.ts`, then ask "what did the members owe each other in epoch 2,
as the observer sees it?". The agent calls `setoff_epoch {"epoch": 2, "as": "observer"}` and gets the four decrypted
obligations, the recomputed payment plan, the co-signatures and the watchtowers' alerts.

## Run it

```bash
npm ci
npm test                         # core tests
cd contracts && git clone --depth 1 https://github.com/foundry-rs/forge-std lib/forge-std && forge test
cd ../ops && npm run verify      # read-only checks against qorechain-diana, no key needed
cd ../web && npm run dev         # http://localhost:5199, live data through the dev server's proxy
```

The web app's "Read as the demo member" button opens the epochs with the observer's published key.

Operating your own instance needs a funded testnet seed in `~/.config/setoff/testnet.mnemonic` (never in the repo):
`npm run setup`, then `npm run epoch -- open | oblige | close | cosign | deposit | pay | batch | status`,
`npm run watchtower`, `npm run sentinel`, `npm run court -- …`, `npm run settle -- …`, `npm run drill`.

## Built with

QoreChain kits, credited and used as published: [`@qorechain/sdk`](https://www.npmjs.com/package/@qorechain/sdk)
(hybrid signing, PQC key registration, EVM windows, unified accounts), [`@qorechain/rdk`](https://www.npmjs.com/package/@qorechain/rdk)
(rollup creation, `qledger-v1` execution, batches, fraud proofs, withdrawals, settlement receipts),
[`@qorechain/qoreseal`](https://www.npmjs.com/package/@qorechain/qoreseal) (ML-KEM-1024 envelopes, epoch keys, sealed
batches), `@qorechain/qoresign`, `@qorechain/qorescan` (CBOM report). Also `@noble/hashes`, `viem`, `@cosmjs`, React and Vite, Foundry and `forge-std`.

All code in this repository was written during the fest, from 28 November 2026. How it was built is in
[`AI_USAGE.md`](AI_USAGE.md).

## License

MIT, see [LICENSE](LICENSE).

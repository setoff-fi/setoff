# Setoff

**Private clearing for post-quantum rollups.** Members record what they owe each other all day in sealed
ML-KEM-1024 posts that only the current members can open. Only each member's **net** position settles, in QOR, on a
QoreChain `qledger-v1` optimistic rollup whose batches are anchored with ML-DSA-87 and protected by fraud proofs. A
margin contract on the EVM lane pays creditors when a debtor defaults, and slashes an operator that signs two
different statements, using nothing but ML-DSA-87 signatures checked with `pqcVerify`.

Built for the QoreChain *Build Before Q-Day* fest, **Protocol Builders** track. Everything below ran on the testnet
`qorechain-diana`; every claim links to a transaction in [`evidence/`](evidence).

| | |
|---|---|
| Rollup | [`setoff-1`](https://api-testnet.qore.host/qorechain/rdk/v1/rollup/setoff-1): custom profile, optimistic, `qledger-v1`, based sequencing, 10,000 QOR stake |
| ClearingCourt (EVM 9800) | [`0xa0d0254976df3a71cd7b169b0719b157826b6366`](https://explore.qore.network/address/0xa0d0254976df3a71cd7b169b0719b157826b6366) |
| Testnet addresses | operator `qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5`, watchtower `qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv`, members in [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json) |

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
| Forged batch stealing 25.5 QOR rejected in the next block, rogue bond slashed | [`evidence/fraud-drill-1.md`](evidence/fraud-drill-1.md) |
| Second forged batch (36 QOR): rejected in the next block; our websocket sentinel reached the same verdict in 614 ms | [`evidence/fraud-drill-2.md`](evidence/fraud-drill-2.md) |
| False statement refused by every member, signed alerts, equivocation slashed in the court | [`evidence/statement-drill.md`](evidence/statement-drill.md) |
| Member removed: cannot read the new epoch | [`evidence/member-removal.md`](evidence/member-removal.md) |
| `pqcVerify` / `pqcKeyStatus` accept Setoff's signatures and members' keys | [`evidence/pqc-precompile-probe.md`](evidence/pqc-precompile-probe.md) |
| ClearingCourt: scoped relayer window, bond, margins, a claim on an unpaid net, an ML-DSA-87-signed margin withdrawal; a forged signature and a replayed nonce refused | [`evidence/court.md`](evidence/court.md) |
| Settlement receipts (and tampered copies that fail) | [`evidence/receipts/`](evidence/receipts) |

The full index is [`EVIDENCE.md`](EVIDENCE.md). Threats and limits: [`THREAT_MODEL.md`](THREAT_MODEL.md),
[`LIMITS.md`](LIMITS.md).

## Repository

| Path | What |
|---|---|
| [`core/`](core) | the protocol in TypeScript: encodings, ML-DSA-87 signing, netting, sealed posts, inbox replay (12 tests, shared vectors) |
| [`ops/`](ops) | operator, members, watchtower and its websocket sentinel, court client, drills and `verify` against the testnet |
| [`contracts/`](contracts) | `ClearingCourt` with fail-closed `pqcVerify` / `pqcKeyStatus` (68 Foundry tests incl. invariants and the core's vectors) |
| [`web/`](web) | the app: live rollup, the two views of the inbox (outsider / member), epochs, batches and in-browser receipt checks |
| [`docs/cbom.cdx.json`](docs/cbom.cdx.json) | CycloneDX 1.6 CBOM of every algorithm Setoff uses (`npm run cbom:report` with QoreScan) |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | normative byte formats |
| [`evidence/`](evidence), [`deployments/`](deployments) | transactions and addresses |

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

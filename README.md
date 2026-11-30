<p align="center">
  <img src="docs/img/cover.png" alt="Setoff, the confidential STARK rollup on QoreChain: no outsider sees the obligations, anyone can verify the netting." width="100%">
</p>

<p align="center">
  <b>Setoff — the confidential STARK rollup on QoreChain.</b><br>
  <sub>payment companies settle only what they net out to; the debts stay encrypted, and a proof checked on chain shows the payments are right</sub><br>
  No outsider sees the obligations. Anyone can verify the netting.
</p>

<p align="center">
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/setoff-fi/setoff/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml"><img alt="Live testnet check" src="https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-56645D"></a>
</p>

Payment companies that owe each other money every day record each debt as an encrypted obligation on the QoreChain
testnet and pay only the net. A STARK checked on chain shows the net payments are exactly what the obligations add up
to. The demo runs six fictional companies (Halden Pay, Corvid Remit, Tessel Wallet, Marlow Bank, Pellam Payroll,
Quillon Exchange).

## What's live now

From epoch 55, on QoreChain's EVM ([`deployments/qorechain-diana.json`](deployments/qorechain-diana.json)):

| Contract | Address | What it does |
|---|---|---|
| Court v11 | `0x75d920f0e3acf2b4984adef2995dbb0a215e4c3d` | Holds each member's margin; locks or claims a net payment only after its netting is proven; 2-of-4 watchtower quorum |
| `NettingVerifierV6` | `0x1b0d35e50d12f5df8412f0e1c44562fea349e560` | Checks the netting STARK and every member's ML-DSA-87 co-signature (`pqcVerify`); the proof names no debtor |
| `MemberKeys` | `0x7ea028a55693ac66d87549e6540c77c246226759` | Which ML-DSA-87 key signs for each member in each epoch; a rotation is signed by the old key |
| `WatchtowerBond` | `0xb87c13c923ec887e7c1138c832669533f437551a` | Open, slashable watcher bonds; anyone can slash an equivocation |
| `AnchorRegistry` | `0x77c0b7128fe92b450cb0a87e98560749f549589d` | Owner-less notary of any rollup's ML-DSA-87 anchors, final after a watchtower quorum |

The rollup is `setoff-1` (qledger-v1, native); netting proven on chain for <!-- n:netting.coverage -->35 of 59<!-- /n --> epochs so far.
Older courts and verifiers: [History](docs/HISTORY.md).

## Start here

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge   # no key, about two minutes
```

The six requirements checked against the chain, PASS or FAIL each. Then:

1. **[JUDGES.md](JUDGES.md)**: one transaction and one `npm run judge` line per requirement.
2. **[The live app](https://setoff-fi.github.io/setoff/)**: a recording of the chain, stamped with its time; it verifies the STARK proofs in your browser.
3. **[What we do not claim](#what-we-do-not-claim)**, in full in [LIMITS.md](LIMITS.md).

## How it works

**The demo.** A daemon clears one epoch per cycle, 30 minutes apart, when it runs (not always): <!-- n:daemon.cycles -->37<!-- /n --> cycles logged in [`evidence/operations.jsonl`](evidence/operations.jsonl), the last one <!-- n:daemon.last -->epoch 58, started 2026-11-30 11:43 UTC<!-- /n -->. 1 QOR stands for 1,000 EUR.

Every signature the protocol checks is post-quantum (QoreChain's native transactions are hybrid; the EVM relayer that
carries data and QOR signs classically), and every encryption uses ML-KEM-1024 (with X25519 since epoch 19).

1. Each debt is an **obligation**, signed by its debtor with ML-DSA-87 and **sealed** with ML-KEM-1024 to the keys
   the **members** registered on QoreChain. A clearing round is an **epoch**. Each debtor posts its own; the
   **operator** reads them all (LIMITS §1), so "no outsider" means the public, the chain and non-members.
2. The operator signs a **statement**: the few net payments that settle the epoch. Each member recomputes them and a
   commitment **`C`** to the obligations and each member's **debt-set root** (its own from the obligations it signed),
   and **co-signs** `C`, the roots and the member list with ML-DSA-87.
3. The operator proves with a **STARK** (hash-based: no trusted setup, no elliptic curve) that the payments are the
   netting of the obligations behind `C` and that each member's debts are exactly those in its root, without naming any
   debtor. **`NettingVerifierV6`** checks the STARK and every member's co-signature with the chain's `pqcVerify`,
   against the key `MemberKeys` assigns for the epoch; the **court** (court v11, which holds each member's margin)
   refuses to lock or claim a payment until that check has passed.
4. The payments settle on **`setoff-1`**, a qledger-v1 rollup on QoreChain: every batch the operator submits carries
   its ML-DSA-87 signature (an **anchor**; <!-- n:rollup.anchored -->107 of 108<!-- /n --> batches anchored,
   without an anchor: <!-- n:rollup.unanchored -->batch 15, submitted by the standby submitter `qor166qka3q5…`<!-- /n -->, [failover](evidence/failover.md)),
   and any **watchtower** can overturn a wrong batch with a fraud proof.

**What the chain proves:** the netting of the obligations every member attested to, each debtor having signed its own
debt set, for <!-- n:netting.coverage -->35 of 59<!-- /n --> epochs so far ([why not the others](docs/HISTORY.md#epochs-not-proven-and-why)).
**What it does not:** that the proven obligations are all of the epoch's. Since epoch <!-- n:posting.since -->52<!-- /n -->
each debtor posts its own, and members refuse a statement that omits one they sent or received (LIMITS §3, §5).

**What the chain sees:** the net payments, each sealed post's poster (so who owes and how many obligations), `C`, the
roots and who co-signed. Not the amounts, creditors or memos. The STARK is honest-verifier zero-knowledge relative to
its public inputs, [argued for V6](evidence/stark-onchain.md#zero-knowledge-for-v6-what-changes-from-v5s-argument),
not proven.

**Capacity and security.** 8 trading members and 64 obligations per epoch (Foundry-tested); on chain so far, at most
<!-- n:members.max -->6<!-- /n --> trading members (epochs <!-- n:members.maxEpochs -->43–44, 51–59<!-- /n -->).
128 bits classically, 85 against a quantum adversary as a heuristic, not a proven bound ([derivation](docs/SECURITY.md)).

## Verify it yourself, without a key

```bash
cd ops && npm run judge        # the six requirements, PASS/FAIL each, in about two minutes
npm run verify                 # outsider vs member view of the inbox, every batch re-executed, every receipt, the court, the anchors
npm run proof:check            # every transaction cited in PROOF.md, re-read from the chain
npm run races                  # every fraud race on setoff-1: forger, winning challenger, ours or not
(cd ../contracts && forge build) && npm run bytecode   # the deployed contracts are exactly the code in contracts/src
cd .. && python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1 && .venv/bin/python tools/independent_check.py
.venv/bin/python tools/stark_verify.py --all   # a second implementation (Python, same team, no shared code): signatures, anchors, qledger-v1, the STARK
```

**[Judge it in 5 minutes](JUDGES.md)** · [Evidence](EVIDENCE.md) · [Claims and transactions](PROOF.md) ·
[Netting STARK](evidence/stark-onchain.md) · [Threat model](THREAT_MODEL.md) · [Limits](LIMITS.md) ·
[Protocol](docs/PROTOCOL.md) · [History](docs/HISTORY.md)

## The six requirements

| Requirement | How Setoff meets it | Best transaction | Check it yourself |
|---|---|---|---|
| **ML-DSA-signed batches** | every batch the operator submits is anchored with its ML-DSA-87 key in its own submission (<!-- n:rollup.anchored -->107 of 108<!-- /n -->; without an anchor: <!-- n:rollup.unanchored -->batch 15, submitted by the standby submitter `qor166qka3q5…`<!-- /n -->, see [failover](evidence/failover.md)) | batch 0 `561B7C12…51C6` | `npm run verify` §3–4 · [AnchorVerifier](evidence/anchor-verifier.md) |
| **Withdrawal** | a member's `qledger-v1` withdrawal paid on L1 after finality with its proof against the batch's withdrawals root (<!-- n:withdrawals -->73<!-- /n --> so far); margin leaves the court only with the member's ML-DSA-87 signature | batch 74, member-d's own key: `8401C1B8…FD34` | [withdrawal](evidence/withdrawal.md) · [court](evidence/court.md) |
| **Verified settlement receipt** | three verifiers: the RDK against chain state, the browser, and Solidity (`AnchorVerifier` records every anchored batch after `pqcVerify`, with a conflict latch); the netting behind it verified on chain by `NettingVerifierV6` since epoch 55 (`NettingVerifierV5` for 43–54) | `0x94285fa7…144d` · STARK `0xf8ddb876…9836` (epoch 55) | `npm run verify` §4–5 · [`evidence/receipts/`](evidence/receipts) (tampered copies fail) |
| **Watchtower** | fraud proofs on the ledger (<!-- n:races.summary -->every forged batch is one of our drills; our watchers won 8 of 13, other watchers 5; since the gas-price ordering fix ours won 7 of 8<!-- /n -->: [every race](evidence/fleet-races.md)), statement checks on the private layer, signed alerts, payment attestations for court v11's 2-of-4 quorum; **`watchtower-ci`** on GitHub's runners with its own seed; the **fleet watcher** on every active optimistic rollup of the chain | challenge `770E3EC1…9D95` (batch 8) · same-block challenge `C85E6679…` (batch 75) | [drill 3](evidence/fraud-drill-3.md) · [fleet races](evidence/fleet-races.md) · [statement drill](evidence/statement-drill.md) · [watchtower-ci](evidence/watchtower-ci.md) |
| **ML-KEM data protection** | every obligation sealed under an epoch key sealed to each member's **registered** ML-KEM-1024 key (hybrid with X25519 since epoch 19); removed members cannot read new epochs; sealed posts have one size since epoch 14 (LIMITS §18) | epoch key `F4D1CEAF…14B9` | `npm run verify` §1–2 · [member removal](evidence/member-removal.md) · [confidential epochs](evidence/confidential-epoch.md) |
| **Threat model** | adversaries, threats, what stops each one, a red-team round (17 findings, each fixed or documented) and 25 court and anchor attacks replayed against the deployed contracts | — | [`THREAT_MODEL.md`](THREAT_MODEL.md) · [`LIMITS.md`](LIMITS.md) · [red team](evidence/redteam.md) |

Every drill's forged batch is ours (the `rogue` submitter of the deployments file); the other watchers in the race
record are watchers on the network we do not run.

## Netting proven on chain

**Since epoch 55: court v11 and `NettingVerifierV6`** (`0x1b0d35e5…e560`; [design](docs/V6-DESIGN.md)). The STARK
names no obligation's debtor: each member slot has a salted debt-set root, every member signs one cosign6 over `C`
(two field elements) and all eight roots, its own computed from the obligations it signed, and the STARK proves every
slot is in its debtor's root and no other. What still shows: the sealed posts' posters (each debtor posts its own, so the
inbox shows who posted and how many obligations each), the nets, who co-signed.

| Step (court v11 `0x75d920f0…4c3d`) | Transaction | Result |
|---|---|---|
| Court v11 `lock`, epoch 55, **before** the proof, through RevertProbe | `0x269e83d41390d75c4e8950dd51afbdf260701bf9b608a89e5ccce356514b02d5` | refused, `NettingNotProven` |
| Epoch 55's proof with two members' debt-set roots swapped, every member co-signing the swapped set | `0x0f8bdf721aeadcaded56a31bec6f8366d3d6437c2037925d5112e97ffaf0ba9c` | refused, `InvalidProof` |
| **Confidential epoch 55, 6 trading members, 16 obligations**: `proveStaged` (STARK v6 + operator + six cosign6) | `0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836` | netting proven, 25.3M gas with the real `pqcVerify` (220M staging) |
| Demo epoch 56, 6 trading members, 27 obligations | `0x0b20aacc92b89983d0fad13b598334d9f437996f27fb024065549b0306710040` | netting proven, 25.3M gas |

<details>
<summary>History: epochs 43–54, court v10 and <code>NettingVerifierV5</code></summary>

Court v10 and `NettingVerifierV5` (`0x9bf73f42…d1b9`). The STARK's public inputs also carried every
obligation's leaf and debtor; each debtor's ML-DSA-87 signature over its leaf is checked with `pqcVerify` by
`DebtorSignatures` (`0xd7f12399…aae1`) before the proof, which is refused without it; every key comes from `MemberKeys`;
a refusal's reason is recorded on chain by `RevertProbe` (`0x9fae7868…2478`) as a `CallRefused` event.

| Step (court v10 `0x0e057831…2a6f`) | Transaction | Result |
|---|---|---|
| Court v10 `lock`, epoch 43, **before** the proof, through RevertProbe | `0x66b2b5b2d349f75681db91076b4393f560d684e4723b1dc8bfcef1f173df4ada` | refused; the event carries `NettingNotProven(0x86e7fb8b…2905)` |
| A forged debtor signature (member-b's key over member-a's leaf) | `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` | refused, `BadDebtorSignature` |
| The staged proof without the debtors' signatures | `0x880ce88c1e622373c2848a43ad9b3d47ef82e3bad67bea823b9af91f31b58a51` | refused, `MissingDebtorSignature(0, …)` |
| **Confidential epoch 43, 6 trading members, 30 obligations**: `proveStaged` (STARK v5 + operator + six co-signatures + 30 attested debtor signatures) | `0x56de493f991242a3f41b6fd4b8165678b7babd59d52ba69cb872e6e7c7426964` | netting proven, 24.7M gas (208M staging); five payments locked after |
| Confidential epoch 44, member-f signing with its rotated key (`MemberKeys` from epoch 44) | `0x0454c197ffa4d1dd0205c9dcffc674af1b2546f46dcba81ac19af5f0e0028f2d` | netting proven; member-f's old key refused by `DebtorSignatures` (`0x3a55404f…430b`) and the court (`0x424f8534…32ef`, `BadCosignature`) |

Before epoch 43 the debtors' signatures were checked by members only (LIMITS §3). V5's epochs: ≈ 125.5 bits
classically, ≈ 83.6 quantum (heuristic).

</details>

Record: [`evidence/stark-onchain.md`](evidence/stark-onchain.md), [`evidence/key-rotation.md`](evidence/key-rotation.md).
Hash-based only (Keccak-256, SHA-256, modexp and `pqcVerify`): no elliptic curve, no pairing, no trusted setup. The
verifier is our code, reviewed internally ([audit](evidence/stark-audit.md)), not externally audited. Earlier
verifiers (V1 to V4, courts v6 to v9) step by step, and the off-chain RISC Zero receipts of epochs 29 and 19:
[History](docs/HISTORY.md).

## The numbers

Every count below is generated, never typed: values in [`docs/numbers.json`](docs/numbers.json).

<!-- numbers:start -->

Measured at native height 11,029,225 (EVM block 11,029,225), 2026-11-30 12:53 UTC, by `npm run docs:numbers`; repo numbers re-counted by `npm run docs:check` in CI.

| What | Value |
|---|---|
| `setoff-1` batches | 108 submitted, 106 finalized; 107 ML-DSA-87 anchors on L1; every batch the operator submitted is anchored (107 of 108; without an anchor: batch 15, submitted by the standby submitter `qor166qka3q5…`) |
| AnchorVerifier (Solidity, `pqcVerify`) | 107 `setoff-1` anchors recorded (`0xfb592327…`) |
| AnchorRegistry (any rollup) | 74 anchors of 16 rollups recorded; 66 (15 rollups) attested final by a watchtower quorum |
| Netting proven on chain (every `NettingVerifier`) | 35 of 59 epochs proven, 35 statements (not proven: 1–18, 21–23, 30, 32, 38): V1 epochs 19, 20, 24, 25, 26, 27, 28; V2 epochs 29, 31, 33, 34; V3 epochs 35, 36; V4 epochs 37, 39, 40, 41, 42; V5 epochs 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54; V6 epochs 55, 56, 57, 58, 59 ([evidence](evidence/stark-onchain.md)) |
| Epochs opened | 59 (latest 59): 34 demo (readable with the published observer key), 25 confidential; trading members (from the openings): 6 in every epoch since 51, at most 6 (epochs 43–44, 51–59) |
| Daemon cycles logged | 37 in [`evidence/operations.jsonl`](evidence/operations.jsonl) (epochs 8–58; last cycle started 2026-11-30 11:43 UTC) |
| Net payments applied by qledger | 137 of 146 (426.52 of 454.17 QOR), inbox re-executed entry by entry; not applied: 5#0, 5#1, 6#0, 47#1, 59#0, 59#1, 59#2, 59#3, 59#4; 19 paid late ([late payments](evidence/late-payments.md)) |
| Net payments settled (ledger or court, from the chain) | 141 of 146 net payments accounted for: 137 on the ledger (19 of them late), 0 by the court from margin, 4 drill defaults (court drills, each claim executed from the debtor's margin: 5#0 by court v3 `0xd54033c2…fe0c`; 5#1 by court v3 `0xc3412a8d…2a02` and again court v4 `0x5b57d3e2…be77`; 6#0 by court v4 `0x50af1ff1…bc0b`; 47#1 by court v10 `0x92e2f287…00b3`); not accounted for: 59#0, 59#1, 59#2, 59#3, 59#4 |
| Who posted the proven obligations | since epoch 52 each debtor posts its own obligation (134 of 134 proven obligations posted by their own debtor, read from each sealed post's poster); V5 epochs 43–51: relayed by the operator |
| Fraud races on `setoff-1` | 13 batches rejected after a fraud proof: every forged batch is one of our drills; our watchers won 8 of 13, other watchers 5; since the gas-price ordering fix ours won 7 of 8 ([every race](evidence/fleet-races.md)) |
| Withdrawals executed on L1 | 73 `MsgExecuteWithdrawal` for `setoff-1` |
| ClearingCourt v11 (live) | `lock`/`claim` only for netting-proven statements; bond 300 QOR; margins member-a 40, member-b 40, member-c 40, member-d 20, member-e 20, member-f 35 QOR (total 195 QOR); 2-of-4 watchtowers; `firstEpoch` 55 |
| Fleet audit | 2,731/2,731 batches of 16 qledger-v1 rollups reproduced (2,660 of 15 other rollups), 2026-11-29T15:56 UTC ([audit](evidence/fleet-audit.md)) |
| Claims | 134/134 hold at height 11,021,354, 2026-11-30 09:42 UTC ([PROOF.md](PROOF.md)) |
| Tests (declared in the test files) | core 79, ops 10, web 147, contracts 340 (Foundry), tools 46 (Python); 622 in all |

<!-- numbers:end -->

## We attacked it on testnet

Every outcome is a transaction, including the races we lost ([every race](evidence/fleet-races.md)).

| Attack | What stopped it | Evidence |
|---|---|---|
| Forged batch moving 43.5 QOR to the attacker (a drill: the forger is our own `rogue` submitter) | our watchtower judged it from the mempool in 591 ms (our sentinel's log); our challenge upheld in the next block, 500 QOR reward | [fraud drill 3](evidence/fraud-drill-3.md) |
| Operator publishes a false net plan | every member refuses to co-sign, watchtowers post signed alerts | [statement drill](evidence/statement-drill.md) |
| A forged netting proof, or an obligation whose debtor never signed it | `NettingVerifierV4` refuses a proof with every commitment consistent (`0x4ffb21ec…20c9`, `InvalidProof`); V5 refuses a forged debtor signature (`BadDebtorSignature`) and a proof without them (`MissingDebtorSignature`); V6 refuses a slot moved to another member's debt set even when every member co-signs it (`0x0f8bdf72…ba9c`, `InvalidProof`) | [netting STARK](evidence/stark-onchain.md) |
| A member's rotated-out key (court v10; court v11 reads the same `MemberKeys`) | from the rotation's epoch, the old key's leaf signature and co-signature are refused (`BadCosignature`) | [key rotation](evidence/key-rotation.md) |
| Operator signs two plans for one epoch | members co-sign only the honest one; bond slashed on court v5 (epoch 17): 10% to the reporter, 90% burned | [court](evidence/court.md) |
| Debtor does not pay | the relayer submitted member-e's claim on member-d's unpaid 2.5 QOR of epoch 47 (anyone may submit; the contract pays member-e); executed from member-d's margin after the dispute window (`0x92e2f287…00b3`) and paid out by `withdrawOwed` to member-e only (`0xe13b874b…2c58`); `execute` inside the window refused (`DisputeWindowOpen`) | [court v10](evidence/court-v10.md) |
| A claim on a payment the debtor made | court v10 cancels it with 2 of its 4 watchtowers' ML-DSA-87 attestations that the transfer is in a finalized batch (`0x17b18cbc…6444`) | [court v10](evidence/court-v10.md) |
| One lying watchtower, a forged or replayed margin withdrawal | `QuorumNotMet`; `BadMemberSignature`, `BadNonce` | [court](evidence/court.md) |
| **Q-Day**: a classical key recovered from its public key | drains a classical (ecrecover) twin in 36 s; **the same stolen key is refused by the court and by the chain** | [Q-Day twin](evidence/qday-twin.md) |
| 25 more court and anchor attacks, replayed live | all 25 refused with the expected error, each next to an honest control | [red team](evidence/redteam.md) |
| The operator goes down | a bonded standby submitter keeps batches moving (its batch carries no operator anchor); no new epoch clears until the operator is back (LIMITS §9) | [failover](evidence/failover.md) |

## What we do not claim

Stated plainly in [`LIMITS.md`](LIMITS.md). The main ones:

- **the operator reads every obligation** (it computes the proof); <!-- n:posting.text -->since epoch 52 each debtor posts its own obligation (134 of 134 proven obligations posted by their own debtor, read from each sealed post's poster)<!-- /n -->.
  Members co-sign only a statement that includes every obligation they sent or received; the STARK itself does not
  show inclusion;
- **who owes is not hidden**: since epoch 55 the proof names no debtor, but the sealed posts' posters still show who
  owes and how many obligations each posted (V5's proofs, epochs 43–54, named each obligation's debtor). The net
  payments are public; amounts, creditors and memos are not;
- **zero knowledge is argued, not proven**: honest-verifier, relative to the public inputs
  ([argued for V6](evidence/stark-onchain.md#zero-knowledge-for-v6-what-changes-from-v5s-argument));
- **every role in this testnet deployment is run by us** (operator, members, watchtowers, the `rogue` of the drills,
  the relayer). `watchtower-ci` runs on GitHub's runners, but we generated its seed and keep a copy, so it is not
  independent; court v11's 2-of-4 quorum shows the mechanism, not independent operators (LIMITS §4);
- **the secp256k1 relayer holds QOR in transit** (margins, watcher bonds);
- not every posted transfer is applied by qledger, and a creditor recovers at most the debtor's margin: <!-- n:payments.accounted -->141 of 146 net payments accounted for: 137 on the ledger (19 of them late), 0 by the court from margin, 4 drill defaults (court drills, each claim executed from the debtor's margin: 5#0 by court v3 `0xd54033c2…fe0c`; 5#1 by court v3 `0xc3412a8d…2a02` and again court v4 `0x5b57d3e2…be77`; 6#0 by court v4 `0x50af1ff1…bc0b`; 47#1 by court v10 `0x92e2f287…00b3`); not accounted for: 59#0, 59#1, 59#2, 59#3, 59#4<!-- /n --> (LIMITS §20);
- courts v4 to v9 pin keys and refuse a rotated one; only courts v10 and v11 read `MemberKeys` (LIMITS §16).

## Run your own watchtower

`cd ops && npm run join -- --name <you>` ([WATCHTOWER.md](WATCHTOWER.md): ten steps, Node 22, no Docker): your seed is
generated on your machine, your account registers its ML-DSA-87 key, bonds in `WatchtowerBond` from its own balance,
attests every new `setoff-1` batch after re-executing it, and challenges a wrong one with its own key. Independent
means a key generated on someone else's machine and never sent to us: its address is not in
[`deployments/qorechain-diana.json`](deployments/qorechain-diana.json), which lists every key we hold. **So far: none.**
Every bonded watcher is ours (`watchtower-3`, `watchtower-4`, `watchtower-ci`, the slashed throwaway, `team-test-1`).

## Beyond our rollup

- **[`WatchtowerBond`](evidence/watchtower-bonds.md)**: watchers bond QOR and sign verdicts on any rollup's batches;
  anyone slashes an equivocation or a contradiction of the creator's anchor (`pqcVerify`; 10% to the reporter, 90%
  burned). A throwaway that equivocated was slashed on chain (`0xfc200dc3…86d5`). Every bond so far is ours.
- **[`AnchorRegistry`](evidence/anchor-registry.md)**: a notary for any rollup's ML-DSA-87 anchors, with "final"
  attested by a watchtower quorum: <!-- n:registry.recorded -->74<!-- /n --> anchors of
  <!-- n:registry.rollups -->16<!-- /n --> rollups, <!-- n:registry.final -->66<!-- /n --> attested final. Every record so
  far was sent by our relayer; the contract is open to anyone.
- **Our watchtower checks the rest of the network**: <!-- n:fleet.other -->2,660 of 2,660<!-- /n --> batches of
  <!-- n:fleet.otherRollups -->15<!-- /n --> other qledger-v1 rollups re-executed and reproduced ([audit](evidence/fleet-audit.md)).
- **Upstream**: [build-before-qday#1](https://github.com/qorechain/build-before-qday/pull/1),
  [qorechain-docs#1](https://github.com/qorechain/qorechain-docs/pull/1), [qorechain-rdk#4](https://github.com/qorechain/qorechain-rdk/issues/4),
  [qorechain-rdk#5](https://github.com/qorechain/qorechain-rdk/issues/5) (watchtowers: same-block challenge ordering by gas price, challenge gas vs proof size, `pqc_verified` missing from the anchors REST view).
- **Out over IBC** to Osmosis testnet ([evidence](evidence/ibc-exit.md)); **selective disclosure** of one obligation
  to an auditor ([evidence](evidence/disclosure.md)); an **MCP server** (`claude mcp add setoff -- npx tsx ops/src/mcp.ts`).

## The app and the deployment

Live data from the chain: the two views of the inbox, each epoch, batches with in-browser receipt checks, the court,
the proofs, the drills and a **Network** page for every rollup on the testnet: `cd web && npm run dev` (port 5199).

| | |
|---|---|
| Rollup | `setoff-1`: optimistic, `qledger-v1`, based sequencing, 10,000 QOR stake; operator `qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5` |
| Court v11 (live; ClearingCourtV10's bytecode) | `0x75d920f0e3acf2b4984adef2995dbb0a215e4c3d`, `firstEpoch` 55, four watchtowers, quorum 2 |
| NettingVerifierV6 · MemberKeys | `0x1b0d35e50d12f5df8412f0e1c44562fea349e560` · `0x7ea028a55693ac66d87549e6540c77c246226759`; also `DebtorSignatures` (court v11) `0x9c4b103acfc8754ff5d0eb4b18d8e085b26bf8c3`, `RevertProbe` `0x9fae786877834f2bdb31f763e8ff584a162e2478` |
| Earlier (history) | court v10 `0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f` and V5 `0x9bf73f4289a65eff580be16469386e862571d1b9` (epochs 43–54); older: [History](docs/HISTORY.md) |
| AnchorVerifier · AnchorRegistry · WatchtowerBond | `0xfb59232790d3ed23117c59e61d3d10c8bce35984` · `0x77c0b7128fe92b450cb0a87e98560749f549589d` · `0xb87c13c923ec887e7c1138c832669533f437551a` |

Everything else is in [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json); the deployed bytecode is
checked against the source in CI. Repository: [`core/`](core) (<!-- n:tests.core -->79<!-- /n --> tests),
[`contracts/`](contracts) (<!-- n:tests.contracts -->340<!-- /n --> Foundry), [`ops/`](ops) (<!-- n:tests.ops -->10<!-- /n --> + live
checks), [`web/`](web) (<!-- n:tests.web -->147<!-- /n -->), [`tools/`](tools) (<!-- n:tests.tools -->46<!-- /n --> Python),
[`evidence/`](evidence) (<!-- n:claims.total -->134<!-- /n --> claims). Run your own instance: `npm ci && npm test`, then a
funded seed in `~/.config/setoff/testnet.mnemonic` and `npm run setup`, `npm run demo` (one epoch in about 90 s) or
`npm run daemon`.

## Built with

QoreChain kits, used as published: [`@qorechain/sdk`](https://www.npmjs.com/package/@qorechain/sdk),
[`@qorechain/rdk`](https://www.npmjs.com/package/@qorechain/rdk),
[`@qorechain/qoreseal`](https://www.npmjs.com/package/@qorechain/qoreseal), `@qorechain/qoresign`,
`@qorechain/qorescan`, `@qorechain/mcp`. Also `@noble/hashes`, `viem`, `@cosmjs`, React and Vite, Foundry. All code was
written during the fest, from 28 November 2026 ([`AI_USAGE.md`](AI_USAGE.md)). MIT licensed, see [LICENSE](LICENSE).

<p align="center"><img src="brand/setoff-mark-black.svg" alt="" width="44"></p>

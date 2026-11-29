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

**What it is.** A rollup on QoreChain where payment companies record what they owe each other as encrypted
obligations and pay only the net; a STARK checked on chain (court v10, `NettingVerifierV5`) shows the payments are the
netting; every signature it checks is ML-DSA-87 and every encryption ML-KEM-1024.

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge   # no key, about a minute
```

**[The six requirements, one transaction and one `npm run judge` line each: JUDGES.md](JUDGES.md)**

## How it works

**In plain words.** Payment companies that owe each other money every day record each debt as an encrypted note that
only the companies in that clearing round can read. Once per round they pay only the difference, on a public ledger,
and anyone can check on chain that those few payments are exactly what the notes add up to, without seeing a single
note. Every signature the protocol checks is post-quantum (QoreChain's native transactions are hybrid, and the EVM relayer that only carries data signs classically), and every encryption uses ML-KEM-1024 (combined with classical X25519
since epoch 19).

**How it works, each term defined once:**

1. Each debt is an **obligation**, signed by the debtor (since epoch 43 the debtor signs the obligation's **leaf**, a
   salted Poseidon hash of it, so the chain can check that signature without seeing the obligation) and **sealed** (encrypted) with ML-KEM-1024, a post-quantum
   encryption scheme, to the keys the companies (**members**) registered on QoreChain. A clearing round is an
   **epoch**. The **operator** relays the obligations and can read them (LIMITS §1): "no outsider" means the public,
   the chain and non-members.
2. The operator signs a **statement**: the few net payments that settle the epoch. Each member recomputes them and a
   commitment **`C`** to the obligations (one salted Poseidon hash), and **co-signs** `C` and the member list with
   ML-DSA-87, a post-quantum signature.
3. The operator proves with a **STARK** (a hash-based proof: no trusted setup, no elliptic curve, and it reveals
   nothing about the obligations) that the payments are the netting of the obligations behind `C`.
   **`NettingVerifierV5`**, a Solidity contract on QoreChain's EVM, checks the STARK, **every debtor's signature on
   each obligation's leaf** and every member's co-signature with the chain's `pqcVerify`, each against the key
   `MemberKeys` assigns for the epoch (so a rotated key is enforced); the **court** (`ClearingCourtV10`, court v10,
   which holds each member's margin) refuses to lock or claim a payment until that check has passed.
4. The payments settle on **`setoff-1`**, a rollup on QoreChain: each batch carries the operator's ML-DSA-87
   signature (an **anchor**), and any **watchtower** can overturn a wrong batch with a fraud proof.

**What the chain proves:** the netting of the obligations every member attested to, each signed by its debtor with
ML-DSA-87 (checked on chain since epoch 43, court v10), is correct, for
<!-- n:netting.coverage -->25 of 49<!-- /n --> epochs so far (`npm run judge` lists them; why the others are not:
[History](docs/HISTORY.md#epochs-not-proven-and-why)). **What it does not:** that the operator relayed every
obligation (LIMITS §5); before epoch 43 (verifiers V1 to V4) the debtors' signatures were checked by members only
([LIMITS §3](LIMITS.md)). V5 makes public who the debtor of each obligation is (not the creditor or the amount).
Capacity 8 trading members and 64 obligations per epoch (Foundry-tested); on chain so far, at most 6 members
(epochs 43, 44) and 36 obligations (demo epoch 40). Security of V4 and V5: ≈ 125 bits classically, ≈ 83.6 against a quantum adversary as a heuristic, not a proven
bound ([derivation](docs/SECURITY.md)).

## Verify it yourself, without a key

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci
cd ops && npm run judge        # the six requirements, PASS/FAIL each, in about a minute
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

## Run your own watchtower

Anyone can run a bonded Setoff watchtower with their own key in a few minutes, with no Docker and nothing to ask us
for but test QOR: `cd ops && npm run join -- --name <you>` ([WATCHTOWER.md](WATCHTOWER.md): ten steps, macOS or
Linux, Node 22). The seed is generated on your machine and stays there. Your account registers its ML-DSA-87 key,
opens its own EVM window limited to `WatchtowerBond`, bonds from its own balance, attests every new `setoff-1` batch
after re-executing it from the chain, and challenges a wrong batch with its own key. Our relayer is not involved.

**What counts as independent:** a watchtower whose key was generated on someone else's machine and never sent to us.
You can check this without trusting us: its address is not in
[`deployments/qorechain-diana.json`](deployments/qorechain-diana.json), which lists every key we hold, test watchers
included. Its `Bonded` event names the watcher itself as `from`, and its attestations are EVM transactions sent from
its own address (`npm run join -- --list`, `npm run join -- --name <you> --status`). The chain cannot show who is
behind an address. A key we generated on a second machine would pass the same checks, so we count only people who
come forward.

**So far: none.** Every bonded watcher is ours: `watchtower-3`, `watchtower-4`, `watchtower-ci`, the slashed
throwaway of the bond demo, and `team-test-1`, [our own end-to-end test](evidence/watchtower-join-test.md) of `npm run join` (declared in
`deployments.watchtowerBond.teamTestWatchers`).

## The six requirements

| Requirement | How Setoff meets it | Best transaction | Check it yourself |
|---|---|---|---|
| **ML-DSA-signed batches** | every `setoff-1` batch anchored with the operator's ML-DSA-87 key in its own submission (the standby submitter's batch is not anchored, see [failover](evidence/failover.md)) | batch 0 `561B7C12…51C6` | `npm run verify` §3–4 · [AnchorVerifier](evidence/anchor-verifier.md) |
| **Withdrawal** | a member's `qledger-v1` withdrawal paid on L1 after finality with its withdrawal proof against the batch's withdrawals root (<!-- n:withdrawals -->55<!-- /n --> paid so far; `npm run judge` lists every one); margin leaves the court only with the member's ML-DSA-87 signature | `4D7A9C05…A4B1` | [withdrawal](evidence/withdrawal.md) · [court](evidence/court.md) |
| **Verified settlement receipt** | three verifiers: the RDK against chain state, the browser, and Solidity (`AnchorVerifier` records every anchored batch after `pqcVerify`, with a conflict latch); and the netting behind the settlement, verified on chain by the live court's `NettingVerifierV5` from an honest-verifier zero-knowledge STARK, with every obligation's debtor signature | `0x94285fa7…144d` · STARK `0x56de493f…6964` (epoch 43) | `npm run verify` §4–5 · [`evidence/receipts/`](evidence/receipts) (tampered copies fail) · [netting STARK](evidence/stark-onchain.md) |
| **Watchtower** | fraud proofs on the ledger (ours won the race from the mempool), statement checks on the private layer no outsider can do, signed alerts, payment attestations for court v10's 2-of-4 quorum; plus **`watchtower-ci` on GitHub's runners**, its own seed (a GitHub Actions secret; a local copy stays on our machine), no epoch key, every 30 min: re-checks every batch, anchor, statement and netting proof and challenges with its own key; plus the **fleet watcher** on all 17 active optimistic rollups of the chain (all qledger-v1): the chain orders a block by gas price, so a challenge priced just below a wrong batch lands right after it, in the same block | challenge `770E3EC1…9D95` (500 QOR reward); fleet watcher: 3 of 3 race drills on setoff-1 won in the forged batch's own block (`C85E6679…`, `F4C2189D…`, `24CC498D…`, 500 QOR each), 1 lost before that fix; watchtower-ci's alerts `5B005CF9…38AF`, `2382027A…7A02` and its challenge in a drill `E3F80784…FDDA` (one block behind a network watcher) | [drill 3](evidence/fraud-drill-3.md) · [fleet races](evidence/fleet-races.md) · [statement drill](evidence/statement-drill.md) · [watchtower-ci](evidence/watchtower-ci.md) |
| **ML-KEM data protection** | every obligation sealed under an epoch key sealed to each member's **registered** ML-KEM-1024 key (hybrid with X25519 since epoch 19); removed members cannot read new epochs; confidential epochs have no published reader; sealed posts have one size since epoch 14 (earlier ones were not padded, LIMITS §18) | epoch key `F4D1CEAF…14B9` | `npm run verify` §1–2 · [member removal](evidence/member-removal.md) · [confidential epochs](evidence/confidential-epoch.md) |
| **Threat model** | adversaries, threats, what stops each one, a red-team round (17 findings, each fixed or documented) and 25 court and anchor attacks replayed against the deployed contracts | — | [`THREAT_MODEL.md`](THREAT_MODEL.md) · [`LIMITS.md`](LIMITS.md) · [red team](evidence/redteam.md) |

## Netting proven on chain

**Since epoch 43: court v10 and `NettingVerifierV5`** (`0x9bf73f42…d1b9`). The STARK's public inputs also carry every
obligation's leaf and debtor; each debtor's ML-DSA-87 signature over its leaf is checked with `pqcVerify` by
`DebtorSignatures` (`0xd7f12399…aae1`) before the proof, which is refused without it; every key comes from `MemberKeys`;
a refusal's reason is recorded on chain by `RevertProbe` (`0x9fae7868…2478`) as a `CallRefused` event.

| Step (court v10 `0x0e057831…2a6f`) | Transaction | Result |
|---|---|---|
| Court v10 `lock`, epoch 43, **before** the proof, through RevertProbe | `0x66b2b5b2d349f75681db91076b4393f560d684e4723b1dc8bfcef1f173df4ada` | refused; the event carries `NettingNotProven(0x86e7fb8b…2905)` |
| A forged debtor signature (member-b's key over member-a's leaf) | `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` | refused, `BadDebtorSignature` |
| The staged proof without the debtors' signatures | `0x880ce88c1e622373c2848a43ad9b3d47ef82e3bad67bea823b9af91f31b58a51` | refused, `MissingDebtorSignature(0, …)` |
| The 30 debtors' signatures over their leaves, 3 transactions | `0x1e2a7c45…abfa`, `0xbc8e9439…3537`, `0x695bb0e3…d836` | 30 `LeafAttested` |
| **Confidential epoch 43, 6 trading members, 30 obligations**: `proveStaged` (STARK v5 + operator + six co-signatures + 30 attested debtor signatures) | `0x56de493f991242a3f41b6fd4b8165678b7babd59d52ba69cb872e6e7c7426964` | netting proven, 24.7M gas (208M staging); five payments locked after |
| member-f's key rotated on QoreChain and in `MemberKeys` from epoch 44 | `401DC7179C80838C4636214368FE6C3D6AEECAA354299084CD5DB6E7EBA652B5`, `0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8` | `KeyRotated` |
| Confidential epoch 44, 6 members, 24 obligations, member-f signing with its new key | `0x0454c197ffa4d1dd0205c9dcffc674af1b2546f46dcba81ac19af5f0e0028f2d` | netting proven; member-f's old key refused by `DebtorSignatures` (`0x3a55404f…430b`) and by the court (`0x424f8534…32ef`, `BadCosignature`); its payment locked with the new key (`0x8bac6d94…72d4`) |

Record: [`evidence/stark-onchain.md`](evidence/stark-onchain.md), [`evidence/key-rotation.md`](evidence/key-rotation.md).

**Court v9 and `NettingVerifierV4` (epochs 37–42).** A confidential epoch's obligations are readable only by its members. Its net plan is still checkable by anyone: every
member co-signs, with ML-DSA-87, the commitment `C` it recomputed from the obligations it opened and the member order;
the operator proves with an honest-verifier zero-knowledge STARK that the plan is the netting of the obligations
committed by `C`; `NettingVerifierV4` checks the STARK and every member's co-signature on QoreChain's EVM and marks the
statement netting proven, and court v9 requires it.

| Step (court v9, `NettingVerifierV4` `0x5cc11767…2b2b`) | Transaction | Result |
|---|---|---|
| Court v9 `lock`, epoch 37, **before** the proof | `0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292` | reverted (no revert data on chain; an `eth_call` replay returns `NettingNotProven`, below) |
| Confidential epoch 37, 3 trading members, 18 obligations: `proveStaged` (STARK v4 + operator + three co-signatures) | `0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2` | netting proven, 21.4M gas (192M staging) |
| Court v9 `lock`, epoch 37 payment 0 | `0x6dbd6b1b466182f9114ba7bd422ecd17577cf6b49aa81356ff9149bcb39294ba` | margin locked |
| Demo epoch 40, **5 trading members, 36 obligations**: `proveStaged` with five co-signatures | `0xd07ad708dc4ad222681280555c3cc24d9d3a69733ba6b7c7b57ea9a2b4d25c60` | netting proven, 22.0M gas; lock refused before (`0x9c05fbca…4345`, replay as below), four payments locked after |
| A forged proof with every commitment consistent (all 1,320 Merkle paths open; nets moved by 1 uqor), signed by the operator and the members | `0x4ffb21ec5d028660d6903801db90a11462b7edb6553ebb2c5fb57c61f1f920c9` | `InvalidProof` recorded on chain (ProofProbeV4's `ProveRefused` event); off chain, the TypeScript and Python verifiers locate it at the out-of-domain check |
| A one-word tamper of epoch 37's proof | `0xfb7b003e1a9fcde04d6edbe5e03ed0d06f39fd35da74e046bf40845915cea40f` | `InvalidProof`, at the first Merkle path |

A reverted transaction keeps no revert data on chain, so a refused lock's reason is shown by replaying it (same
sender and calldata, the block before); `npm run proof:check` does this for every refusal it cites:

```bash
RPC=https://evm-testnet.qore.host T=0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292
cast call $(cast tx $T to --rpc-url $RPC) $(cast tx $T input --rpc-url $RPC) --from $(cast tx $T from --rpc-url $RPC) \
  --block $(( $(cast tx $T blockNumber --rpc-url $RPC) - 1 )) --rpc-url $RPC   # reverted: 0xb832f8a9… = NettingNotProven
```

Hash-based only (Keccak-256, SHA-256, modexp and `pqcVerify`): no elliptic curve, no pairing, no trusted setup. The
verifier is our code, tested and reviewed internally ([audit](evidence/stark-audit.md)), not externally audited.
Earlier verifiers (v1 to v3, courts v6 to v8), their epochs and transactions: [History](docs/HISTORY.md).

**Off chain, for epochs 29 and 19 only:** a RISC Zero succinct STARK receipt of confidential epoch 29,
[`evidence/stark/epoch-29.json`](evidence/stark/epoch-29.json), off-chain verified, checks the 6 debtors' ML-DSA-87
signatures inside the guest and shows that the `C` `NettingVerifierV2` proved commits to those signed, well-formed
obligations, whose SHA-256 leaves fold to the statement's `obligationsHash` (guest image `2c29daa6…`, reproducible with
`prover/reproduce-image-id.sh`, pinned by no deployed verifier); an earlier receipt of epoch 19,
[`evidence/stark/epoch-19-nosig.json`](evidence/stark/epoch-19-nosig.json), was proved **without the debtors'
signatures** (image `f11b9e32…`, the one every deployed verifier pins;
[`evidence/stark-netting.md`](evidence/stark-netting.md)). Full record and the zero-knowledge argument:
[`evidence/stark-onchain.md`](evidence/stark-onchain.md); format: [`docs/PROTOCOL.md`](docs/PROTOCOL.md) §3.12–3.13.

## The numbers

Every count below is generated, never typed: values in [`docs/numbers.json`](docs/numbers.json).

<!-- numbers:start -->

Measured at native height 10,986,220 (EVM block 10,986,220), 2026-11-29 19:27 UTC, by `npm run docs:numbers`; repo numbers re-counted by `npm run docs:check` in CI.

| What | Value |
|---|---|
| `setoff-1` batches | 90 submitted, 86 finalized; 89 ML-DSA-87 anchors on L1 |
| AnchorVerifier (Solidity, `pqcVerify`) | 89 `setoff-1` anchors recorded (`0xfb592327…`) |
| AnchorRegistry (any rollup) | 56 anchors of 16 rollups recorded; 45 (15 rollups) attested final by a watchtower quorum |
| Netting proven on chain (every `NettingVerifier`) | 25 of 49 epochs proven, 25 statements (not proven: 1–18, 21–23, 30, 32, 38): V1 epochs 19, 20, 24, 25, 26, 27, 28; V2 epochs 29, 31, 33, 34; V3 epochs 35, 36; V4 epochs 37, 39, 40, 41, 42; V5 epochs 43, 44, 45, 46, 47, 48, 49 ([evidence](evidence/stark-onchain.md)) |
| Epochs opened | 49 (latest 49): 29 demo (readable with the published observer key), 20 confidential |
| Daemon cycles logged | 28 in [`evidence/operations.jsonl`](evidence/operations.jsonl) (epochs 8–46) |
| Net payments applied by qledger | 95 of 99 (268.56 of 283.56 QOR), inbox re-executed entry by entry; not applied: 5#0, 5#1, 6#0, 47#1; 19 paid late ([late payments](evidence/late-payments.md)) |
| Withdrawals executed on L1 | 55 `MsgExecuteWithdrawal` for `setoff-1` |
| ClearingCourt v10 (live) | `lock`/`claim` only for netting-proven statements; bond 300 QOR; margins member-a 40, member-b 40, member-c 40, member-d 17.5, member-e 20, member-f 20 QOR (total 297.5 QOR); 2-of-4 watchtowers; `firstEpoch` 43 |
| Fleet audit | 2,731/2,731 batches of 16 qledger-v1 rollups reproduced (2,660 of 15 other rollups), 2026-11-29T15:56 UTC ([audit](evidence/fleet-audit.md)) |
| Claims | 130/130 hold at height 10,986,219, 2026-11-29 19:27 UTC ([PROOF.md](PROOF.md)) |
| Tests (declared in the test files) | core 68, ops 8, web 118, contracts 328 (Foundry), tools 41 (Python); 563 in all |

<!-- numbers:end -->

<table>
<tr>
<td width="25%" align="center"><h3>88%</h3>of the value never moves<br><sub>8 obligations, 20.33 QOR → 2 transfers, 2.49 QOR (one daemon cycle)</sub></td>
<td width="25%" align="center"><h3>591 ms</h3>to judge a forged batch from the mempool<br><sub>a drill with our own rogue submitter; timing from our log, the upheld challenge on chain</sub></td>
<td width="25%" align="center"><h3>0 bytes</h3>of an obligation readable without an epoch key<br><sub>who owes whom, how much, why: sealed (demo epochs are opened on purpose)</sub></td>
<td width="25%" align="center"><h3><!-- n:registry.rollups -->16<!-- /n --> rollups</h3>with anchors notarised on the EVM lane<br><sub><!-- n:fleet.otherBatches -->2,660<!-- /n --> batches of <!-- n:fleet.otherRollups -->15<!-- /n --> other rollups re-executed</sub></td>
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
| Forged batch moving 43.5 QOR to the attacker (a drill: the forger is our own `rogue` submitter) | our watchtower judged it from the mempool in 591 ms (from our sentinel's log); **our challenge upheld in the next block** (on chain), 500 QOR reward | [fraud drill 3](evidence/fraud-drill-3.md) |
| Operator publishes a false net plan | every member refuses to co-sign, watchtowers post signed alerts | [statement drill](evidence/statement-drill.md) |
| A forged netting proof for a confidential epoch | `NettingVerifierV4` refuses a proof with every commitment consistent (nets moved by 1 uqor), signed by the operator and the members (`0x4ffb21ec…20c9`: `InvalidProof` recorded on chain; the out-of-domain check is where the TypeScript and Python verifiers locate it), and a one-word tamper at the first Merkle path (`0xfb7b003e…a40f`); court v9 reverts a lock before epoch 37's proof (`0xa67f7a17…e292`; no revert data on chain, `NettingNotProven` by `eth_call` replay) and accepts it after; the same attacks on v1 and V2: [History](docs/HISTORY.md) | [netting STARK](evidence/stark-onchain.md) |
| An obligation slot whose debtor never signed it (V5) | `DebtorSignatures` refuses a forged debtor signature (`0x90b6ca90…b8d0`, `BadDebtorSignature`), `NettingVerifierV5` refuses the staged proof without the debtors' signatures (`0x880ce88c…8a51`, `MissingDebtorSignature`); both reasons are `RevertProbe` events | [netting STARK](evidence/stark-onchain.md) |
| A member's rotated-out key (V5, court v10) | from the rotation's epoch, the old key's leaf signature (`0x3a55404f…430b`) and co-signature (`0x424f8534…32ef`, `BadCosignature`) are refused; the new key's are accepted | [key rotation](evidence/key-rotation.md) |
| Operator signs two plans for one epoch | members co-sign only the honest one; bond slashed on court v5 (epoch 17): 10% to the reporter, **90% burned**; the same evidence refused after a new bond (`AlreadySlashed`) | [court](evidence/court.md) |
| Debtor does not pay | creditor paid from the debtor's margin after the dispute window: on court v10, member-e's claim on member-d's unpaid 2.5 QOR of epoch 47 executed (`0x92e2f287…00b3`) and withdrawn to member-e (`0xe13b874b…2c58`); `execute` inside the window refused (`DisputeWindowOpen`, via `RevertProbe`) | [court v10](evidence/court-v10.md), [court](evidence/court.md) |
| A claim on a payment the debtor made | court v10 cancels it with 2 of its 4 watchtowers' ML-DSA-87 attestations that the transfer is in a finalized batch (epoch 47, `0x17b18cbc…6444`), before it can execute; a claim on a statement not yet proven is refused (`NettingNotProven`, via `RevertProbe`) | [court v10](evidence/court-v10.md) |
| Debtor posts a transfer it cannot fund | the ledger skips it; the watchtowers refuse to attest it; the claim is executed | [court](evidence/court.md) |
| One lying watchtower tries to cancel a valid claim | `QuorumNotMet` | [court](evidence/court.md) |
| Forged or replayed margin withdrawal | `BadMemberSignature`, `BadNonce` | [court](evidence/court.md) |
| A removed member reads the next epoch | cannot: the new epoch key is not sealed to it | [member removal](evidence/member-removal.md) |
| **Q-Day**: a classical key recovered from its public key | drains a classical (ecrecover) twin in 36 s; **the same stolen key is refused by the court and by the chain** | [Q-Day twin](evidence/qday-twin.md) |
| 25 more court and anchor attacks, replayed live (`eth_call` on court v4 and the AnchorVerifier) | all 25 refused with the expected error, each next to an honest control | [red team](evidence/redteam.md) |
| The operator goes down | a bonded standby submitter keeps the rollup moving | [failover](evidence/failover.md) |

## What we do not claim

Stated plainly in [`LIMITS.md`](LIMITS.md). The main ones:

- the netting STARK proves on chain that the plan is the netting of the obligations every member attested to (for
  the epochs `npm run judge` lists; not every epoch, [History](docs/HISTORY.md#epochs-not-proven-and-why)), and since
  epoch 43 (V5) each obligation's debtor signature; it does not show that the operator relayed every obligation, and
  before epoch 43 the debtors' signatures were checked by members only. V5 reveals each obligation's debtor. The AIR's
  8 members and 64 obligations are tested capacity: on chain so far, at most 6 trading members (epochs 43, 44) and 36
  obligations (demo epoch 40);
- the court trusts a quorum of watchtowers for payment attestations, and **every role in this testnet deployment is run
  by us**: the three watchtowers of courts v6 to v9 (read from each court's `watchtowers()`) are `watchtower-3` and
  `watchtower-4`, with their own seeds, and `watchtower` (shared testnet seed), quorum 2, on one machine; court v10
  adds `watchtower-ci` (GitHub's runners, own seed, no epoch key; a local copy of its seed stays on our machine) as a
  fourth seat, quorum 2: the quorum shows the mechanism, not independent operators (LIMITS §4,
  [evidence](evidence/watchtower-ci.md)). The trading members a–f each have their own seed (a–c since epoch 44);
- key rotation: court v10 and `NettingVerifierV5` judge every key by `MemberKeys` (member-f's rotation enforced on
  chain, [evidence](evidence/key-rotation.md)); courts v4 to v9 still pin keys and refuse a rotated one (LIMITS §16);
- a creditor recovers at most the debtor's margin; the operator can censor an obligation, but not silently.

## Beyond our rollup

- **The netting STARK off chain too.** A RISC Zero succinct receipt for epoch 29, off-chain verified, states that `C`
  commits to debtor-signed (checked inside), well-formed obligations folding to the statement's `obligationsHash`; the
  earlier one for epoch 19 was proved without the debtors' signatures ([evidence](evidence/stark-netting.md)).
- **[`WatchtowerBond`](evidence/watchtower-bonds.md): watchers whose word can be slashed.** Any account with a
  registered ML-DSA-87 key (proof of possession) can bond QOR and sign verdicts on any rollup's batches
  (`SETOFF/v1/attest`, honest or wrong). Anyone slashes a watcher that signs two verdicts for one batch, or one that
  contradicts the creator's recorded anchor. The contract checks both with `pqcVerify`; the reporter gets 10% and 90%
  is burned. watchtower-3, watchtower-4 and watchtower-ci bonded 50, 50 and 40 QOR from their own balances and
  attest setoff-1 batches each cycle. A throwaway watcher that equivocated was slashed on chain (`0xfc200dc3…86d5`).
  Every bond so far is ours (LIMITS §19).
- **[`AnchorRegistry`](evidence/anchor-registry.md): a notary for any rollup.** Anyone can record any rollup's anchor:
  the contract rebuilds the v2 anchor bytes and checks the creator's ML-DSA-87 signature with `pqcVerify`. A
  watchtower quorum then attests that the batch **finalized**, so a contract can tell "signed" from "final"; a creator
  that signed two roots for one height is latched as conflicted. Recorded so far: <!-- n:registry.recorded -->56<!-- /n -->
  anchors of <!-- n:registry.rollups -->16<!-- /n --> rollups, <!-- n:registry.final -->45<!-- /n --> of them
  (<!-- n:registry.finalRollups -->15<!-- /n --> rollups) attested final by our watchtowers. Every record so far was
  sent by our relayer; the contract is open to anyone.
- **Our watchtower checks the rest of the network.** In the [last audit](evidence/fleet-audit.md), the batches of the
  other qledger-v1 rollups were re-executed and reproduced (<!-- n:fleet.other -->2,660 of 2,660<!-- /n -->,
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

<p align="center"><img src="docs/img/app.png" alt="The Setoff web app on paper: sealed obligations, the STARK folding, and the VERIFIED stamp in seal red" width="100%"></p>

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
| ClearingCourt v10 (live) | `0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f`: `lock`/`claim` only for statements `NettingVerifierV5` proved, every signature judged by `MemberKeys`, `firstEpoch` 43, four watchtowers (`watchtower-ci` included), quorum 2 (`clearingCourt` in the deployments file); court v9 `0x2090ef4f…bc4f` (epochs 37–42), courts v1–v8: [History](docs/HISTORY.md) |
| AnchorVerifier | `0xfb59232790d3ed23117c59e61d3d10c8bce35984` (creator key pinned at deployment, conflict latch) |
| AnchorRegistry | `0x77c0b7128fe92b450cb0a87e98560749f549589d` |
| WatchtowerBond | `0xb87c13c923ec887e7c1138c832669533f437551a` (open watcher bonds: attestations checked with `pqcVerify`, slashed for equivocation or contradicting an anchor, 3-day unbonding) |
| NettingVerifierV5 | `0x9bf73f4289a65eff580be16469386e862571d1b9` (court v10's: V4's STARK with every obligation's leaf and debtor public; the operator's, every member's and every debtor's ML-DSA-87 signatures, keys from `MemberKeys`); `DebtorSignatures` `0xd7f12399dfa4df8c5d960b3488133cc8690baae1`; `RevertProbe` `0x9fae786877834f2bdb31f763e8ff584a162e2478`; `MemberKeys` `0x7ea028a55693ac66d87549e6540c77c246226759` |
| NettingVerifierV4 | `0x5cc1176773e7af06d8573ec62d66181fc9182b2b` (court v9's, epochs 37–42: keys pinned); v1–V3: [History](docs/HISTORY.md) |
| Operator | `qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5` |
| Watchtowers of courts v6 to v10 | `qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr` (watchtower-3, own seed), `qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h` (watchtower-4, own seed), `qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv` (shared seed); court v10 adds `qor1604alu0kh9xe37yvay4cvmcx8q6xc0q4lhh6z5` (watchtower-ci, GitHub's runners, own seed) |

Everything else is in [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json), and the deployed
bytecode is checked against the source in CI.

## More

<details>
<summary><b>Repository</b></summary>

| Path | What | Tests (declared in the test files) |
|---|---|---|
| [`core/`](core) | the protocol: encodings, ML-DSA-87 signing, netting, sealed posts, inbox replay | <!-- n:tests.core -->68<!-- /n -->, shared vectors |
| [`contracts/`](contracts) | `ClearingCourt`, `AnchorVerifier`, `AnchorRegistry`, `MemberKeys` (ML-DSA-87 key re-pinning, read by court v10 and `NettingVerifierV5`), fail-closed `pqcVerify` / `pqcKeyStatus` | <!-- n:tests.contracts -->328<!-- /n --> Foundry, incl. invariants and fuzzing |
| [`ops/`](ops) | operator, members, watchtowers, mempool sentinel, fleet watch, court client, drills, `verify`, `proof`, `docs:numbers`, daemon, MCP | <!-- n:tests.ops -->8<!-- /n --> + live checks |
| [`web/`](web) | the app | <!-- n:tests.web -->118<!-- /n --> |
| [`tools/`](tools) | a second implementation in Python by the same team (no shared code): the signature and anchor check with qledger-v1 re-executed, and the netting STARK verifier | <!-- n:tests.tools -->41<!-- /n --> unit (RDK vectors) + live checks |
| [`docs/`](docs) | [protocol](docs/PROTOCOL.md), [metrics](docs/METRICS.md), [numbers](docs/numbers.json), [CBOM](docs/cbom.cdx.json) | |
| [`evidence/`](evidence) | every drill and deployment ([index](EVIDENCE.md)), [`claims.json`](evidence/claims.json), the checked inbox archive | <!-- n:claims.total -->130<!-- /n --> claims |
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
about 90 s), `npm run daemon` (one cycle every `CYCLE_MINUTES`, default 30, as on the testnet deployment).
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

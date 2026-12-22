# History (appendix)

What came before the current deployment. Nothing here is needed to judge Setoff today: the live contracts are
court v12 (ClearingCourtV10's bytecode, from epoch 113) and `NettingVerifierV7` with its `DebtorSignatures` and `MemberKeys`;
court v11 and `NettingVerifierV6` proved epochs 55–110 (V6's one-transaction verification no longer fits under the
chain's transaction cap from epoch 111), court v10 and `NettingVerifierV5` epochs 43–54 ([README](../README.md),
[JUDGES](../JUDGES.md)). Every record stays on chain and
is linked from its evidence file; `npm run proof:check` still re-reads the claims that cite it ([PROOF.md](../PROOF.md)).

## Netting verifiers v1 to V4 and courts v6 to v9

Each verifier is fixed in its court at deployment and names it back; a newer pair never migrated state. Which epochs
each proved is read from their `NettingProven` events (`npm run judge`). Security figures for every version:
[`SECURITY.md`](SECURITY.md).

| Verifier (court) | Address | Epochs proven | What it checked, or why it was replaced |
|---|---|---|---|
| `NettingVerifier` v1 (court v6 `0x0c5cd829…8e26`, `firstEpoch` 25) | `0x49e3f5bd…d4b1` | 19, 20, 24–28 | the STARK (36 queries, 22 bits; 4 members, 16 obligations) and the **operator's** signature over `C` only: the link from `C` to the real obligations rested on that signature |
| `NettingVerifierV2` (court v7 `0x815ccb64…1a37`, `firstEpoch` 29) | `0xa1dda7ed…b733` | 29, 31, 33, 34 | 80 queries, 26 bits, and **every** listed member's cosign2 over the `C` it recomputed and the member order (audit H-1); still 4 members and 16 obligations |
| `NettingVerifierV3` (court v8 `0x51102265…76d5`, `firstEpoch` 35) | `0xcceee045…8f8b` | 35, 36 | capacity 8 members and 64 obligations (audit M-1), cosign3; 80 queries, unsalted leaves; replaced for salted leaves, distinct queries and the deployment in the seed (V4) |
| `NettingVerifierV4` (court v9 `0x2090ef4f…bc4f`, `firstEpoch` 37) | `0x5cc11767…2b2b` | 37, 39–42 | 120 distinct queries, salted leaves, the deployment in the seed, every member's cosign3; keys pinned on first use; the debtors' signatures checked by members only, off chain; replaced by V5, which checks every debtor's signature on chain and reads `MemberKeys` |

**Court v9 / V4, epochs 37–42** ([evidence](../evidence/stark-onchain.md)): confidential epoch 37 (3 trading members,
18 obligations) proven `0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2` (21.4M gas), its `lock`
refused before the proof (`0xa67f7a17…e292`, no revert data on chain; `eth_call` replay: `NettingNotProven`) and
accepted after (`0x6dbd6b1b…94ba`); demo epoch 40 (5 trading members, 36 obligations) proven `0xd07ad708…5c60`; a forged
proof with every commitment consistent refused (`0x4ffb21ec…20c9`, `InvalidProof`) and a one-word tamper refused at
the first Merkle path (`0xfb7b003e…a40f`).

### Court v9 and `NettingVerifierV4` on chain, step by step (moved from the README)

A confidential epoch's obligations are readable only by its members. Its net plan is still checkable by anyone: every
member co-signs, with ML-DSA-87, the commitment `C` it recomputed from the obligations it opened and the member order;
the operator proves with an honest-verifier zero-knowledge STARK that the plan is the netting of the obligations
committed by `C`; `NettingVerifierV4` checks the STARK and every member's co-signature on QoreChain's EVM and marks the
statement netting proven, and court v9 requires it. V4 did not check the debtors' signatures on chain (V5 does).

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

Court v10 needs no replay: its refusals go through `RevertProbe`, which records the reason as a `CallRefused` event.

### The netting STARK off chain: RISC Zero receipts of epochs 29 and 19

A RISC Zero succinct STARK receipt of confidential epoch 29, [`evidence/stark/epoch-29.json`](../evidence/stark/epoch-29.json),
off-chain verified, checks the 6 debtors' ML-DSA-87 signatures inside the guest and shows that the `C`
`NettingVerifierV2` proved commits to those signed, well-formed obligations, whose SHA-256 leaves fold to the
statement's `obligationsHash` (guest image `2c29daa6…`, reproducible with `prover/reproduce-image-id.sh`, pinned by no
deployed verifier); an earlier receipt of epoch 19, [`evidence/stark/epoch-19-nosig.json`](../evidence/stark/epoch-19-nosig.json),
was proved **without the debtors' signatures** (image `f11b9e32…`, the one every deployed verifier pins;
[`evidence/stark-netting.md`](../evidence/stark-netting.md)). Full record and the zero-knowledge argument:
[`evidence/stark-onchain.md`](../evidence/stark-onchain.md); format: [`PROTOCOL.md`](PROTOCOL.md) §3.12–3.13.

## Epochs not proven, and why

The current list is read from the chain by `npm run judge` (each verifier's `NettingProven` events). Coverage: <!-- n:netting.coverage -->92 of 125<!-- /n -->
epochs proven; not proven by any verifier: <!-- n:netting.notProven -->1–18, 21–23, 30, 32, 38, 88, 104–105, 107, 111–112, 120, 123<!-- /n --> (the latest
opened epoch may still be clearing). Why:

| Epochs | Why |
|---|---|
| 1–18 | before the first verifier; epoch 18's lock was refused by `NettingGate` (below) |
| 21–23 | court v5's epochs, which the daemon did not prove |
| 30 | two of its three co-signatures are the court-v6 form (`cosign`), which V2 refuses |
| 32 | no statement was posted |
| 38 | its co-signatures (`cosign3`) name court v8, which V4 refuses |
| 111–112 | court v11's epochs after the chain capped a transaction at 16,777,216 gas, below `NettingVerifierV6`'s one-transaction verification; their proofs bind V6's address, so `NettingVerifierV7` cannot take them; verified off chain only ([LIMITS](../LIMITS.md#on-chain-stark-verification-and-the-16777216-gas-transaction-cap)) |

## Co-signature formats

What each member signs over `C` changed with the verifiers; the current one is `cosign3`. The byte formats are in
[`PROTOCOL.md`](PROTOCOL.md) §3.5.

| Format | Read by | What it binds |
|---|---|---|
| `cosign` (68 bytes) | courts v4 to v6 (earlier courts: the same without the court address) | the court and the statement hash, not `C`: `NettingVerifier` v1 relied on the operator's signature over `C` |
| `cosign2` (213 bytes) | `NettingVerifierV2`, court v7 | court, H(statement), `C`, four member slots, the RISC Zero image (audit H-1) |
| `cosign3` (293 bytes) | `NettingVerifierV3`, `V4` and `V5`, courts v8 to v10 | the same with eight member slots |

**Court v7 / V2, epochs 29–34** ([evidence](../evidence/stark-onchain.md#epochs-2934-every-member-attests-c-nettingverifierv2-court-v7)):

| Step | Transaction | Result |
|---|---|---|
| Court v7 `lock`, epoch 29, **before** the proof | `0x7938816dc2ddfd3bc024515b1c9304d869925aad963d726f9e89361b84dbc6d5` | reverted, no revert data on chain; `eth_call` replay: `NettingNotProven` ([how](../evidence/stark-onchain.md#replaying-a-refused-lock)) |
| Epoch 29 `proveStaged`: STARK v2 + operator + all three members' cosign2 | `0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146` | netting proven, ≈ 11.7M gas (93.6M staging), 60 s |
| Court v7 `lock`, epoch 29 payment 0 (debtor's cosign2) | `0x64b30aafd4701221e2e891f38d7d2752488ff1dfc23b29c128124d62c3d62ead` | margin locked |
| A **false statement** (nets forged by 1 uqor; every commitment, Merkle path, FRI layer and the proof of work consistent), signed by the operator and all three members | `0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332` | `InvalidProof` recorded by ProofProbeV2; located at the constraint check by the off-chain verifiers |

**Court v8 / V3, epochs 35–36:** epoch 35, 3 trading members, 20 obligations, proven
`0xbe0143f8951040bc3e717b2be293461211fa9e6afed3ff7046edb192dfc8aa8b` (14.0M gas, 127M staging), its lock refused before
(`0x0a6b33a6…0980`, replayed as above) and accepted after (`0x2d6fca1f…9708`); epoch 36 proven by the daemon
(`0xa4099b09…56ad`).

**Court v6 / v1, epochs 19–28:** confidential epoch 19 proven `0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016`;
a tampered proof refused by the STARK (`InvalidProof`, recorded by `ProofProbe`, `0x66e9ddf6…1b4a`); court v6 refused
epoch 26's lock before its proof (`0xf9b764c1…a954`, replayed as above) and the daemon proved every epoch 25–28 right
after the co-signatures (about 2 minutes and 55 QOR of relayer gas each). What v1 proved: that *some* at most 16
well-formed obligations committed by `C` net to the plan, plus the operator's signature over `C`; the link to the real,
debtor-signed obligations was the operator's signature (a wrong `C` a signed, attributable lie) and every member's
recomputation of `C`. Details: [`evidence/stark-onchain.md`](../evidence/stark-onchain.md#court-v6-and-nettingverifier-v1-epochs-1928).

## Watchtower sets, court by court

| Courts | Watchtowers (quorum) |
|---|---|
| v2 | `watchtower` alone (1 of 1) |
| v3, v4 | `watchtower`, `watchtower-2`, both from the shared testnet seed (2 of 2) |
| v5 | `watchtower`, `watchtower-2`, [`watchtower-3`](../evidence/watchtower-3.md) (own seed) (2 of 3) |
| v6, v7, v8, v9 | `watchtower-3` and `watchtower-4` (own seeds), `watchtower` (shared seed) (2 of 3), read from each court's `watchtowers()` on chain |
| v10 (live) | the same three and [`watchtower-ci`](../evidence/watchtower-ci.md) (GitHub's runners, own seed) (2 of 4) |

## Courts v1 to v6

Each court is a separate contract; a newer one never migrated state from an older one. Details and every transaction:
[`evidence/court.md`](../evidence/court.md).

| Court | Address | Epochs | What it added, or why it was replaced |
|---|---|---|---|
| v1 (never funded) | `0x00aeb54b291ff49d92b920b798f7513521a8d847` | — | 600 s dispute window, shorter than the rollup's challenge window; retired |
| v2 | `0xa0d02549…6366` | 1–2 | margins, claims, member-signed withdrawals, the first equivocation slash (claim C23); one watchtower trusted |
| v3 | `0x1b7aad76…6bc1` | 3–12 (v3, v4) | two watchtowers, quorum 2; epoch 5: a transfer that never executed is not a payment |
| v4 | `0xCed7212d…a5Ab` | 3–12 (v3, v4) | after the red-team round: keys pinned with `pqcKeyStatus`, co-signatures name the court, claim deadline, slash burns 90%; the [red team](../evidence/redteam.md)'s 25 attacks were replayed against it |
| v5 | `0x9f4ab698…d535` | 13–24 | `firstEpoch` (old statements refused, `EpochBeforeCourt`), one slash per epoch (`AlreadySlashed`), per-payment locks, three watchtowers with quorum 2 (`watchtower`, `watchtower-2`, [`watchtower-3`](../evidence/watchtower-3.md)); epoch 17's equivocation slashed (claim C54, `0xb56ccb2e…efa6`) |
| v6 | `0x0c5cd829…8e26` | 25–28 | `lock`/`claim` require `NettingVerifier.proven`; courts v7 to v9 above |

## NettingGate (in front of court v5, retired)

Before court v6 read the proof itself, `NettingGate` (`0x546c46b64acec2e8f7b3b4f29ed5e4109f8d0a3b`) sat in front of
court v5 and locked margin only for a netting-proven statement (claim C61,
[`evidence/stark-onchain.md`](../evidence/stark-onchain.md)):

| Step | Transaction | Result |
|---|---|---|
| `NettingGate.lock`, proven epoch 19 | `0x1275d57fc4632ebe2e4e8f1db8f91633adb32b893f4c8e86392bbf84b1eada2e` | court v5 margin locked |
| `NettingGate.lock`, unproven epoch 18 | `0x5e049813b2b6cc86266be50e759681f380c10894b4961307c38298928484cac3` | reverted, no revert data on chain; `eth_call` replay: `NettingNotProven` (claim C98) |

The first tamper run on epoch 19 (`0x140d3051…3de1`) was sent after the honest proof and stopped at `AlreadyProven`, so
it shows nothing about the STARK; the tamper evidence is the later `ProofProbe` run on epoch 24 (`0x66e9ddf6…1b4a`,
claim C65). See the note in [`evidence/stark-onchain.md`](../evidence/stark-onchain.md).

## Earlier drills

| Drill | What happened | Evidence |
|---|---|---|
| Fraud drill 1 | a forged batch rejected in the next block, bond slashed; an outside watcher challenged first | [`fraud-drill-1.md`](../evidence/fraud-drill-1.md) |
| Fraud drill 2 | forged batch 6 (36 QOR) rejected; our sentinel's verdict in 614 ms, an outside watcher challenged first | [`fraud-drill-2.md`](../evidence/fraud-drill-2.md) |
| Fraud drill 3 (current) | a drill against our own `rogue` submitter: our watchtower's challenge upheld, 500 QOR reward | [`fraud-drill-3.md`](../evidence/fraud-drill-3.md) |
| Statement drill | a false statement refused by every member, signed alerts; epoch 2's equivocation slashed on v2 | [`statement-drill.md`](../evidence/statement-drill.md) |
| First epochs | epoch 1 end to end, epoch 4 in one command | [`epoch-1.md`](../evidence/epoch-1.md), [`epoch-4-demo.md`](../evidence/epoch-4-demo.md) |
| PQC precompile probe | `pqcVerify` / `pqcKeyStatus` probed before the court was written | [`pqc-precompile-probe.md`](../evidence/pqc-precompile-probe.md) |

## Protocol changes along the way

- Epoch 12: a manual test run of the live demo; the daemon ran every 30 minutes (between cycles) from 28 Nov 20:20 UTC, and every 12 hours from 6 Dec, to keep the relayer's QOR (about 27.6 QOR of gas per netting proof) through judging.
- Epoch 14: sealed posts padded to one size ([confidential epochs](../evidence/confidential-epoch.md)).
- Epoch 19: epoch keys sealed in hybrid ML-KEM-1024 + X25519.
- Epoch 43 (court v10): v2 obligations, the debtor signs the leaf; member-a, b and c still derived from the operator's
  seed. From epoch 44 every trading member has its own seed (checked on chain: epoch 44's and 45's `proveStaged`
  calldata carries the own-seed addresses, epoch 43's the shared-seed ones).
- 29 Nov: the daemon's `settledQor` counts only the payments `qledger` applied, re-executing the inbox entry by entry,
  and each payment is recorded with its inbox position and batch, or the reason it was not applied. Before that it
  was the sum of the net plan. The old lines stay as written. Checked this way, epoch 11's line overstates (payment #1,
  3.98 QOR, was never posted), and epoch 45's `batch` (71, inbox 1163–1226, 64 entries of epochs 43 and 44, state
  root unchanged) is not the batch holding its two transfers (72, `53B1A091…FD14`). The payments of epoch 11 #1 and
  of the hand-run epochs 35, 37, 40, 43 and 44 were sent late ([late payments](../evidence/late-payments.md)). The
  watchtowers' rule for matching transfers to payments now takes exact amounts first. Before, epoch 40's unpaid
  payment #2 (0.80 QOR) took epoch 41 payment #0's 3.69 QOR transfer (inbox 1131). The PAID attestations for epoch 40
  #2 at batch 69 stay on chain; under the new rule that transfer pays epoch 41 #0.
- 8 Dec (from epoch 111): the chain caps an EVM transaction at 16,777,216 gas, below NettingVerifierV6's one-transaction
  verification (about 25.3M); on-chain proving stops until a split verifier is live ([LIMITS](../LIMITS.md)).
- 9 Dec (from epoch 113): court v12 on `NettingVerifierV7`, which verifies V6's proof over a `begin` and `queries`
  transactions, each under the cap ([V7-DESIGN](V7-DESIGN.md)); epochs 111 and 112 stay verified off chain only.
- 28 Nov 19:50 UTC: every daemon cycle makes two withdrawals per batch, each executed by its member
  ([withdrawal](../evidence/withdrawal.md)).

## Earlier runs of the Python re-execution

`tools/independent_check.py` ([withdrawal evidence](../evidence/withdrawal.md#re-checked-by-a-second-implementation)),
run of 29 Nov 2026 (morning): 42/42 batches of `setoff-1` reproduced (parent, state and withdrawals roots; 8 deposits,
65/65 qledger transactions with a valid ML-DSA-44 signature), 18 paid withdrawals' Merkle paths checked, batch 27's two
leaves included; 471 checks, 0 failed, in about 17 s at 2 requests a second. Those were the batches and withdrawals on
chain then; `npm run judge` gives today's counts.

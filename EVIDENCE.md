# Evidence

**Setoff — the confidential STARK rollup on QoreChain.** No outsider sees the obligations. Anyone can verify the netting.

Everything ran on `qorechain-diana`. Native transactions: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`
or `https://explore.qore.network/tx/<hash>` (switch to testnet). EVM (chain 9800):
`cast receipt <0x hash> --rpc-url https://evm-testnet.qore.host`. With no key, `cd ops && npm run judge` checks the six
requirements and `npm run proof:check` re-reads every transaction cited in [`PROOF.md`](PROOF.md)
(from [`evidence/claims.json`](evidence/claims.json)). Superseded courts and drills: [`docs/HISTORY.md`](docs/HISTORY.md).

## By requirement (newest first)

**Netting proven on chain** (which verifier proved which epoch: `npm run judge`, from the `NettingProven` events; <!-- n:netting.coverage -->92 of 125<!-- /n --> epochs proven so far, not <!-- n:netting.notProven -->1–18, 21–23, 30, 32, 38, 88, 104–105, 107, 111–112, 120, 123<!-- /n -->). Courts v10's and v11's refusals go through RevertProbe, whose `CallRefused` event records the reason on chain. An earlier refused `lock` below is a reverted transaction with no revert data on chain: `NettingNotProven` is what an `eth_call` replay at the block before returns ([how](evidence/stark-onchain.md#replaying-a-refused-lock); `npm run proof:check` replays each)
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md) (first section): court v11 / `NettingVerifierV6` from epoch 55, no debtor in the proof: confidential epoch 55 (6 trading members, 16 obligations) proven `0xf8ddb876…9836` (25.3M gas, real `pqcVerify`); its `lock` refused before the proof with `NettingNotProven` recorded by RevertProbe (`0x269e83d4…02d5`); the same proof with two members' debt-set roots swapped, every member co-signing the swapped set, refused (`0x0f8bdf72…ba9c`, `InvalidProof`); demo epoch 56 (27 obligations) proven `0x0b20aacc…0040`. The inbox still shows who posted each sealed obligation (LIMITS §3)
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md) (second section): court v10 / `NettingVerifierV5`, epochs 43–54: confidential epoch 43 (6 trading members, 30 obligations) proven `0x56de493f…6964` after its 30 debtor signatures were checked on chain (`0x1e2a7c45…abfa`, `0xbc8e9439…3537`, `0x695bb0e3…d836`); its `lock` refused before the proof with `NettingNotProven` recorded on chain by RevertProbe (`0x66b2b5b2…4ada`); a forged debtor signature refused (`0x90b6ca90…b8d0`, `BadDebtorSignature`); the proof without the debtors' signatures refused (`0x880ce88c…8a51`, `MissingDebtorSignature`); five payments locked after. Disclosed: in epoch 43, member-a, b and c still derived from the operator's seed; from epoch 44 they have their own
- [`evidence/key-rotation.md`](evidence/key-rotation.md) (first section): member-f's key rotated on QoreChain (`401DC717…52B5`) and in MemberKeys from epoch 44 (`0x34afe44a…34f8`); confidential epoch 44 (6 trading members, each on its own seed, 24 obligations) proven with the new key (`0x0454c197…8f2d`, 24.6M gas: STARK, operator, six co-signatures over `C`), its 24 debtor signatures attested before it (`0x60e3cd8a…05cc`, `0x337ad0f6…ca3f`, `0x41c7e064…0bcb`); the old key refused by DebtorSignatures (`0x3a55404f…430b`) and by court v10 (`0x424f8534…32ef`, `BadCosignature`); the new key's lock accepted (`0x8bac6d94…72d4`)
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md) (third section): court v9 / `NettingVerifierV4`, epochs 37–42: confidential epoch 37 (3 trading members, 18 obligations) proven `0x5b425ebe…2af2`; its `lock` refused before the proof (`0xa67f7a17…e292`), accepted after (`0x6dbd6b1b…94ba`); a one-word tamper of its proof refused at the first Merkle path (`0xfb7b003e…a40f`); demo epoch 40 (5 trading members, 36 obligations) proven `0xd07ad708…5c60`, its lock refused before (`0x9c05fbca…4345`) and its four payments locked after; a forged proof with every commitment consistent refused (`0x4ffb21ec…20c9`: the chain records `InvalidProof`; the TypeScript and Python verifiers locate it at the out-of-domain check). Epoch 38 is not proven (its cosign3 name court v8)
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md) (fourth section): court v8 / `NettingVerifierV3`, epochs 35 (20 obligations, `0xbe0143f8…aa8b`) and 36; the AIR's 8-member, 64-obligation capacity tested in Foundry, used on chain with 3 trading members
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md) (fifth section): court v7 / `NettingVerifierV2`, epochs 29, 31, 33, 34 (epoch 29 `0x3d2569bb…7146`); a consistent false statement signed by everyone refused (`InvalidProof` on chain, `0xa3681998…c332`; located at the constraint check off chain); epoch 33's record rebuilt from the chain (`tools/epoch_record.py`); court v7 refuses epoch 29's `lock` before the proof (`0x7938816d…c6d5`) and accepts it after (`0x64b30aaf…2ead`)
- [`evidence/stark/stark-verify-all.txt`](evidence/stark/stark-verify-all.txt): `tools/stark_verify.py --all` (Python, no shared code) re-verified every proof that emitted `NettingProven` on chain, 32 epochs from 19 to 56 (V1 to V6, V6's epochs 55 and 56 included), each STARK and every ML-DSA-87 signature; every tampered and malicious proof rejected
- [`evidence/stark-netting.md`](evidence/stark-netting.md): the RISC Zero receipt of epoch 29, the debtors' signatures checked inside, off-chain verified, its commitment equal to the one `NettingVerifierV2` proved; the earlier receipt of epoch 19, proved without the debtors' signatures
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md) (court v6 sections) and [`evidence/court.md`](evidence/court.md): court v6 / NettingVerifier v1, epochs 19, 20, 24–28 (epoch 19 `0x79af99f6…1016`); a tampered proof refused (`0x66e9ddf6…1b4a`); epoch 26's `lock` refused before its proof (`0xf9b764c1…a954`), accepted after (`0x87a7a58c…bf63`)

**ML-DSA-signed batches**
- [`evidence/failover.md`](evidence/failover.md): a bonded standby submitter while the operator is down (its batch is not anchored)
- [`evidence/epoch-1.md`](evidence/epoch-1.md): batch 0 `561B7C12…` anchored with the operator's ML-DSA-87 key in its own submission
- [`evidence/setup.md`](evidence/setup.md): rollup creation, keys, bonds

**Withdrawal**
- [`evidence/ibc-exit.md`](evidence/ibc-exit.md): withdrawn QOR leaves for Osmosis testnet over IBC `channel-1`, twice (member-b `BDEBCF25…`, member-d `FD7E260C…`)
- [`evidence/withdrawal.md`](evidence/withdrawal.md): the first withdrawal, 10 QOR, batch 2 index 0 (`4D7A9C05…`); two withdrawals of batch 27 (indices 8 and 9), each executed by its member (`DB3052D2…`, `99BC69E6…`); three withdrawals end to end in batch 74, each executed by its member with a two-hash Merkle path (`8401C1B8…`, `E0BB9A8C…`, `851CC8F5…`); the backlog of batches 51–72 paid; the Python re-execution of every batch

**Verified settlement receipt**
- [`evidence/anchor-verifier.md`](evidence/anchor-verifier.md): every anchored batch verified with `pqcVerify` and recorded in Solidity
- [`evidence/receipts/`](evidence/receipts): settlement receipts, 6/6 checks; tampered copies fail
- [`evidence/anchor-registry.md`](evidence/anchor-registry.md): batch 0's root recorded in the `AnchorRegistry` after `pqcVerify` (`0x6c8fc7cc…e6b1`) and attested final by both watchtowers (`0x10c10e56…a129`); its settlement receipt's root is the registered one, a tampered copy's is not
- [`evidence/inbox/setoff-1.jsonl`](evidence/inbox/setoff-1.jsonl): the inbox archive, checked against every batch's data hash

**Watchtower**
- [`evidence/court-v10.md`](evidence/court-v10.md): court v10's first claims (demo epoch 47): the relayer submitted member-e's claim on member-d's unpaid 2.5 QOR (`0x210c55df…3e8e`; anyone may submit, the contract pays member-e), executed from member-d's margin after the 4,200 s dispute window (`0x92e2f287…00b3`) and withdrawn to member-e (`0xe13b874b…2c58`); a false claim on member-f's paid payment cancelled by `watchtower-3` and `watchtower-4`'s PAID attestations, 2 of 4 seats (`0x17b18cbc…6444`); refused through `RevertProbe`: the claim before the proof (`NettingNotProven`, `0x54898365…e0c4`) and `execute` inside the dispute window (`DisputeWindowOpen`, `0x1dce78e9…b56e`)
- [`evidence/fleet-audit.md`](evidence/fleet-audit.md): <!-- n:fleet.reproduced -->2,731/2,731<!-- /n --> batches of every qledger-v1 rollup reproduced (<!-- n:fleet.other -->2,660 of 2,660<!-- /n --> of the other rollups)
- [`evidence/court.md`](evidence/court.md): payment attestations for a watchtower quorum (2 of 3 on court v5; courts v10 and v11: 2 of 4); a lying watchtower refused (`QuorumNotMet`); epoch 17's equivocation slashed, 90% burned
- [`evidence/watchtower-3.md`](evidence/watchtower-3.md): a watchtower with its own seed
- [`evidence/fraud-drill-3.md`](evidence/fraud-drill-3.md): a forged batch from our own `rogue` submitter (a drill); our challenge upheld (`770E3EC1…`, 500 QOR); the mempool timing is from our sentinel's log
- [`evidence/statement-drill.md`](evidence/statement-drill.md): a false statement refused by every member, signed alerts

**ML-KEM data protection**
- [`evidence/disclosure.md`](evidence/disclosure.md): one obligation of confidential epoch 11 disclosed to an auditor; the others stay sealed
- [`evidence/confidential-epoch.md`](evidence/confidential-epoch.md): confidential epochs (no published reader), padded posts, hybrid ML-KEM-1024 + X25519
- [`evidence/member-removal.md`](evidence/member-removal.md): a removed member cannot read the new epoch
- [`evidence/epoch-1.md`](evidence/epoch-1.md): epoch key sealed to each member's registered ML-KEM-1024 key (`F4D1CEAF…`)

**Threat model**
- [`evidence/key-rotation.md`](evidence/key-rotation.md): post-quantum key rotation with `MemberKeys` (`0x7ea028a5…6759`): a throwaway account rotates K1 → K2 on QoreChain (`D0D85CCD…EFE4`); the re-pin signed by K2 refused (`BadOldKeySignature`, `0xf9e427f1…4cc0`), signed by K1 accepted from epoch 37 (`0x2cb38da5…ce76`), its replay refused (`OldKeyMismatch`, `0xf8620d8d…068a`); courts v10 and v11 and `NettingVerifierV5` and `V6` read `MemberKeys` (member-f's rotation enforced, above); courts v4 to v9 keep their own pins (LIMITS §16)
- [`evidence/qday-twin.md`](evidence/qday-twin.md): a classical twin drained with a recovered key; the same key refused by the court and the chain
- [`evidence/redteam.md`](evidence/redteam.md): 25 court and anchor attacks replayed against the deployed contracts
- [`THREAT_MODEL.md`](THREAT_MODEL.md), [`LIMITS.md`](LIMITS.md)

**Beyond the rollup**
- [`evidence/anchor-registry.md`](evidence/anchor-registry.md): anchors of every active rollup recorded after `pqcVerify` and attested final; setoff-1 kept current every daemon cycle, receipts checked against the registered root
- [`evidence/operations.jsonl`](evidence/operations.jsonl): every daemon cycle
- [`evidence/late-payments.md`](evidence/late-payments.md): which net payments `qledger` applied (inbox re-executed), batch 71 and epoch 45, and the 19 payments of epochs 11, 35, 37, 40, 43 and 44 paid late in batch 86
- [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json): every address

## Counts

<!-- numbers:start -->

Measured at native height 12,322,775 (EVM block 12,322,775), 2026-12-22 22:26 UTC, by `npm run docs:numbers`; repo numbers re-counted by `npm run docs:check` in CI.

| What | Value |
|---|---|
| `setoff-1` batches | 239 submitted, 239 finalized; 237 ML-DSA-87 anchors on L1; every batch the operator submitted is anchored (237 of 239; without an anchor: batch 15, submitted by the standby submitter `qor166qka3q5…`; batch 132, submitted by another account `qor1ep5ylc5v…`) |
| AnchorVerifier (Solidity, `pqcVerify`) | 236 `setoff-1` anchors recorded (`0xfb592327…`) |
| AnchorRegistry (any rollup) | 200 anchors of 16 rollups recorded; 192 (15 rollups) attested final by a watchtower quorum |
| Netting proven on chain (every `NettingVerifier`) | 92 of 125 epochs proven, 93 statements (not proven: 1–18, 21–23, 30, 32, 38, 88, 104–105, 107, 111–112, 120, 123): V1 epochs 19, 20, 24, 25, 26, 27, 28; V2 epochs 29, 31, 33, 34; V3 epochs 35, 36; V4 epochs 37, 39, 40, 41, 42; V5 epochs 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54; V6 epochs 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 106, 108, 109, 110; V7 epochs 113, 114, 115, 116, 117, 118, 119, 121, 122, 124 ([evidence](evidence/stark-onchain.md)) |
| Epochs opened | 125 (latest 125): 67 demo (readable with the published observer key), 58 confidential; trading members (from the openings): 6 in every epoch since 51, at most 6 (epochs 43–44, 51–125) |
| Daemon cycles logged | 84 in [`evidence/operations.jsonl`](evidence/operations.jsonl) (epochs 8–123; last cycle started 2026-12-20 22:24 UTC) |
| Net payments applied by qledger | 457 of 466 (1603.99 of 1634.83 QOR), inbox re-executed entry by entry; not applied: 5#0, 5#1, 6#0, 47#1, 125#0, 125#1, 125#2, 125#3, 125#4; 25 paid late ([late payments](evidence/late-payments.md)) |
| Net payments settled (ledger or court, from the chain) | 461 of 466 net payments accounted for: 457 on the ledger (25 of them late), 0 by the court from margin, 4 drill defaults (court drills, each claim executed from the debtor's margin: 5#0 by court v3 `0xd54033c2…fe0c`; 5#1 by court v3 `0xc3412a8d…2a02` and again court v4 `0x5b57d3e2…be77`; 6#0 by court v4 `0x50af1ff1…bc0b`; 47#1 by court v10 `0x92e2f287…00b3`); 5 of the newest epoch still waiting for the next rollup batch: 125#0, 125#1, 125#2, 125#3, 125#4 |
| Who posted the proven obligations | since epoch 52 each debtor posts its own obligation (1063 of 1063 proven obligations posted by their own debtor, read from each sealed post's poster); V5 epochs 43–51: relayed by the operator |
| Fraud races on `setoff-1` | 14 batches rejected after a fraud proof: not every forged batch is ours; our watchers won 8 of 14, other watchers 6; since the gas-price ordering fix ours won 7 of 9 ([every race](evidence/fleet-races.md)) |
| Withdrawals executed on L1 | 207 `MsgExecuteWithdrawal` for `setoff-1` |
| ClearingCourt v12 (live) | `lock`/`claim` only for netting-proven statements; bond 300 QOR; margins member-a 40, member-b 40, member-c 40, member-d 20, member-e 20, member-f 20 QOR (total 180 QOR); 2-of-4 watchtowers; `firstEpoch` 113 |
| Fleet audit | 2,731/2,731 batches of 16 qledger-v1 rollups reproduced (2,660 of 15 other rollups), 2026-11-29T15:56 UTC ([audit](evidence/fleet-audit.md)) |
| Claims | 134/134 hold at height 11,021,354, 2026-11-30 09:42 UTC ([PROOF.md](PROOF.md)) |
| Tests (declared in the test files) | core 79, ops 10, web 156, contracts 355 (Foundry), tools 48 (Python); 648 in all |

<!-- numbers:end -->

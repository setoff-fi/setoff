# Evidence

**Setoff — the confidential STARK rollup on QoreChain.** No outsider sees the obligations. Anyone can verify the netting.

Everything ran on `qorechain-diana`. Native transactions: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`
or `https://explore.qore.network/tx/<hash>` (switch to testnet). EVM (chain 9800):
`cast receipt <0x hash> --rpc-url https://evm-testnet.qore.host`. With no key, `cd ops && npm run judge` checks the six
requirements and `npm run proof:check` re-reads every transaction cited in [`PROOF.md`](PROOF.md)
(from [`evidence/claims.json`](evidence/claims.json)). Superseded courts and drills: [`docs/HISTORY.md`](docs/HISTORY.md).

## By requirement (newest first)

**Netting proven on chain**
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md#since-epoch-29-every-member-attests-c-nettingverifierv2-court-v7): since epoch 29, `NettingVerifierV2` proves a statement only with the STARK and every member's ML-DSA-87 co-signature over `C` (epoch 29 `0x3d2569bb…7146`); a malicious prover's proof, signed by everyone, refused by the STARK (`InvalidProof`, `0xa3681998…c332`); court v7 refuses epoch 29's `lock` before the proof (`0x7938816d…c6d5`) and accepts the identical lock after it (`0x64b30aaf…2ead`); the daemon proves every later epoch
- [`evidence/stark-netting.md`](evidence/stark-netting.md): the RISC Zero receipt of epoch 19, its commitment equal to the one `NettingVerifier` proved
- [`evidence/court.md`](evidence/court.md#court-v6-lock-and-claim-require-the-netting-proof): court v6 refuses epoch 26's `lock` before its proof (`0xf9b764c1…a954`), accepts it after (`0x87a7a58c…bf63`)
- [`evidence/stark-onchain.md`](evidence/stark-onchain.md): the daemon proves every epoch from 25 (epoch 25 `0x8bde4195…a7ae`); a tampered proof refused with `InvalidProof` (`0x66e9ddf6…1b4a`); confidential epoch 19 proven (`0x79af99f6…1016`), demo epoch 20 (`0x4932e5ca…1593`); security bits and the honest-verifier zero-knowledge argument

**ML-DSA-signed batches**
- [`evidence/failover.md`](evidence/failover.md): a bonded standby submitter while the operator is down (its batch is not anchored)
- [`evidence/epoch-1.md`](evidence/epoch-1.md): batch 0 `561B7C12…` anchored with the operator's ML-DSA-87 key in its own submission
- [`evidence/setup.md`](evidence/setup.md): rollup creation, keys, bonds

**Withdrawal**
- [`evidence/ibc-exit.md`](evidence/ibc-exit.md): a member's settled QOR leaves for Osmosis testnet over IBC
- [`evidence/withdrawal.md`](evidence/withdrawal.md): two withdrawals in batch 27, each executed by its member (`DB3052D2…`, `99BC69E6…`); the first, 10 QOR (`4D7A9C05…`); the Python re-execution of every batch

**Verified settlement receipt**
- [`evidence/anchor-verifier.md`](evidence/anchor-verifier.md): every anchored batch verified with `pqcVerify` and recorded in Solidity
- [`evidence/receipts/`](evidence/receipts): settlement receipts, 6/6 checks; tampered copies fail
- [`evidence/inbox/setoff-1.jsonl`](evidence/inbox/setoff-1.jsonl): the inbox archive, checked against every batch's data hash

**Watchtower**
- [`evidence/fleet-audit.md`](evidence/fleet-audit.md): <!-- n:fleet.reproduced -->2,263/2,263<!-- /n --> batches of every qledger-v1 rollup reproduced (<!-- n:fleet.other -->2,235 of 2,235<!-- /n --> of the other rollups)
- [`evidence/court.md`](evidence/court.md): payment attestations for the 2-of-3 watchtower quorum; a lying watchtower refused (`QuorumNotMet`); epoch 17's equivocation slashed, 90% burned
- [`evidence/watchtower-3.md`](evidence/watchtower-3.md): a watchtower with its own seed
- [`evidence/fraud-drill-3.md`](evidence/fraud-drill-3.md): our challenge, judged from the mempool, upheld (`770E3EC1…`, 500 QOR)
- [`evidence/statement-drill.md`](evidence/statement-drill.md): a false statement refused by every member, signed alerts

**ML-KEM data protection**
- [`evidence/disclosure.md`](evidence/disclosure.md): one obligation of confidential epoch 11 disclosed to an auditor; the others stay sealed
- [`evidence/confidential-epoch.md`](evidence/confidential-epoch.md): confidential epochs (no published reader), padded posts, hybrid ML-KEM-1024 + X25519
- [`evidence/member-removal.md`](evidence/member-removal.md): a removed member cannot read the new epoch
- [`evidence/epoch-1.md`](evidence/epoch-1.md): epoch key sealed to each member's registered ML-KEM-1024 key (`F4D1CEAF…`)

**Threat model**
- [`evidence/key-rotation.md`](evidence/key-rotation.md): post-quantum key rotation with `MemberKeys` (`0x7ea028a5…6759`): a throwaway account rotates K1 → K2 on QoreChain (`D0D85CCD…EFE4`); the re-pin signed by K2 refused (`BadOldKeySignature`, `0xf9e427f1…4cc0`), signed by K1 accepted from epoch 37 (`0x2cb38da5…ce76`), its replay refused (`OldKeyMismatch`, `0xf8620d8d…068a`)
- [`evidence/qday-twin.md`](evidence/qday-twin.md): a classical twin drained with a recovered key; the same key refused by the court and the chain
- [`evidence/redteam.md`](evidence/redteam.md): 25 court and anchor attacks replayed against the deployed contracts
- [`THREAT_MODEL.md`](THREAT_MODEL.md), [`LIMITS.md`](LIMITS.md)

**Beyond the rollup**
- [`evidence/anchor-registry.md`](evidence/anchor-registry.md): anchors of every active rollup recorded after `pqcVerify` and attested final
- [`evidence/operations.jsonl`](evidence/operations.jsonl): every daemon cycle
- [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json): every address

## Counts

<!-- numbers:start -->

Measured at native height 10,972,711 (EVM block 10,972,711), 2026-11-29 13:57 UTC, by `npm run docs:numbers`; repo numbers re-counted by `npm run docs:check` in CI.

| What | Value |
|---|---|
| `setoff-1` batches | 66 submitted, 62 finalized; 65 ML-DSA-87 anchors on L1 |
| AnchorVerifier (Solidity, `pqcVerify`) | 64 `setoff-1` anchors recorded (`0xfb592327…`) |
| AnchorRegistry (any rollup) | 41 anchors of 16 rollups recorded; 35 (14 rollups) attested final by a watchtower quorum |
| Netting proven on chain (every `NettingVerifier`) | 14 statements: V1 epochs 19, 20, 24, 25, 26, 27, 28; V2 epochs 29, 31, 33, 34; V3 epochs 35, 36; V4 epoch 37 ([evidence](evidence/stark-onchain.md)) |
| Epochs opened | 39 (latest 39): 24 demo (readable with the published observer key), 15 confidential |
| Daemon cycles logged | 23 in [`evidence/operations.jsonl`](evidence/operations.jsonl) (epochs 8–36) |
| Withdrawals executed on L1 | 32 `MsgExecuteWithdrawal` for `setoff-1` |
| ClearingCourt v9 (live) | `lock`/`claim` only for netting-proven statements; bond 300 QOR; margins member-a 40, member-b 40, member-c 40 QOR; 2-of-3 watchtowers; `firstEpoch` 37 |
| Fleet audit | 2,263/2,263 batches of 16 qledger-v1 rollups reproduced (2,235 of 15 other rollups), 2026-11-28T20:01 UTC ([audit](evidence/fleet-audit.md)) |
| Claims | 89/89 hold at height 10,971,406, 2026-11-29 13:25 UTC ([PROOF.md](PROOF.md)) |
| Tests (declared in the test files) | core 57, ops 6, web 71, contracts 284 (Foundry), tools 38 (Python); 456 in all |

<!-- numbers:end -->

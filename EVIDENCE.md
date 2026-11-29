# Evidence

**Setoff — the confidential STARK rollup on QoreChain.** Nobody sees the obligations. Anyone can verify the netting:
the zero-knowledge STARK of confidential epoch 19's netting was verified by `NettingVerifier` on chain 9800,
`0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016` ([evidence](evidence/stark-onchain.md)).

Everything ran on `qorechain-diana`. Native transactions: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`
or `https://explore.qore.network/tx/<hash>` (switch to testnet). EVM: `cast receipt <0x hash> --rpc-url https://evm-testnet.qore.host` (or `eth_getTransactionReceipt` on that JSON-RPC).

Re-check it yourself without any key: `cd ops && npm run verify`. Every claim is also numbered in
[`PROOF.md`](PROOF.md) (from [`evidence/claims.json`](evidence/claims.json)) and re-read from the chain by
`npm run proof:check`, every 6 hours in CI. A second implementation sharing no code, `tools/independent_check.py`, re-verifies every
signature and re-executes every batch of qledger-v1 in Python ([`evidence/withdrawal.md`](evidence/withdrawal.md)).

## Counts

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

## By requirement

| Requirement | Where it is shown |
|---|---|
| Netting proven on chain | a zero-knowledge STARK of the netting verified by `NettingVerifier` (confidential epoch 19 `0x79af99f6…1016`, demo epoch 20 `0x4932e5ca…1593`); a tampered proof refused with `InvalidProof` before the honest proof (`0x66e9ddf6…1b4a`, via `ProofProbe`); `NettingGate` locked margin for the proven epoch and refused unproven epoch 18 (`0x5e049813…cac3`); court v6 requires the proof in `lock`/`claim`, and the daemon proves every epoch from 25 (epoch 25 `0x8bde4195…a7ae`, v6 lock `0x7720f0ab…bfa3`) ([`evidence/stark-onchain.md`](evidence/stark-onchain.md); claims C59–C64) |
| ML-DSA-signed batches | every batch of `setoff-1` is anchored with the operator's ML-DSA-87 key in the same transaction ([epoch 1](evidence/epoch-1.md), batch 0 `561B7C12…`) |
| Withdrawal | member-b's 10 QOR qledger withdrawal (`89A2B7D8…`) in batch 2, paid on L1 after finality ([`evidence/withdrawal.md`](evidence/withdrawal.md)) |
| Verified settlement receipt | three verifiers: the RDK against chain state ([`evidence/receipts/`](evidence/receipts), 6/6 checks, tampered copies fail), the browser (web app), and Solidity: every anchor recorded by [`AnchorVerifier`](evidence/anchor-verifier.md) after `pqcVerify` |
| Watchtower | money layer: [fraud drills 1](evidence/fraud-drill-1.md), [2](evidence/fraud-drill-2.md) and [3](evidence/fraud-drill-3.md) (our challenge upheld, judged from the mempool); private layer: [statement drill](evidence/statement-drill.md) (signed alerts); payment attestations for the [court](evidence/court.md)'s watchtower quorum (v5: three watchtowers, quorum 2; v3–v4: two of two) |
| ML-KEM data protection | every obligation sealed under an epoch key that is sealed to members' registered ML-KEM-1024 keys ([epoch 1](evidence/epoch-1.md)), in hybrid ML-KEM-1024 + X25519 since epoch 19, with sealed posts padded to one size since epoch 14 ([confidential epochs](evidence/confidential-epoch.md)); [member removal](evidence/member-removal.md) |
| Threat model | [`THREAT_MODEL.md`](THREAT_MODEL.md), [`LIMITS.md`](LIMITS.md), [red team](evidence/redteam.md) |

## By file

| File | What |
|---|---|
| [`evidence/stark-onchain.md`](evidence/stark-onchain.md) | the netting STARK verified on chain: every transaction, gas, security bits, the zero-knowledge argument, what is and is not proven on chain |
| [`evidence/setup.md`](evidence/setup.md) | rollup creation, keys, bonds |
| [`evidence/epoch-1.md`](evidence/epoch-1.md) | first epoch end to end |
| [`evidence/fraud-drill-1.md`](evidence/fraud-drill-1.md) | forged batch rejected, bond slashed |
| [`evidence/fraud-drill-2.md`](evidence/fraud-drill-2.md) | second forged batch rejected; sentinel verdict in 614 ms |
| [`evidence/statement-drill.md`](evidence/statement-drill.md) | false statement refused, alerts, equivocation slashed |
| [`evidence/member-removal.md`](evidence/member-removal.md) | removed member cannot read the new epoch |
| [`evidence/pqc-precompile-probe.md`](evidence/pqc-precompile-probe.md) | `pqcVerify` / `pqcKeyStatus` probe, relayer and observer |
| [`evidence/court.md`](evidence/court.md) | ClearingCourt v2 (slash, claim executed, claim disproved, signed withdrawal), v3 (two watchtowers, quorum 2; epoch 5 claims) v4 (after the red-team round: pinned keys, lock, claim deadline), v6 (lock and claim require the netting proof) and v5, active (`firstEpoch` 13, three watchtowers with quorum 2, one slash per epoch, epoch 17's equivocation slashed) |
| [`PROOF.md`](PROOF.md), [`evidence/claims.json`](evidence/claims.json) | <!-- n:claims.total -->69<!-- /n --> numbered claims re-checked against the chain |
| [`evidence/inbox/setoff-1.jsonl`](evidence/inbox/setoff-1.jsonl) | the inbox archive, checked against every batch's data hash and the head accumulator; `verify` falls back to it if the chain prunes posts |
| [`evidence/withdrawal.md`](evidence/withdrawal.md) | 10 QOR withdrawn to L1 |
| [`evidence/epoch-4-demo.md`](evidence/epoch-4-demo.md) | a full epoch in one command |
| [`evidence/receipts/`](evidence/receipts) | settlement receipts and their verification |
| [`evidence/anchor-verifier.md`](evidence/anchor-verifier.md) | every anchored batch verified with `pqcVerify` and recorded in Solidity (the count is re-read by `npm run judge`) |
| [`evidence/fraud-drill-3.md`](evidence/fraud-drill-3.md) | our watchtower wins the fraud race from the mempool |
| [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json) | every address |
| [`evidence/anchor-registry.md`](evidence/anchor-registry.md) | anchors of every active rollup recorded on chain after `pqcVerify`, and attested final by a watchtower quorum (current counts in the block above) |
| [`evidence/fleet-audit.md`](evidence/fleet-audit.md) | <!-- n:fleet.reproduced -->2,263/2,263<!-- /n --> batches of every qledger-v1 rollup reproduced (<!-- n:fleet.other -->2,235 of 2,235<!-- /n --> of the other rollups), wrapped posts included |
| [`evidence/failover.md`](evidence/failover.md) | standby submitter while the operator is down |
| [`evidence/confidential-epoch.md`](evidence/confidential-epoch.md) | a confidential epoch |
| [`evidence/operations.jsonl`](evidence/operations.jsonl) | operations daemon cycles (payment-provider scenario) |
| [`evidence/watchtower-3.md`](evidence/watchtower-3.md) | a third watchtower with its own seed, in court v5's quorum set; the setup incident and its fix |
| [`evidence/qday-twin.md`](evidence/qday-twin.md) | Q-Day: a classical twin drained with a key recovered from its public key; the same key refused by the court and the chain |
| [`evidence/redteam.md`](evidence/redteam.md) | 25 court and anchor attacks replayed with `eth_call` against the deployed contracts, each next to an honest control |
| [`evidence/stark-netting.md`](evidence/stark-netting.md) | the RISC Zero receipt that the netting commitment holds the debtor-signed obligations: in progress, none published yet (LIMITS §3) |
| [`evidence/disclosure.md`](evidence/disclosure.md) | one obligation of confidential epoch 11 disclosed to an auditor, checked against the chain; the others stay sealed |
| [`evidence/ibc-exit.md`](evidence/ibc-exit.md) | a member's settled QOR leaves QoreChain over IBC to Osmosis testnet |

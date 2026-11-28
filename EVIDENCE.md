# Evidence

Everything ran on `qorechain-diana`. Native transactions: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`
or `https://explore.qore.network/tx/<hash>` (switch to testnet). EVM: `https://explore.qore.network/tx/0x…`.

Re-check it yourself without any key: `cd ops && npm run verify`. Every claim is also numbered in
[`PROOF.md`](PROOF.md) (from [`evidence/claims.json`](evidence/claims.json)) and re-read from the chain by
`npm run proof:check`, every 6 hours in CI. A second implementation sharing no code, `tools/independent_check.py`, re-verifies every
signature and re-executes every batch of qledger-v1 in Python ([`evidence/withdrawal.md`](evidence/withdrawal.md)).

| Requirement | Where it is shown |
|---|---|
| ML-DSA-signed batches | every batch of `setoff-1` is anchored with the operator's ML-DSA-87 key in the same transaction ([epoch 1](evidence/epoch-1.md), batch 0 `561B7C12…`) |
| Withdrawal | member-b's 10 QOR qledger withdrawal (`89A2B7D8…`) in batch 2, paid on L1 after finality ([`evidence/withdrawal.md`](evidence/withdrawal.md)) |
| Verified settlement receipt | three verifiers: the RDK against chain state ([`evidence/receipts/`](evidence/receipts), 6/6 checks, tampered copies fail), the browser (web app), and Solidity: every anchor recorded by [`AnchorVerifier`](evidence/anchor-verifier.md) after `pqcVerify` |
| Watchtower | money layer: [fraud drills 1](evidence/fraud-drill-1.md), [2](evidence/fraud-drill-2.md) and [3](evidence/fraud-drill-3.md) (our challenge upheld, judged from the mempool); private layer: [statement drill](evidence/statement-drill.md) (signed alerts); payment attestations from two watchtowers, a quorum of two in the [court](evidence/court.md) (v3, v4) |
| ML-KEM data protection | every obligation sealed under an epoch key that is sealed to members' registered ML-KEM-1024 keys ([epoch 1](evidence/epoch-1.md)); [member removal](evidence/member-removal.md) |
| Threat model | [`THREAT_MODEL.md`](THREAT_MODEL.md), [`LIMITS.md`](LIMITS.md) |

| File | What |
|---|---|
| [`evidence/setup.md`](evidence/setup.md) | rollup creation, keys, bonds |
| [`evidence/epoch-1.md`](evidence/epoch-1.md) | first epoch end to end |
| [`evidence/fraud-drill-1.md`](evidence/fraud-drill-1.md) | forged batch rejected, bond slashed |
| [`evidence/fraud-drill-2.md`](evidence/fraud-drill-2.md) | second forged batch rejected; sentinel verdict in 614 ms |
| [`evidence/statement-drill.md`](evidence/statement-drill.md) | false statement refused, alerts, equivocation slashed |
| [`evidence/member-removal.md`](evidence/member-removal.md) | removed member cannot read the new epoch |
| [`evidence/pqc-precompile-probe.md`](evidence/pqc-precompile-probe.md) | `pqcVerify` / `pqcKeyStatus` probe, relayer and observer |
| [`evidence/court.md`](evidence/court.md) | ClearingCourt v2 (slash, claim executed, claim disproved, signed withdrawal), v3 (two watchtowers, quorum 2; epoch 5 claims) and v4 (after the red-team round: pinned keys, lock, claim deadline) |
| [`PROOF.md`](PROOF.md), [`evidence/claims.json`](evidence/claims.json) | 58 numbered claims re-checked against the chain |
| [`evidence/inbox/setoff-1.jsonl`](evidence/inbox/setoff-1.jsonl) | the inbox archive, checked against every batch's data hash and the head accumulator; `verify` falls back to it if the chain prunes posts |
| [`evidence/withdrawal.md`](evidence/withdrawal.md) | 10 QOR withdrawn to L1 |
| [`evidence/epoch-4-demo.md`](evidence/epoch-4-demo.md) | a full epoch in one command |
| [`evidence/receipts/`](evidence/receipts) | settlement receipts and their verification |
| [`evidence/anchor-verifier.md`](evidence/anchor-verifier.md) | every anchored batch verified with `pqcVerify` and recorded in Solidity (the count is re-read by `npm run judge`) |
| [`evidence/fraud-drill-3.md`](evidence/fraud-drill-3.md) | our watchtower wins the fraud race from the mempool |
| [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json) | every address |
| [`evidence/anchor-registry.md`](evidence/anchor-registry.md) | 41 anchors of 16 rollups recorded on chain, 35 attested final |
| [`evidence/fleet-audit.md`](evidence/fleet-audit.md) | 2,263/2,263 batches of every qledger-v1 rollup reproduced (2,235 of 15 other rollups), wrapped posts included |
| [`evidence/failover.md`](evidence/failover.md) | standby submitter while the operator is down |
| [`evidence/confidential-epoch.md`](evidence/confidential-epoch.md) | a confidential epoch |
| [`evidence/operations.jsonl`](evidence/operations.jsonl) | operations daemon cycles (payment-provider scenario) |
| [`evidence/watchtower-3.md`](evidence/watchtower-3.md) | a third watchtower with its own seed; the setup incident and its fix |
| [`evidence/disclosure.md`](evidence/disclosure.md) | one obligation of confidential epoch 11 disclosed to an auditor, checked against the chain; the others stay sealed |
| [`evidence/ibc-exit.md`](evidence/ibc-exit.md) | a member's settled QOR leaves QoreChain over IBC to Osmosis testnet |

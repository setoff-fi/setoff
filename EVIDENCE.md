# Evidence

Everything ran on `qorechain-diana`. Native transactions: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`
or `https://explore.qore.network/tx/<hash>` (switch to testnet). EVM: `https://explore.qore.network/tx/0x…`.

Re-check it yourself without any key: `cd ops && npm run verify`.

| Requirement | Where it is shown |
|---|---|
| ML-DSA-signed batches | every batch of `setoff-1` is anchored with the operator's ML-DSA-87 key in the same transaction ([epoch 1](evidence/epoch-1.md), batch 0 `561B7C12…`) |
| Withdrawal | member-b's 10 QOR qledger withdrawal (`89A2B7D8…`) in batch 2, paid on L1 after finality ([`evidence/withdrawal.md`](evidence/withdrawal.md)) |
| Verified settlement receipt | three verifiers: the RDK against chain state ([`evidence/receipts/`](evidence/receipts), 6/6 checks, tampered copies fail), the browser (web app), and Solidity: every anchor recorded by [`AnchorVerifier`](evidence/anchor-verifier.md) after `pqcVerify` |
| Watchtower | money layer: [fraud drills 1](evidence/fraud-drill-1.md) and [2](evidence/fraud-drill-2.md); private layer: [statement drill](evidence/statement-drill.md) (signed alerts); payment attestations used by the [court](evidence/court.md) |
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
| [`evidence/court.md`](evidence/court.md) | ClearingCourt deployment, margins, slash, claims, attestations, a disproved claim |
| [`evidence/withdrawal.md`](evidence/withdrawal.md) | 10 QOR withdrawn to L1 |
| [`evidence/epoch-4-demo.md`](evidence/epoch-4-demo.md) | a full epoch in one command |
| [`evidence/receipts/`](evidence/receipts) | settlement receipts and their verification |
| [`evidence/anchor-verifier.md`](evidence/anchor-verifier.md) | all 10 anchors verified and recorded in Solidity |
| [`evidence/fraud-drill-3.md`](evidence/fraud-drill-3.md) | our watchtower wins the fraud race from the mempool |
| [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json) | every address |

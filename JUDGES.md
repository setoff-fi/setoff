# Setoff in five minutes

**Setoff — the confidential STARK rollup on QoreChain.** No outsider sees the obligations. Anyone can verify the netting.

What is proven on chain and what is checked off chain: [README](README.md) (first paragraph) and [LIMITS §3](LIMITS.md).
The operator relays the obligations and does read them (LIMITS §1); outsiders, the chain and non-members do not.

## 1. One command (no key, about 10 s)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci
cd ops && npm run judge     # the six requirements, PASS/FAIL each; exit code 0 when all pass
```

Two more keyless checks worth one minute each:

- `(cd ../contracts && forge build) && npm run bytecode`: the bytecode deployed at every address of
  [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json) is exactly the code in `contracts/src`.
- `python3 tools/stark_verify.py --all` (with `pip install dilithium-py==1.5.1`): an independent Python verifier, no
  shared code, rebuilds every netting proof the chain accepted from its calldata and re-checks the STARK and every
  ML-DSA-87 signature. More in the [README](README.md#verify-it-yourself-without-a-key).

## 2. Six transactions, in priority order

| # | What it shows | Transaction | Evidence |
|---|---|---|---|
| 1 | **Netting proven on chain, with every member's attestation**: `NettingVerifierV2.proveStaged` verifies the honest-verifier zero-knowledge STARK of confidential epoch 29's netting, the operator's ML-DSA-87 statement signature and the ML-DSA-87 co-signatures of all 3 members over the commitment `C` and the member list (≈ 11.7M gas executed) | EVM `0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146` | [stark-onchain](evidence/stark-onchain.md) |
| 2 | **A malicious proof refused by the STARK itself**: a malicious prover's consistently committed proof (one constraint violated), signed by the operator and all three members, refused with `InvalidProof`, recorded by `ProofProbeV2` | EVM `0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332` | [stark-onchain](evidence/stark-onchain.md#since-epoch-29-every-member-attests-c-nettingverifierv2-court-v7) |
| 3 | **Court v7 refuses an unproven plan, then accepts the identical lock**: `lock` on epoch 29 payment 0 before the proof reverts `NettingNotProven`; the same call after the proof locks the margin | EVM `0x7938816dc2ddfd3bc024515b1c9304d869925aad963d726f9e89361b84dbc6d5` → `0x64b30aafd4701221e2e891f38d7d2752488ff1dfc23b29c128124d62c3d62ead` | [stark-onchain](evidence/stark-onchain.md) |
| 4 | **The watchtower's fraud challenge**: a forged batch judged from the mempool in 591 ms, our challenge upheld in the next block, 500 QOR reward | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` | [fraud drill 3](evidence/fraud-drill-3.md) |
| 5 | **A sealed obligation**: 4.8 KB sealed under an epoch key sealed to each member's registered ML-KEM-1024 key; unreadable without it | `3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3` | [epoch 1](evidence/epoch-1.md) · [confidential epochs](evidence/confidential-epoch.md) |
| 6 | **An anchored batch**: batch 0 submitted with the operator's ML-DSA-87 anchor; its settlement receipt passes 6/6 checks, recorded in Solidity by `AnchorVerifier` | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` | [epoch 1](evidence/epoch-1.md) · [receipts](evidence/receipts) · [AnchorVerifier](evidence/anchor-verifier.md) |

Native hashes: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`. EVM hashes:
`cast receipt <0x hash> --rpc-url https://evm-testnet.qore.host`. The daemon proves every later epoch the same way
(`NettingProven` events of the verifier; the web app's *Proofs* page lists and re-verifies them). The live court and
its verifier are `clearingCourt` and the verifier naming it in the deployments file; `npm run judge` asserts that the
live court reads that verifier. Everything else, including withdrawals: [EVIDENCE.md](EVIDENCE.md).

## 3. Where each check lives

| Check | Code |
|---|---|
| Netting STARK (DEEP-ALI + FRI over Stark252, Keccak-256 Merkle paths and Fiat–Shamir, AIR constraints) | [`contracts/src/NettingStarkV2.sol`](contracts/src/NettingStarkV2.sol) |
| Statement binding, the deterministic plan, `pqcVerify` of the operator's statement signature and of **every** listed member's cosign2 over `C` and the member list; `proven(H(statement))` | [`contracts/src/NettingVerifierV2.sol`](contracts/src/NettingVerifierV2.sol) |
| Court: `lock`/`claim` revert `NettingNotProven` unless the verifier proved the statement; keys pinned; every member, operator and watchtower action verified with ML-DSA-87 | [`contracts/src/ClearingCourt.sol`](contracts/src/ClearingCourt.sol) |
| `pqcKeyStatus` / `pqcVerify`, fail closed on empty data, key must be ML-DSA-87 with proven possession | [`contracts/src/Pqc.sol`](contracts/src/Pqc.sol) |
| Anchors verified on chain (one rollup / every rollup) | [`AnchorVerifier.sol`](contracts/src/AnchorVerifier.sol), [`AnchorRegistry.sol`](contracts/src/AnchorRegistry.sol) |
| Obligations, statements, co-signatures, attestations verified off chain against registered keys | [`core/src/messages.ts`](core/src/messages.ts), [`core/src/clearing.ts`](core/src/clearing.ts) |
| ML-KEM-1024 sealing of epoch keys and obligations (QoreSeal, registered keys only) | [`core/src/posts.ts`](core/src/posts.ts) |
| The same STARK re-verified independently: TypeScript in the browser, Python with no shared code | [`core/src/stark/`](core/src/stark), [`tools/stark_verify.py`](tools/stark_verify.py) |

Security of the STARK (80 queries, 26 bits of proof of work), capped by Keccak-256: 128 bits classically; against a
quantum adversary (QROM) ≈ 85 bits conjectured and ≈ 73 proven
([figures](evidence/stark-onchain.md)). The verifier is our code, reviewed internally
([audit](evidence/stark-audit.md)), not externally audited.

What is attacked and what stays open: [THREAT_MODEL.md](THREAT_MODEL.md), [LIMITS.md](LIMITS.md). Tests:
<!-- n:tests.total -->344<!-- /n --> declared, <!-- n:tests.contracts -->199<!-- /n --> of them Foundry. Earlier courts
(v6 and NettingVerifier v1, epochs 19–28) and drills: [docs/HISTORY.md](docs/HISTORY.md),
[stark-onchain](evidence/stark-onchain.md).

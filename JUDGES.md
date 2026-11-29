# Setoff in five minutes

**Setoff — the confidential STARK rollup on QoreChain.** Nobody sees the obligations. Anyone can verify the netting.

What is proven on chain and what is checked off chain: [README](README.md) (first paragraph) and [LIMITS §3](LIMITS.md).

## 1. One command (no key, about 10 s)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci
cd ops && npm run judge     # the six requirements, PASS/FAIL each; exit code 0 when all pass
```

Deeper keyless checks (`npm run verify`, `npm run proof:check`, the independent Python check) are listed in the
[README](README.md#verify-it-yourself-without-a-key).

## 2. Six transactions, in priority order

| # | What it shows | Transaction | Evidence |
|---|---|---|---|
| 1 | **Netting STARK verified on chain**: `NettingVerifier.proveStaged` verifies the zero-knowledge STARK of confidential epoch 19's netting (8 obligations) and the operator's ML-DSA-87 signature, 18.0M gas. A tampered copy is refused by the STARK itself (`InvalidProof`, `0x66e9ddf6…1b4a`) | EVM `0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016` | [stark-onchain](evidence/stark-onchain.md) |
| 2 | **Court v6 refuses an unproven plan**: `lock` on epoch 26 before its proof reverts `NettingNotProven`; after the proof the same lock succeeds (`0x87a7a58c…bf63`) | EVM `0xf9b764c131f3158594b2a6df51764306c7cdd0bb593a938fb90277378fe8a954` | [court](evidence/court.md#court-v6-lock-and-claim-require-the-netting-proof) |
| 3 | **The watchtower's fraud challenge**: a forged batch judged from the mempool in 591 ms, our challenge upheld in the next block, 500 QOR reward | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` | [fraud drill 3](evidence/fraud-drill-3.md) |
| 4 | **A sealed obligation**: 4.8 KB sealed under an epoch key sealed to each member's registered ML-KEM-1024 key; unreadable without it | `3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3` | [epoch 1](evidence/epoch-1.md) · [confidential epochs](evidence/confidential-epoch.md) |
| 5 | **An anchored batch**: batch 0 submitted with the operator's ML-DSA-87 anchor; its settlement receipt passes 6/6 checks, recorded in Solidity by `AnchorVerifier` | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` | [epoch 1](evidence/epoch-1.md) · [receipts](evidence/receipts) · [AnchorVerifier](evidence/anchor-verifier.md) |
| 6 | **A member-executed withdrawal**: member-a sends `MsgExecuteWithdrawal` itself, with its Merkle path against batch 27's withdrawals root | `DB3052D2EABC2F3C6EE7ABA7F2AD89FA8CD70C3E7EF73E4104DEBA3CAC677D47` | [withdrawal](evidence/withdrawal.md) |

Native hashes: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`. EVM hashes:
`cast receipt <0x hash> --rpc-url https://evm-testnet.qore.host`. Everything else: [EVIDENCE.md](EVIDENCE.md).

## 3. Where each post-quantum check lives

| Check | Code |
|---|---|
| `pqcKeyStatus` / `pqcVerify`, fail closed on empty data, key must be ML-DSA-87 with proven possession | [`contracts/src/Pqc.sol`](contracts/src/Pqc.sol) lines 22–46 |
| Court: keys pinned at construction / first deposit; every member, operator and watchtower action verified | [`contracts/src/ClearingCourt.sol`](contracts/src/ClearingCourt.sol) lines 216, 312, 479–502 |
| Netting STARK (FRI, Merkle paths, constraints), plan binding, `pqcVerify` of the operator's signature | [`contracts/src/NettingStark.sol`](contracts/src/NettingStark.sol), [`contracts/src/NettingVerifier.sol`](contracts/src/NettingVerifier.sol) |
| Anchors verified on chain (one rollup / every rollup) | [`AnchorVerifier.sol`](contracts/src/AnchorVerifier.sol) line 84, [`AnchorRegistry.sol`](contracts/src/AnchorRegistry.sol) lines 139, 186 |
| Obligations, statements, co-signatures, attestations verified off chain against registered keys | [`core/src/messages.ts`](core/src/messages.ts) lines 115, 220; [`core/src/clearing.ts`](core/src/clearing.ts) line 183 |
| ML-KEM-1024 sealing of epoch keys and obligations (QoreSeal, registered keys only) | [`core/src/posts.ts`](core/src/posts.ts) |

What is attacked and what stays open: [THREAT_MODEL.md](THREAT_MODEL.md), [LIMITS.md](LIMITS.md). Tests:
<!-- n:tests.total -->344<!-- /n --> declared, <!-- n:tests.contracts -->199<!-- /n --> of them Foundry. Earlier courts
and drills: [docs/HISTORY.md](docs/HISTORY.md).

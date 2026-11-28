# Setoff in five minutes, for judges

**What it is.** Three payment providers (fictional: Halden Pay, Corvid Remit, Tessel Wallet) owe each other money all
day. They record every obligation **sealed with ML-KEM-1024** to the current members; at the close they **co-sign the
net plan with ML-DSA-87**; only the net transfers reach `setoff-1`, a native `qledger-v1` rollup protected by fraud
proofs and ML-DSA-87 anchors. A **ClearingCourt** on the EVM lane enforces the promises with nothing but
`pqcVerify`: margin for defaults, a quorum of watchtowers for disproofs, slashing for an operator that signs twice.

## 1. Check everything without a key (2 minutes)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci   # ~10 s
cd ops && npm run judge           # the six requirements, PASS/FAIL each, ~10 s, exit code 0 when all pass
npm run verify          # outsider vs member replay, batches re-executed, receipts, court, anchors,
                                  # PQ status of every evidence transaction (QoreChain MCP get_pq_status)
npm run proof:check               # 55 numbered claims (PROOF.md) re-read from the chain
cd .. && python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1 && .venv/bin/python tools/independent_check.py   # no shared code
```

## 2. The ten transactions that matter

| # | What | Transaction |
|---|---|---|
| 1 | Rollup `setoff-1` created (custom, optimistic, `qledger-v1`, based) | `237C0A5AF144649CCC6D8F5730F71F7A44E7E694219B45EC0213BE5EBF69FFD1` |
| 2 | A sealed obligation: 4.8 KB nobody outside the epoch can read | `3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3` |
| 3 | Batch anchored with the creator's ML-DSA-87 key (receipt 6/6 checks) | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` |
| 4 | **Our watchtower wins the fraud race from the mempool** (forged batch rejected next block, 500 QOR reward) | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` |
| 5 | A false operator statement: every member refuses, the watchtower posts a signed alert | `356B0918D2F68D0A333D1F5F979E56F09ED63D3C0FF79BEBC6D0C3F811041D39` |
| 6 | Equivocation slashed in the court with real `pqcVerify` | `0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3` |
| 7 | A defaulting member's creditor paid from its margin | `0xb1af371d267605c4c7e7e0cff942c8486e126f1f59317615efd2cfeb0aeb2cf6` |
| 8 | Withdrawal paid on L1 with its withdrawal proof after finality | `4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1` |
| 9 | Q-Day twin: a classical contract drained with a recovered key; the same key refused by Setoff | [`evidence/qday-twin.md`](evidence/qday-twin.md) |
| 10 | AnchorRegistry: 41 anchors of 16 rollups recorded after `pqcVerify`, 35 attested final | `0xf57c019ed0f146d3c2e98d6c4a059bcd908ce1b32a004693176cb83385f3f975` |

All of them, and the rest of the evidence, are indexed in [`EVIDENCE.md`](EVIDENCE.md) and [`PROOF.md`](PROOF.md).

## 3. Where the post-quantum checks live

| Check | Code |
|---|---|
| `pqcKeyStatus` / `pqcVerify` calls, fail closed on empty data, key must be ML-DSA-87 with proven possession | [`contracts/src/Pqc.sol`](contracts/src/Pqc.sol) lines 22–46 |
| Court: keys pinned at construction / first deposit, every member, operator and watchtower action verified | [`contracts/src/ClearingCourt.sol`](contracts/src/ClearingCourt.sol) lines 216, 312, 479–502 |
| Anchors verified on chain (one rollup / every rollup) | [`AnchorVerifier.sol`](contracts/src/AnchorVerifier.sol) line 84, [`AnchorRegistry.sol`](contracts/src/AnchorRegistry.sol) lines 139, 186 |
| Obligations, statements, co-signatures, attestations verified off chain against registered keys | [`core/src/messages.ts`](core/src/messages.ts) lines 115, 220; [`core/src/clearing.ts`](core/src/clearing.ts) line 183 |
| ML-KEM-1024 sealing of epoch keys and obligations (QoreSeal, `mlkem` mode, registered keys only) | [`core/src/posts.ts`](core/src/posts.ts) |

## 4. What we attacked, and what is still open

Attacked on testnet: three forged batches, a false statement, an equivocation, defaults, a false claim, a lying
watchtower, an unfunded "payment", forged and replayed withdrawals, a removed member, a stolen classical key, 25
replayed court attacks. A red-team round found 17 issues; every one is fixed or documented
([`THREAT_MODEL.md`](THREAT_MODEL.md)). What remains is in [`LIMITS.md`](LIMITS.md), stated plainly.

## 5. Quality

137 Foundry tests (incl. invariants and shared TypeScript/Solidity vectors), core/ops/web unit tests, CI on every push,
a scheduled job that re-verifies the live deployment, deployed bytecode checked against the source, a CycloneDX CBOM,
an MCP server, and [`AI_USAGE.md`](AI_USAGE.md).

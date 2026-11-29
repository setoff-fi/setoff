# Setoff in five minutes, for judges

**Setoff — the confidential STARK rollup on QoreChain.** Nobody sees the obligations. Anyone can verify the netting.

**What it is.** Three payment providers (fictional: Halden Pay, Corvid Remit, Tessel Wallet) owe each other money all
day. They record every obligation **sealed with ML-KEM-1024** to the current members; at the close they **co-sign the
net plan with ML-DSA-87**; only the net transfers reach `setoff-1`, a native `qledger-v1` rollup protected by fraud
proofs and ML-DSA-87 anchors. A **ClearingCourt** on the EVM lane enforces the promises with nothing but
`pqcVerify`: margin for defaults, a 2-of-3 watchtower quorum for disproofs (court v6, which also requires the netting proof), slashing for an operator that signs
twice. A **zero-knowledge STARK of the netting**, verified by `NettingVerifier` on QoreChain's EVM (chain 9800), shows
that a confidential epoch's plan nets its committed obligations, without revealing them.

## 0. In 30 seconds

Open [`0x79af99f6…1016`](evidence/stark-onchain.md):
`NettingVerifier.proveStaged` verified the STARK of confidential epoch 19's netting (8 obligations, 18.0M gas) and
emitted `NettingProven`. A tampered copy, sent before the honest proof of demo epoch 24, was refused by the STARK
itself: `InvalidProof`, recorded by `ProofProbe` ([`0x66e9ddf6…1b4a`](evidence/stark-onchain.md)),
and `NettingGate` refused to lock margin for unproven epoch 18
([`0x5e049813…cac3`](evidence/stark-onchain.md),
`NettingNotProven`). With no key, `cd ops && npm run proof:check` re-reads them (claims C59–C61). A member holding the
epoch key recomputes the commitment the proof was checked against with `npm run stark:check` (it needs that member's
seed). Details and what the proof does not cover: [`evidence/stark-onchain.md`](evidence/stark-onchain.md),
[LIMITS §3](LIMITS.md).

## 1. Check everything without a key (2 minutes)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci   # ~10 s
cd ops && npm run judge           # the six requirements, PASS/FAIL each, ~10 s, exit code 0 when all pass
npm run verify                    # outsider vs member replay, batches re-executed, receipts, court, anchors,
                                  # PQ status of every evidence transaction (QoreChain MCP get_pq_status)
npm run proof:check               # the numbered claims of PROOF.md, re-read from the chain (C59–C61: netting STARKs)
cd .. && python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1 && .venv/bin/python tools/independent_check.py   # no shared code
```

## 2. The eleven transactions that matter

| # | What | Transaction |
|---|---|---|
| 0 | **Netting proven on chain**: `NettingVerifier` verifies the zero-knowledge STARK of confidential epoch 19's netting and the operator's ML-DSA-87 netproof signature (18.0M gas); a tampered copy is refused with `InvalidProof` before the honest proof (`0x66e9ddf6…1b4a`, C65), the gate refuses unproven epoch 18 (`0x5e049813…cac3`). Court v6 (`0x0c5cd829…8e26`) refuses `lock`/`claim` itself without the proof, and the daemon proves every epoch from 25 (epoch 25 `0x8bde4195…a7ae`, then v6 locks its margin `0x7720f0ab…bfa3`; claims C62–C64) | `0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016` |
| 1 | Rollup `setoff-1` created (custom, optimistic, `qledger-v1`, based) | `237C0A5AF144649CCC6D8F5730F71F7A44E7E694219B45EC0213BE5EBF69FFD1` |
| 2 | A sealed obligation: 4.8 KB nobody outside the epoch can read | `3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3` |
| 3 | Batch anchored with the creator's ML-DSA-87 key (receipt 6/6 checks) | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` |
| 4 | **Our watchtower wins the fraud race from the mempool** (forged batch rejected next block, 500 QOR reward) | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` |
| 5 | A false operator statement: every member refuses, the watchtower posts a signed alert | `356B0918D2F68D0A333D1F5F979E56F09ED63D3C0FF79BEBC6D0C3F811041D39` |
| 6 | Equivocation (epoch 17) slashed on court v5 with real `pqcVerify`: 30 QOR to the reporter, 270 QOR burned (claim C54; the first slash, on v2, is C23) | `0xb56ccb2e034d38d311516b26c060c0549646fecac8e9e324d25cdadf442befa6` |
| 7 | A defaulting member's creditor paid from its margin | `0xb1af371d267605c4c7e7e0cff942c8486e126f1f59317615efd2cfeb0aeb2cf6` |
| 8 | Withdrawal paid on L1 with its withdrawal proof after finality | `4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1` |
| 9 | Q-Day twin: a classical contract drained with a recovered key; the same key refused by Setoff | [`evidence/qday-twin.md`](evidence/qday-twin.md) |
| 10 | AnchorRegistry: <!-- n:registry.recorded -->41<!-- /n --> anchors of <!-- n:registry.rollups -->16<!-- /n --> rollups recorded after `pqcVerify`, <!-- n:registry.final -->35<!-- /n --> attested final | `0xf57c019ed0f146d3c2e98d6c4a059bcd908ce1b32a004693176cb83385f3f975` |

All of them, and the rest of the evidence, are indexed in [`EVIDENCE.md`](EVIDENCE.md) and [`PROOF.md`](PROOF.md).

## 3. The numbers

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

## 4. Where the post-quantum checks live

| Check | Code |
|---|---|
| `pqcKeyStatus` / `pqcVerify` calls, fail closed on empty data, key must be ML-DSA-87 with proven possession | [`contracts/src/Pqc.sol`](contracts/src/Pqc.sol) lines 22–46 |
| Court: keys pinned at construction / first deposit, every member, operator and watchtower action verified | [`contracts/src/ClearingCourt.sol`](contracts/src/ClearingCourt.sol) lines 216, 312, 479–502 |
| Netting STARK verified on chain (FRI, Merkle paths, constraints; plan and `pqcVerify` of the netproof signature) | [`contracts/src/NettingStark.sol`](contracts/src/NettingStark.sol), [`contracts/src/NettingVerifier.sol`](contracts/src/NettingVerifier.sol) |
| Anchors verified on chain (one rollup / every rollup) | [`AnchorVerifier.sol`](contracts/src/AnchorVerifier.sol) line 84, [`AnchorRegistry.sol`](contracts/src/AnchorRegistry.sol) lines 139, 186 |
| Obligations, statements, co-signatures, attestations verified off chain against registered keys | [`core/src/messages.ts`](core/src/messages.ts) lines 115, 220; [`core/src/clearing.ts`](core/src/clearing.ts) line 183 |
| ML-KEM-1024 sealing of epoch keys and obligations (QoreSeal, `mlkem` mode, registered keys only) | [`core/src/posts.ts`](core/src/posts.ts) |

## 5. What we attacked, and what is still open

Attacked on testnet: three forged batches, a false statement, an equivocation, defaults, a false claim, a lying
watchtower, an unfunded "payment", forged and replayed withdrawals, a removed member, a stolen classical key, a
tampered netting STARK (refused on chain with `InvalidProof`), a malicious prover (Foundry and TypeScript), 25 replayed court attacks. A red-team round found 17 issues; every one is fixed or documented
([`THREAT_MODEL.md`](THREAT_MODEL.md)). What remains is in [`LIMITS.md`](LIMITS.md), stated plainly.

## 6. Quality

Tests declared in the repository: <!-- n:tests.total -->269<!-- /n --> in all, of which <!-- n:tests.contracts -->175<!-- /n -->
Foundry tests (incl. invariants and shared TypeScript/Solidity vectors); the split is in the block above. CI on every
push (including `npm run docs:check`, which fails if a count in the docs is stale), a scheduled job that re-verifies the
live deployment, deployed bytecode checked against the source, a CycloneDX CBOM, an MCP server, and
[`AI_USAGE.md`](AI_USAGE.md).

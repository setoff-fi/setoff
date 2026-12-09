# NettingVerifierV7: V6's proof, verified over several transactions (design, measurements, deployment)

Status: **live since epoch 113 (9 Dec).** `NettingVerifierV7` `0x6281789401255760c29d305e71a8d78b0921f56a`, court v12
(ClearingCourtV10's bytecode) `0xf4ed0168f124c02c282a966f2bbbd6cdd8bffa3f` and its `DebtorSignatures`
`0xfe27deee29bae3a4af707ed1ed303c0e694fdad9` (deployments `nettingVerifierV7`, `clearingCourtV12`, `debtorSignaturesV12`).
Court v11 and `NettingVerifierV6` proved epochs 55–110 ([V6-DESIGN](V6-DESIGN.md)).

## 1. Why

Since 8 Dec (between epochs 110 and 111) qorechain-diana refuses any EVM transaction that asks for more than
16,777,216 gas (2^24); the block gas limit is still 500M. `NettingVerifierV6.proveStaged` verifies a proof in one
transaction of about 25.3M gas (epoch 110: 25,319,401), so epochs 111 and 112 could not be proven on chain and court v11
refused their locks (`NettingNotProven`). V7 checks **the same proof** (AIR v6, its transcript and seed tag
`SETOFF/v6/stark-netting`, its 31,030-word layout, `PARAMS_V6`, the same prover) and the same signatures, over several
transactions, each well under the cap. Nothing in `core/src/stark` changed; only the address in the seed is V7's.

## 2. Design

[`NettingStarkV7.sol`](../contracts/v7/src/NettingStarkV7.sol) is NettingStarkV6 cut in two:

- `begin(pub, header)`: V6's `verify` up to and including the draw of the 120 distinct query indices (public input
  bounds, transcript, out-of-domain check at z, FRI betas, remainder, 26-bit proof of work). It reads only words
  0..189 of the proof (roots, T_k(z), T_k(ω·z), H(z), remainder, nonce).
- `query(header, words, index, challenges)`: V6's `_query` for one query, on the header and that query's 257 words.
- `verify` = `begin` + every query in order; the tests check it accepts and refuses exactly what V6's `verify` does.

[`NettingVerifierV7.sol`](../contracts/v7/src/NettingVerifierV7.sol):

1. `begin(statement, members, nets, C[2], opSig, memberSigs[8], roots[16], id)` (V6's `proveStaged` arguments; or
   `beginFrom(uploader, …)`): scope, members and payment plan, the operator's statement signature, every listed
   member's cosign6 (`DebtorSignatures.verifyAt`, `pqcVerify` under the key MemberKeys assigns), then `NettingStarkV7.begin`
   on the header read from the staged data contracts. It stores a session under (uploader, id): the record to write
   (H, C, epoch, count, members, roots, hash of members and nets), z, γ, the ten betas and the 120 indices (18 bits
   each, 14 per word). `VerificationBegun`.
2. `queries(id, from, to)` (or `queriesFrom(uploader, id, from, to)`): `from` must be the session's next query; each
   query's 257 words and the header are copied from the data contracts with `extcodecopy` (never the whole proof, whose
   memory expansion alone would cost about 2M gas), checked against the session's own index; a failed query reverts
   with `InvalidProof`, so the session cannot move past it. `QueriesVerified`.
3. The transaction that passes query 120 writes V6's record, emits `NettingProven` and `ProofArchived`, calls
   `MemberKeys.noteEpoch` and closes the session.

Every view the court reads is V6's (`proven`, `provenDetail`, `cosignMessageOf`, `commitmentOf`, `rootsOf`, `keyOfHash`,
`memberKeys`, `signatures`, `operator`, `imageId`, `court`, `stagedLength`, `stagedProof`), so court v12 is
ClearingCourtV10's bytecode, unchanged.

Integrity of the split:

- **Frozen words.** Once a session is open, `stage` and `unstage` revert for its id (`SessionOpen`): every query is
  checked against the words the transcript drew its indices from. `stage` also requires every call but the last to
  stage a multiple of 767 words, so word w is in data contract w / 767.
- **No skipped query.** Queries run in order from the session's counter, `to ≤ 120`; nothing is recorded before the
  120th passes.
- **Whose session.** As in V6, anyone may drive a verification of the proof an uploader staged (`beginFrom`,
  `queriesFrom`); the record names the uploader. Only the uploader can `abandon` its session (then unstage).
- A second session for an already proven statement is refused at `begin`, and again when it would write the record.

## 3. Measured costs

Foundry (Foundry 1.10.1, `pqcVerify` mocked; 8 members, 64 obligations, `contracts/v7/test/NettingVerifierV7.t.sol`):

| Step | Gas |
|---|---|
| `begin` (9 signature checks, transcript, out-of-domain check, 120 indices, session stored) | 7,100,761 |
| one query | ≈ 158,000 |
| `queries` of 60 / of the last 59 with the record | 9,473,583 / 10,266,111 |
| `queries` of 40 (×3) | 6.39M, 6.40M, 7.34M |
| NettingVerifierV7 runtime | 24,135 bytes (441 under the limit) |

On chain: see §5. The daemon sends `begin` (gas limit 12M), then `queries` in batches of 60 (limit 14M), all under the
16,777,216 cap. Staging is unchanged (21 transactions of 1,534 words, each under the cap).

## 4. Build and bytecode

V7 and its tests live in `contracts/v7/` and build in their own Foundry profiles (`v7`: only `v7/src`, out-v7/; `v7test`:
with the tests). With `via_ir` the output depends on every source of a build, so the default build keeps exactly the
source set every deployed contract was compiled with; `npm run bytecode` (CI job `bytecode`, Foundry 1.10.1, pinned
forge-std) checks V7 against `out-v7`.

## 5. Deployment and the first epochs

Deployed on 9 Dec 21:37 UTC by `ops/src/deploy-court.ts`: DebtorSignatures (court v12) `0xdbd2ce4c…afbee`,
NettingVerifierV7 `0x6a735f78…05e35` (5,338,163 gas), court v12 `0x00fa6075…8e386` (4,048,473 gas); operator bond
300 QOR `0x466fffb8…e62a6`; the six members' margins; the relayer window retires NettingVerifierV5, V6 and court v10's
DebtorSignatures. First epoch 113.

Epoch 113, the first on V7 ([evidence](../evidence/stark/onchain-epoch-113.json); 8 members, 11 obligations, 992,960-byte
proof, 21 staging transactions of at most 10,929,108 gas):

| Transaction | Hash | Gas used |
|---|---|---|
| court v12 `lock` before the proof, via RevertProbe: refused `NettingNotProven` | `0x06caa1f1…72fa` | 1,500,000 |
| tamper drill: `begin` on a copy with word 203 flipped (in query 0) | `0x7028bf94…6f6d` | 6,000,000 |
| tamper drill: `queriesFrom(…, 0, 60)` via RevertProbe: refused `InvalidProof`, session still at query 0 | `0x1517cb63…c83a` | 7,000,000 |
| forged set (roots of slots 0 and 1 swapped, all cosigned) via RevertProbe: refused `InvalidProof` | `0x42805371…c9dc` | 7,000,000 |
| `begin` | `0x6cbf12b2…e076` | 6,000,000 |
| `queries(0, 60)` | `0x2225768a…a5c6` | 9,449,619 |
| `queries(60, 120)`: `NettingProven` | `0xb5a6545f…6c8b` | 10,139,654 |

The chain charges at least half of a transaction's gas limit, so the 6,000,000 and 7,000,000 figures are half the limits
the daemon sets (12M, 14M), not what the code used. Total for the proof: 25,589,273 gas over three transactions, the
largest 10,139,654 (60% of the cap).

Epochs 111 and 112 cannot be re-proven on V7: their proofs' seeds bind V6's address, and their members co-signed for
court v11. They stay verified off chain (TypeScript, `tools/stark_verify.py`, the daemon), and court v11 refuses their
locks; their payments settled on the rollup.

# Netting STARK: anyone checks a confidential epoch's netting

Status: **in progress** (interim note, 28 Nov). Protocol: [`docs/PROTOCOL.md`](../docs/PROTOCOL.md) §3.12. Code:
`prover/` (Rust: relation, RISC Zero guest, CLI, WASM verifier), `core/src/stark.ts`, `ops/src/stark.ts`,
`web/src/pages/Proofs.tsx`.

## What is proved

For one epoch, without revealing any obligation: *there exist n obligations, each signed with ML-DSA-87 by its debtor's
registered key, well formed under the epoch's opening (scope, `0 < amount ≤ 10^15`, `debtor ≠ creditor`, both parties
listed with a settlement account, fresh `(debtor, seq)`, gross cap), whose leaf hashes fold to the statement's
`obligationsHash` with `count = n`, and whose deterministic net plan is exactly the statement's payments.* The public
journal holds `H(opening)`, `H(statement)` and the hash of the parties' keys; a verifier checks those against the
operator-signed posts on chain and the PQC registry.

The proof is a RISC Zero **succinct STARK receipt** (FRI over BabyBear, Poseidon2 Merkle commitments: hash-based,
post-quantum). It is never wrapped in Groth16; both verifiers refuse every receipt kind other than `Succinct`.

## Feasibility spike (decision)

| Route | Result |
|---|---|
| (a) zkVM, raw STARK | **chosen.** RISC Zero 3.1 (`r0vm` installed, crates cached; SP1 not installed and the disk had < 4 GB free, so not tried). Relation in plain Rust, shared by the guest and the CLI. Measured below. |
| (b) on-chain verifier for that STARK | **not realistic here.** No Solidity verifier exists for RISC Zero (or SP1) STARK receipts: both only ship Groth16/PLONK verifiers, which are excluded. Writing one means the recursion circuit's constraint evaluation plus Poseidon2-over-BabyBear Merkle checks in the EVM. Rough estimate: ~40 FRI queries × several trees × (Merkle depth ~20 + leaf hashing of hundreds of field elements) ≈ 10^4 Poseidon2 permutations at ~4·10^4 gas each ≈ 4·10^8 to 8·10^8 gas, at or above the 500,000,000 block gas limit, and weeks of work. Estimate only, not measured. |
| (c) small custom AIR + own FRI verifier in Solidity | feasible for the **netting arithmetic** with an arithmetization-friendly commitment, but the binding to the statement's `obligationsHash` needs SHA-256 of ~4.8 KB obligations and ML-DSA-87 inside the AIR, which a custom AIR cannot do in days. Pursued separately as an on-chain companion; this note covers the zkVM proof. |

### Measured (Apple M4, 24 GB, CPU prover, no GPU)

Epoch 11 (confidential, 5 obligations, 3 parties), ML-DSA-87 signatures checked inside the guest:

| | |
|---|---|
| Guest cycles | 73,773,185 (≈ 14.7 M per ML-DSA-87 verification; SHA-256 uses the zkVM accelerator) |
| Segments | 76 at po2 20; ~290 at po2 18 |
| Prover memory (r0vm RSS) | 6.5 GB at po2 20 (default); **2.8 GB peak at po2 18** (what we use) |
| Native execution | 0.6 s |
| Proving time | pending (running) |
| Receipt size | pending |
| Verify time | pending |

## Commands

```
cd prover && cargo build --release          # guest + CLI (RISC Zero toolchain; image ID in prover/IMAGE_ID)
cd ops
npm run stark -- execute 11                 # operator: run the relation, no proof (cycle count)
npm run stark -- prove 11                   # operator: proof bundle in evidence/stark/epoch-11.json
npm run stark -- verify 11                  # anyone, no key: STARK + journal against the chain
```

## Limits (so far)

- Verified **off chain** (CLI, browser WASM). Neither QoreChain nor the EVM lane verifies these receipts.
- Does not prove that the operator included every obligation it received, nor that the proven obligations are the bytes
  of the inbox's sealed posts (the epoch key is not on chain). Members still check both.
- The guest image ID is pinned from our local build, not from a reproducible Docker build.

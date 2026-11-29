# Netting STARK (zkVM): anyone checks a confidential epoch's netting (the published receipt: epoch 19, without the debtors' signatures)

Protocol: [`docs/PROTOCOL.md`](../docs/PROTOCOL.md) §3.12 (this proof) and §3.13 (the on-chain netting STARK it
composes with, [`stark-onchain.md`](stark-onchain.md)). Code: `prover/` (Rust: relation, RISC Zero guest, CLI, WASM
verifier), `core/src/stark.ts`, `ops/src/stark.ts`, `web/src/stark.ts` and the *Proofs* page.

## What is proved

For one epoch, without revealing any obligation: *there exist n obligations, each signed with ML-DSA-87 by its debtor's
registered key, well formed under the epoch's opening (scope, `0 < amount ≤ 10^15`, `debtor ≠ creditor`, both parties
listed with a settlement account, fresh `(debtor, seq)`, gross cap), whose leaf hashes fold to the statement's
`obligationsHash` with `count = n`, whose deterministic net plan is exactly the statement's payments, and whose salted
Poseidon commitment is `C`.* The public journal holds `H(opening)`, `H(statement)`, the hash of the parties' keys and
`C`; a verifier checks the first three against the operator-signed posts on chain and the PQC registry, and `C` against
the on-chain `NettingVerifier`.

The proof is a RISC Zero **succinct STARK receipt** (FRI over BabyBear with Poseidon2 Merkle commitments: hash-based,
post-quantum). It is never wrapped in Groth16; both verifiers (`setoff-stark verify`, the WASM module) refuse every
receipt kind other than `Succinct`.

## Feasibility spike (decision)

| Route | Result |
|---|---|
| (a) zkVM, raw STARK | **chosen.** RISC Zero 3.1 (`r0vm` installed, crates cached; SP1 not installed and the disk had < 4 GB free during the spike, so not tried). The relation is plain Rust shared by the guest, the CLI and the tests. Numbers below. |
| (b) on-chain verifier for that STARK | **not realistic.** No Solidity verifier exists for RISC Zero (or SP1) STARK receipts; both only ship Groth16/PLONK verifiers, which are excluded. One would need the recursion circuit's constraint evaluation plus Poseidon2-over-BabyBear Merkle checks in the EVM: roughly 40 FRI queries × several trees × (depth ~20 + leaf hashing of hundreds of field elements) ≈ 10^4 Poseidon2 permutations at ~4·10^4 gas ≈ 4·10^8 to 8·10^8 gas, at or above the 500,000,000 block gas limit, and weeks of work (estimate, not measured). |
| (c) small custom AIR + own FRI verifier in Solidity | done for the **netting arithmetic** over a salted Poseidon commitment `C` ([`stark-onchain.md`](stark-onchain.md), `NettingVerifier`). It cannot prove SHA-256 of ~4.8 KB obligations or ML-DSA-87; **this receipt is what binds `C` to the signed obligations behind `obligationsHash`.** |

## Composition checked: epoch 19

Epoch 19 is confidential (no published reader key). Its netting STARK was verified on chain by `NettingVerifier`
(`0x49e3f5bd…`, tx `0x79af99f6…1016`, [`stark/onchain-epoch-19.json`](stark/onchain-epoch-19.json)) with
`C = 0x02bd56da70f6cbafcf83223827d2d0fa08a381c22158cdc92f5ef9d446000cb4`.

A real succinct STARK receipt of the same epoch, [`stark/epoch-19-nosig.json`](stark/epoch-19-nosig.json) (receipt
SHA-256 `6058c5d2ca9c77abe48d242fda0d40fa771cb1854dfbf626b72f62c9c4d2db59`, image
`f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e`), has the journal

```
version 2, flags 2 (commitment bound; debtor signatures not part of this receipt, see below)
H(opening)   0dc3c2178702a53ad525094d372bcaf2ff8e18cd4800c5980ea0e21b0b98276e
H(statement) 055c861dcb8167e0c834f676374f58512972e4d535d1ecb995510c01bec2a8eb
H(keys)      e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855   (H(""): no keys)
C            02bd56da70f6cbafcf83223827d2d0fa08a381c22158cdc92f5ef9d446000cb4   = the C NettingVerifier proved
```

and anyone checks it with no key:

```
$ npm run stark -- verify ../evidence/stark/epoch-19-nosig.json
  ✓ STARK valid (setoff-stark (risc0-zkvm, succinct STARK), 11 ms)
  ✓ statement posted by the operator on chain (ML-DSA-87)
  ✓ journal version 2
  ✓ proof is about this epoch's signed opening
  ✓ proof is about the operator's signed statement
  ✓ no signature claim (keys hash is H(""))
  · no on-chain commitment to this receipt yet (optional)
  ✓ netting STARK verified on chain by NettingVerifier 0x49e3f5bddb228d510a94b7311426dc5302b9d4b1 (§3.13)
  ✓ its commitment is the one this receipt binds to the obligations behind obligationsHash
  epoch 19, statement 055c861dcb8167e0…, co-signed on chain by 3 member(s)
VALID: epoch 19's net plan is the netting of well-formed obligations folding to obligationsHash (debtor signatures not part of this receipt)
$ STARK_VERIFIER=wasm npm run stark -- verify ../evidence/stark/epoch-19-nosig.json
  ✓ STARK valid (setoff-stark-wasm (risc0-zkvm verifier compiled to WebAssembly, succinct STARK), 17 ms)
  … (same checks) VALID
```

So, for epoch 19, the chain checked (NettingVerifier, Keccak FRI) that the operator-signed plan is the netting of the
obligations committed by `C`, and this receipt shows, off chain and without the epoch key, that `C` commits to
well-formed obligations of the epoch's opening whose SHA-256 leaves fold to the statement's `obligationsHash`
(`count = 8`). The two proofs meet at `C`.

**About the signatures.** This receipt was made without the parties' keys (`--no-signatures`): it does not re-check the
debtors' ML-DSA-87 signatures inside the proof, and its journal says so (flag 1 clear, keys hash `H("")`). The same
guest checks them when given the keys (epoch 19: 124,830,323 cycles instead of 6,585,564, of which ≈ 14.7 M per
ML-DSA-87 verification); that proof is ≈ 19× longer on this machine (≈ 4.5 h by the segment rate below) and was
stopped twice by the machine's memory and pause constraints. The executor run with keys passes and gives the same `C`
(`npm run stark -- execute 19`). The signatures themselves are public data checked by every member, the watchtowers
and the second, separate Python checker (same team, no shared code).

## Measured (Apple M4, 24 GB, r0vm CPU prover, segments of 2^18 cycles)

| | epoch 19, no keys (receipt committed) | epoch 19, with keys (executor only) | epoch 11, with keys (executor only) |
|---|---|---|---|
| Obligations | 8 | 8 | 5 |
| Guest cycles (user) | 6,585,564 | 124,830,323 | 80,438,339 |
| Segments (2^18) | 31 | 589 | 380 |
| Proving time, succinct receipt | **892 s** (wall, CPU prover, machine shared) | ≈ 4.5 h extrapolated (not completed) | ≈ 3 h extrapolated (not completed) |
| Prover memory (r0vm peak RSS) | **2.77 GB** | 2.78 GB (measured over 80 min) | 2.8 GB |
| Receipt | **223,516 bytes** (bincode); bundle 298,847 bytes (base64 JSON) | | |
| Verify | **11 ms** (Rust CLI), **17 ms** (WASM in Node) | | |
| Native execution | 0.05 s | 2.7 s | 0.9 s |

At the default segment size (2^20) r0vm used 6.5 GB, so every proof here uses 2^18 (`SETOFF_SEGMENT_PO2`).

## Reproduce

```
cd prover && cargo build --release        # builds the guest and the CLI; prints nothing new if up to date
./target/release/setoff-stark image-id    # the image ID of this build (see below)
cd ../ops
npm run stark -- verify ../evidence/stark/epoch-19-nosig.json      # anyone, no key; STARK_VERIFIER=wasm for the WASM verifier
npm run stark -- execute 19               # the operator (or a member): the relation without proving, cycle count and C
npm run stark -- prove 19 --no-signatures # the operator: a new receipt without keys (15 min here)
npm run stark -- prove 19                 # the operator: with the debtors' signatures checked inside (hours)
```

**Two image IDs, and which one this receipt names.** The image ID depends on the guest's source and lock file
(`prover/methods/guest/Cargo.lock`, committed) and on the toolchain.

- `f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e` (`prover/ONCHAIN_IMAGE_ID`): our first, local
  build (macOS arm64, RISC Zero toolchain `1.97.0` from `rzup`, `risc0-build 3.0.7`, `risc0-zkvm 3.1.0`). It is the
  image this receipt names, the image every deployed NettingVerifier (v1 to V4) pins, and the image the operator's
  `netproof` and the members' cosign2/cosign3 sign. It cannot be rebuilt bit for bit on another machine.
- `prover/IMAGE_ID` (`2c29daa6…`): the same guest built later in RISC Zero's pinned Docker image (`r0.1.97.0`), now the
  default build for new receipts; `prover/reproduce-image-id.sh` rebuilds it from a clean copy and compares. No
  deployed verifier pins it.

So `npm run stark -- verify` (and the WASM verifier) accept this receipt because they accept the current build's ID and
the earlier build `f11b9e32…` (`EARLIER_IMAGE_IDS` in `prover/host`), not because a fresh build reproduces
`f11b9e32…`; a fresh build reproduces `IMAGE_ID`. `prover/host` tests that `ONCHAIN_IMAGE_ID` is accepted and that
this receipt verifies under it.

Tests: `cargo test --release -p setoff-netting --features mldsa` (11 relation tests on the shared vector, including the
Poseidon commitment computed by core), `cargo test --release -p setoff-stark -- --ignored` (proves a small epoch for
real, verifies it, and refuses a forged journal and a wrong image; passed on 29 Nov in 847 s), `core/test/stark.test.ts`,
`web/test/stark.test.ts` (the browser-side journal checks).

## Limits

- This receipt is verified **off chain** (CLI, browser WASM). The chain verifies the companion netting STARK
  (`NettingVerifier`), not this receipt; the operator's ML-DSA-87 `netproof` signature, checked on chain, names this
  guest's image ID.
- It does not prove that the operator included every obligation it received (LIMITS §5), nor that the proven
  obligations are the bytes inside the inbox's sealed posts (the epoch key is not on chain). Members still check both.
- The committed receipt does not include the debtors' signatures (above). With keys the guest proves them too, but
  proving is slow on a laptop CPU (≈ 15 M cycles per ML-DSA-87 verification, no Keccak accelerator for SHAKE), so
  receipts are made after the fact for the epochs listed here, not by the daemon.
- This receipt's image ID (`ONCHAIN_IMAGE_ID`) comes from a local build that cannot be reproduced bit for bit; the
  reproducible Docker build (`IMAGE_ID`) is a different ID that no deployed verifier pins (above).

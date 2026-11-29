# Netting STARK (zkVM): anyone checks a confidential epoch's netting (published receipts: epoch 29 with the debtors' signatures checked inside, epoch 19 without)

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

## Epoch 29: the debtors' signatures checked inside the proof, reproducible image

Epoch 29 is confidential (no published reader key) and is the epoch whose netting STARK `NettingVerifierV2`
(`0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733`, court v7) verified on chain with every member's co-signature: verify tx
`0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146` (block 10,965,259),
[`stark/onchain-epoch-29.json`](stark/onchain-epoch-29.json), with
`C = 0x02dc9920302b8028d2980d67b7ffdd9c166838973b5f082de841ce30d7adcc1d`.

The receipt [`stark/epoch-29.json`](stark/epoch-29.json) is a RISC Zero succinct STARK receipt (no Groth16) of the
netting guest **with the parties' ML-DSA-87 keys as input**, proved by the operator from its replay of the inbox
(`npm run stark -- prove 29`). Receipt SHA-256 `66a2bd688436da666ddb7d93113752261918de561fc2ee7f440393a84276442f`, image `2c29daa6f39c81befbf017f67e13faa4992fa31f01a4894e37bc2ec846a49c70`
(the reproducible Docker build, below). Its journal:

```
version 2, flags 3 (debtor signatures checked inside; commitment bound)
H(opening)   378574cfe0946fd0bb4d5ddc526dfdc4a15e8d2e4e0269995a907aa1a245b5b8
H(statement) 73c2748c003f404dc6bff088b58decef837263554aeb43aa1873e9a623985157
H(keys)      02a8392570d650dc07ce27ed1aff477fdb5168964089a1058a6685235cd8970b   (the 3 parties' registered ML-DSA-87 keys)
C            02dc9920302b8028d2980d67b7ffdd9c166838973b5f082de841ce30d7adcc1d   = the C NettingVerifierV2 proved
```

**What the guest checks** (the relation in `prover/netting`, run inside the zkVM on the private obligations), for
the 6 obligations of the epoch:

1. each obligation's ML-DSA-87 signature verifies under its debtor's key, the key being the one hashed into `H(keys)`
   for that party (the verifier re-hashes the keys of the PQC registry on chain and compares);
2. each is well formed under the epoch's opening (chain, rollup and epoch scope, `0 < amount ≤ 10^15`,
   `debtor ≠ creditor`, both parties listed with a settlement account, fresh `(debtor, seq)`, gross cap);
3. their SHA-256 leaf hashes fold to the statement's `obligationsHash`, with the statement's `count = 6`;
4. their deterministic net plan is byte for byte the statement's payments;
5. their salted Poseidon commitment (the on-chain AIR's leaves, Stark252) is `C`, which the journal commits (flag 2).

The journal reveals only the four hashes above; the obligations never leave the operator's machine (the prover's
input is a 0600 file in a fresh temporary directory, deleted after the run).

**`C` equality.** `NettingVerifierV2.proven(0x73c2748c…5157)` returns `(true, C, epoch 29, count 6, …)` with
`C = 0x02dc9920…cc1d`, the same 32 bytes as the journal's `C`; `npm run stark -- verify` reads it on chain (eth_call,
no key) and prints the check. So the chain verified (Keccak FRI, every member's cosign2) that the operator-signed plan
is the netting of the obligations committed by `C`, and this receipt shows, off chain and without the epoch key, that
`C` commits to obligations each signed by its debtor's registered ML-DSA-87 key, well formed, folding to the statement's
`obligationsHash`. Off-chain verified: the chain does not check this receipt.

```
$ cast call 0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733 "proven(bytes32)(bool,uint256,uint64,uint32,uint64)" \
    0x73c2748c003f404dc6bff088b58decef837263554aeb43aa1873e9a623985157 --rpc-url https://evm-testnet.qore.host
true
1294388886400014752734355950621140191797968582849239746963585427558284250141   # = 0x02dc9920…cc1d, the journal's C
29
6
1795949703
$ npm run stark -- verify ../evidence/stark/epoch-29.json
  ✓ STARK valid (setoff-stark (risc0-zkvm, succinct STARK), 18 ms)
  ✓ statement posted by the operator on chain (ML-DSA-87)
  ✓ journal version 2
  ✓ proof is about this epoch's signed opening
  ✓ proof is about the operator's signed statement
  ✓ debtor signatures checked inside the proof, against the parties' registered keys
  · no on-chain commitment to this receipt yet (optional)
  ✓ netting STARK verified on chain by NettingVerifierV2 0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733 (§3.13)
  ✓ its commitment is the one this receipt binds to the obligations behind obligationsHash
  epoch 29, statement 73c2748c003f404d…, co-signed on chain by 3 member(s)
VALID: epoch 29's net plan is the netting of its sealed obligations, each signed by its debtor
$ STARK_VERIFIER=wasm npm run stark -- verify ../evidence/stark/epoch-29.json
  ✓ STARK valid (setoff-stark-wasm (risc0-zkvm verifier compiled to WebAssembly, succinct STARK), 41 ms)
  … (same checks) VALID
```

| epoch 29, with keys | |
|---|---|
| Obligations / ML-DSA-87 verifications in the guest | 6 / 6 |
| Guest cycles (user / total) | 95,265,481 / 102,760,448 |
| Segments | 98 of 2^20 cycles (`SETOFF_SEGMENT_PO2=20`) |
| Proving time, succinct receipt | **16,913 s (4 h 42 min)** (wall, r0vm CPU prover on an Apple M4 with 24 GB, `nice -n 10`, sharing the CPU with another prover run) |
| Prover memory (r0vm peak RSS, sampled every 2 min) | ≈ 7.0 GB |
| Receipt | **223,516 bytes** (bincode); bundle 298,852 bytes (base64 JSON) |
| Verify | 16–22 ms (Rust CLI), 35–41 ms (WASM in Node) |

### Image ID: reproducible

The guest is built in RISC Zero's Docker image `risczero/risc0-guest-builder:r0.1.97.0`
(`sha256:7ae0a27fa72b10fb5c1066005bd949ae43dc4ead8a284f2d6572b99c82ab4468`, linux/amd64; Rust `1.97.0-dev`, the
`risc0` toolchain) with `cargo build --locked` on the committed lock file and `/src` = `prover/` as the build root, so
no path, user name or local toolchain enters the ELF. `prover/methods/build.rs` does this by default for
`cargo build --release`; `prover/reproduce-image-id.sh` copies the committed `prover/` sources to a fresh temporary
directory, adds a nonce to the Docker context so no cached layer is reused, rebuilds with `cargo risczero build`
(cargo-risczero 3.1.0) and compares:

```
$ prover/reproduce-image-id.sh
builder image risczero/risc0-guest-builder:r0.1.97.0@sha256:7ae0a27fa72b10fb5c1066005bd949ae43dc4ead8a284f2d6572b99c82ab4468
guest ELF sha256 0da3309c314968a30f6e51fe31173f0fba0e8d79dd1e8b4d9e3e41eb96bd53d5
rebuilt  image ID 2c29daa6f39c81befbf017f67e13faa4992fa31f01a4894e37bc2ec846a49c70
pinned   image ID 2c29daa6f39c81befbf017f67e13faa4992fa31f01a4894e37bc2ec846a49c70 (prover/IMAGE_ID)
host CLI image ID 2c29daa6f39c81befbf017f67e13faa4992fa31f01a4894e37bc2ec846a49c70 (prover/target/release/setoff-stark)
REPRODUCED
```

(3 min 16 s on this machine, under amd64 emulation.) The same ID came out of three builds here: `cargo risczero build`
in the worktree, `cargo build --release` through `build.rs` (risc0-build 3.0.7), and the script's clean copy. By
contrast, two local builds of the same sources without Docker gave `f11b9e32…4c6e` (main checkout) and
`f3cfa770…44b6` (another checkout path): the local ELF embeds absolute paths.

**The earlier image.** `f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e` is the local build of the
same guest source (unchanged since commit `8c07021`) used for the epoch 19 receipt below. It is also the `imageId`
fixed in `NettingVerifier` v1–v5 and named in the operator's `netproof` and the members' `cosign2` / `cosign3`
messages (epoch 29's co-signatures included), so those on-chain signatures name the earlier, non-reproducible image,
not `2c29daa6…`; a later verifier deployment would pin the Docker ID. Both verifiers (CLI and WASM) accept exactly these two images, each receipt checked against the image its
bundle names.

## Composition checked: epoch 19 (earlier receipt, without signatures)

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
and the second, separate Python checker (same team, no shared code). The receipt with signatures checked inside is
epoch 29's, above. This receipt's image `f11b9e32…` is the earlier local build (above); both verifiers still accept it.

## Measured: epochs 19 and 11 (Apple M4, 24 GB, r0vm CPU prover, segments of 2^18 cycles)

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

At the default segment size (2^20) r0vm used 6.5 GB, so these proofs use 2^18 (`SETOFF_SEGMENT_PO2`); epoch 29's,
made with more free memory, uses 2^20 (≈ 7.0 GB peak).

## Reproduce

```
prover/reproduce-image-id.sh              # Docker: rebuilds the guest from a clean copy, compares with prover/IMAGE_ID
cd prover && cargo build --release        # the guest (in Docker, pinned image) and the CLI
./target/release/setoff-stark image-id    # 2c29daa6f39c81befbf017f67e13faa4992fa31f01a4894e37bc2ec846a49c70 (prover/IMAGE_ID)
cd ../ops
npm run stark -- verify ../evidence/stark/epoch-29.json            # anyone, no key; STARK_VERIFIER=wasm for the WASM verifier
npm run stark -- verify ../evidence/stark/epoch-19-nosig.json      # the earlier receipt (image f11b9e32…)
npm run stark -- execute 29               # the operator (or a member): the relation without proving, cycle count and C
SETOFF_SEGMENT_PO2=20 npm run stark -- prove 29   # the operator: with the debtors' signatures checked inside (hours)
npm run stark -- prove 19 --no-signatures # the operator: a receipt without keys (15 min here)
```

**Two image IDs, and which receipt names which.** The image ID depends on the guest's source and lock file
(`prover/methods/guest/Cargo.lock`, committed) and on the toolchain.

- `f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e` (`prover/ONCHAIN_IMAGE_ID`): our first, local
  build (macOS arm64, RISC Zero toolchain `1.97.0` from `rzup`, `risc0-build 3.0.7`, `risc0-zkvm 3.1.0`). It is the
  image the epoch 19 receipt names, the image every deployed NettingVerifier (v1 to V5) pins, and the image the
  operator's `netproof` and the members' cosign2/cosign3 sign. It cannot be rebuilt bit for bit on another machine.
- `2c29daa6f39c81befbf017f67e13faa4992fa31f01a4894e37bc2ec846a49c70` (`prover/IMAGE_ID`): the same guest built in RISC
  Zero's pinned Docker image, the default build; the epoch 29 receipt names it and `prover/reproduce-image-id.sh`
  rebuilds it from a clean copy and compares. No deployed verifier pins it.

`npm run stark -- verify` (and the WASM verifier) accept exactly these two (`EARLIER_IMAGE_IDS` in `prover/host` and
`prover/wasm`), each receipt checked against the image its bundle names. `prover/host` tests that `ONCHAIN_IMAGE_ID` is
accepted and that the epoch 19 receipt verifies under it.

The reproducible ID depends only on the guest's source, its lock file and the builder image:
`risczero/risc0-guest-builder:r0.1.97.0` (digest above; `rustc 1.97.0-dev` / `cargo 1.97.0-dev` of the `risc0`
toolchain inside), driven by `risc0-build 3.0.7` (`build.rs`) or `cargo-risczero 3.1.0` (the script); host side
`risc0-zkvm 3.1.0`, `r0vm 3.1.0`. Without Docker, `SETOFF_LOCAL_GUEST=1 cargo build --release` builds with the local
`rzup` toolchain, but that ELF embeds absolute paths, its image ID differs per machine and path, and the host's
`pinned_image_id_is_this_build` test fails on it; no receipt is published from such a build.

Tests: `cargo test --release -p setoff-netting --features mldsa` (11 relation tests on the shared vector, including the
Poseidon commitment computed by core), `cargo test --release -p setoff-stark` (the pinned ID is this build's, and the
epoch 19 receipt still verifies under its earlier image and only under it), `cargo test --release -p setoff-stark --
--ignored` (proves a small epoch for real, verifies it, and refuses a forged journal and a wrong image; passed on 29 Nov
in 847 s), `core/test/stark.test.ts`, `web/test/stark.test.ts` (the browser-side journal checks).

## Limits

- These receipts are off-chain verified (CLI, browser WASM). The chain verifies the companion netting STARK
  (`NettingVerifier` v1–v5), not these receipts; the on-chain `netproof` / `cosign2` / `cosign3` signatures name the
  earlier image `f11b9e32…`, not the reproducible `2c29daa6…` of the epoch 29 receipt (above).
- They do not prove that the operator included every obligation it received (LIMITS §5), nor that the proven
  obligations are the bytes inside the inbox's sealed posts (the epoch key is not on chain). Members still check both.
- Proving with signatures is slow on a laptop CPU (≈ 15 M cycles per ML-DSA-87 verification, no Keccak accelerator for
  SHAKE): 16,913 s (4 h 42 min) for epoch 29's 6 obligations. Receipts are made after the fact for the epochs listed here,
  not by the daemon; epoch 19's receipt does not include the debtors' signatures.

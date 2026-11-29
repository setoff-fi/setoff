# A post-quantum STARK of Setoff's netting, verified on chain

**What happened.** For confidential epoch 19 (8 obligations, 3 trading members, epoch keys sealed in
hybrid ML-KEM-1024 + X25519), the operator generated a zero-knowledge STARK of the netting with the TypeScript prover
(`core/src/stark/`), and `NettingVerifier` on `qorechain-diana` (EVM chain 9800) verified it in Solidity and marked the
statement **netting proven**. The same proof with one word changed was rejected on chain, and `NettingGate` locked a
payment's margin in the court for the proven statement while refusing the previous, unproven one.

No elliptic curve, no pairing, no Groth16/PLONK/KZG, no trusted setup anywhere: the verifier uses Keccak-256 (EVM
opcode), SHA-256 (precompile 0x02, for the statement hash and Poseidon's round constants), modexp (0x05, field
inversions) and `pqcVerify` (0x0a01, ML-DSA-87).

| Contract | Address | Deploy tx |
|---|---|---|
| NettingVerifier (17,052 bytes) | `0x49e3f5bddb228d510a94b7311426dc5302b9d4b1` | `0x0e54a86a4c263f53cc1f11da2a9b6e19387e44113fd84d29858194ac584c814b` |
| NettingGate (in front of court v5 `0x9f4ab698bc49af261aec930a070ab687a6d5d535`) | `0x546c46b64acec2e8f7b3b4f29ed5e4109f8d0a3b` | `0x7caf7e7b834a5692b55467317a8ad28cedd100791c768248ac32c6548ce42604` |

| Step (epoch 19) | Transaction | Gas | Result |
|---|---|---|---|
| stage the proof, chunk 1/5 | `0xa4b4d37632443b70d713e68eb738da5142d1e9e7d4fe366a5e20ba1d89045343` | 27,741,912 | stored |
| stage the proof, chunk 2/5 | `0x236e9a1dd706ef753472ffffd56c92c4766b51b45f0262b414cf7ead00f4449a` | 27,725,112 | stored |
| stage the proof, chunk 3/5 | `0x2f65af5b2a6245ce2a59fd075c63a867c1be548f71d52b95198bda51c359600a` | 27,725,304 | stored |
| stage the proof, chunk 4/5 | `0x8f9130e5c1eeb503676235f2bbc6df330150bdb7fdcbde2679670924180f2992` | 27,725,088 | stored |
| stage the proof, chunk 5/5 | `0x486d2978eab7bc033fb18f074b60268be57746a342002a1fce91cf24f9222033` | 27,517,518 | stored |
| **`proveStaged`: the STARK, the plan, the operator's ML-DSA-87 signature** (block 10937624) | **`0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016`** | **18,011,965** | **statement netting proven** |
| stage the tampered copy (word 135 XOR 1), chunk 1/5 | `0xb32c1c200a3ff949a064f47ea9fa57f9d195c50b2f5007b747739f9e6e0baaf0` | 27,741,912 | stored |
| stage the tampered copy (word 135 XOR 1), chunk 2/5 | `0xf0119019a9c1ec32179c6776318c2abb69973086bad0a58a7279bfe206b04b5e` | 27,725,112 | stored |
| stage the tampered copy (word 135 XOR 1), chunk 3/5 | `0x6b98b7a179296bcce45b9d90eafee8c94ec355f8daa32e77795280393b89f5af` | 27,725,304 | stored |
| stage the tampered copy (word 135 XOR 1), chunk 4/5 | `0xde75cd08c9ba4b740aa634bb881eaa8783b0188576686e82f2bd0feb4204d3e6` | 27,725,088 | stored |
| stage the tampered copy (word 135 XOR 1), chunk 5/5 | `0xeb032f6e79c90322bd938ddb24c453f6dc48e7608e503bd5cd13ca83119cb09c` | 27,517,518 | stored |
| **`proveStaged` on the tampered copy** | **`0x140d30511c7c2c803e356ce4839488488a6f15c0a8c9f6a6076bbada32e73de1`** | 15,000,000 (the chain's minimum charge, half the limit: not out of gas) | **reverted** |
| `NettingGate.lock`, epoch 19 payment 0 (proven) | `0x1275d57fc4632ebe2e4e8f1db8f91633adb32b893f4c8e86392bbf84b1eada2e` | 459,119 | court v5 `lock` ran (`MarginLocked`; idempotent if the lock already existed) |
| `NettingGate.lock`, epoch 18 payment 0 (not proven) | `0x5e049813b2b6cc86266be50e759681f380c10894b4961307c38298928484cac3` | 1,000,000 | **reverted** `NettingNotProven(0xefb70c3ca6d5…)` |

| | |
|---|---|
| Statement | `0x055c861dcb8167e0c834f676374f58512972e4d535d1ecb995510c01bec2a8eb` (epoch 19, confidential, 8 obligations) |
| Commitment `C` | `0x02bd56da70f6cbafcf83223827d2d0fa08a381c22158cdc92f5ef9d446000cb4` |
| Nets (public: they are the plan) | qor1hzlg85c… +2.44 QOR, qor1jud6h28… +1.35 QOR, qor1rega5ke… -3.79 QOR |
| RISC Zero image named by the signature | `0xf11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e` |
| Proof | 191,712 bytes (5,991 words); proved in 72.3 s on a laptop (TypeScript, one thread; about 40 s of it is the 22-bit proof of work) |
| Verification gas | 18,011,965 for `proveStaged`: about 12.6M of it reads the staged proof from storage, the verification itself is about 5M (Foundry, warm storage); staging cost 138,434,934 |
| Why staged | the public RPC refuses requests above about 128 KB (≈ 64 KB of calldata) and a transaction may ask for at most 30M gas, so the proof goes up in 5 chunks of at most 1200 words; it stays readable on chain (`stagedProof(relayer, H(statement))`) |
| Full record | [`evidence/stark/onchain-epoch-19.json`](stark/onchain-epoch-19.json) |

**A second epoch anyone can check.** Demo epoch 20 (8 obligations) was proven the same way:
`proveStaged` **`0x4932e5cafbee1cdb08645a6e24ac4819134c6a51be41229a26fe0178b13e1593`** (block 10937847, 18,004,508 gas), commitment
`0x0798e2981dfd4758d10ea4f2b3b5c81b19cc957a7a8d93d8932c9762985595ac` ([record](stark/onchain-epoch-20.json)). Its observer seal seed is published
(`deployments/qorechain-diana.json`), so an outsider can open its obligations and recompute that commitment:
`npm run stark:check -- observer` prints `✓ epoch 20`. For confidential epoch 19 only members can (`watchtower-3`, own seed: `✓` for both).

Re-run: `cd ops && npm run stark:onchain -- <epoch> --tamper --gate` (operator machine; it holds the epoch keys).
Members check the commitment: `npm run stark:check` (default role `watchtower-3`, which has its own seed).
Anyone checks the bytecode: `(cd contracts && forge build) && npm run bytecode`.

## Court v6 requires the proof, and the daemon proves every epoch

ClearingCourt v6 (`contracts/src/ClearingCourt.sol`) takes `NettingVerifier` as an immutable constructor argument;
`lock` and `claim` revert `NettingNotProven(H(statement))` unless `proven(H(statement))` is true, before any signature
is checked. Everything else of v5 is kept. `NettingGate` is retired (it stays in front of v5 for the epoch-19 record).
Since epoch 25 the operations daemon (`ops/src/daemon.ts`) runs `stark:onchain` after the co-signatures and before the
locks of every epoch; a failed proof is logged, the cycle goes on, and that epoch's locks are refused.

| | |
|---|---|
| Court v6 | `0x0c5cd829c6d65dbcf01bce0a826f085a10928e26`, deploy tx `0x423d4859b2d48a8c53f2a81bb9cb77bcfa5cc295511552a43584627e7a0f4cc7` (block 10959355, 3,769,203 gas); `firstEpoch` 25; `nettingVerifier()` = `0x49e3f5bd…d4b1`; watchtowers `watchtower-3`, `watchtower-4` (own seeds) and `watchtower`, quorum 2 |
| Bond and margins | 300 QOR `0x2fde55106171568606650ea53e14082c057320f69609bb7022a6d58ca7684ae8`; 40 QOR each: member-a `0xda08bc84…cefd`, member-b `0x88aa884f…dd28`, member-c `0x274613d0…9930` |
| Bytecode | `npm run bytecode`: ✓ ClearingCourt (v6) 15,311 bytes, ✓ NettingVerifier 17,052 bytes match the source |

**Epoch 25, the first epoch the daemon proved by itself** (confidential, 7 obligations, cycle started 08:31 UTC):

| Step | Transaction | Gas | Result |
|---|---|---|---|
| stage the proof, 5 chunks | `0xfd4844f5…b371`, `0xb8689633…88f2`, `0x3ddf4be5…7dd3`, `0x85344429…ba30`, `0x2afd08ab…4489` | 138,435,294 | stored |
| **`proveStaged`** (block 10959602) | **`0x8bde4195a3ef3abced0fab02c8850a416633f19e915d1e57db29e33da10da7ae`** | 17,992,638 | **statement `0x35bff24c…473a` netting proven** |
| **court v6 `lock`, payment 0** (proven) | **`0x7720f0abf80cc1dcd031fc6e0e869e70c6bd31bdebda6ec068c6618168cebfa3`** | 558,231 | `MarginLocked` |
| court v6 `lock`, payment 1 (proven) | `0xc6de7a064f428db04d3e957ead1ee6577e81e61cd277d272eeefaf4dc15a5f5f` | 558,447 | `MarginLocked` |

Cost of the proof step in the cycle: 102.1 s (78.5 s of it proving, TypeScript, one thread), 156,427,932 gas, 17.6 QOR
of relayer fees. The whole cycle took 9.1 min (before: about 7). Per-epoch records: `evidence/stark/onchain-epoch-<n>.json`
and the `nettingProof` field of each line of `evidence/operations.jsonl`. The daemon re-opens the relayer's scoped EVM
window (same targets) when fewer than 40 transactions, 3,000 blocks or 300 QOR remain.

## What is proven on chain, exactly

`NettingVerifier.proveStaged` accepted only because all of the following hold:

1. **The STARK** (`NettingStark.verify`): there exist 16 slots, exactly `count` of them active, each active slot an
   obligation (debtor, creditor, amount) with debtor ≠ creditor, both among the listed members, 1 ≤ amount ≤ 10^15 uqor
   (two 50-bit decompositions), inactive slots empty, such that
   - for every member, Σ received − Σ paid equals the public net, and
   - the salted Poseidon sponge (Starknet's Hades permutation over Stark252) of the 16 packed slot values is the
     public commitment `C`.
2. **The statement binding**: the statement's chain and rollup are `qorechain-diana` / `setoff-1`; its `count` is the
   proven count; its payment plan is exactly the deterministic plan (§3.3) of the proven nets for these member
   addresses, recomputed in Solidity; the proof's Fiat–Shamir seed includes `H(statement)`, `C`, `count`, the nets and
   the member addresses, so the proof is for this statement and no other.
3. **The operator's ML-DSA-87 signature** over `"SETOFF/v1/netproof" | H(statement) | C | imageId`, checked with
   `pqcVerify` against the operator key pinned at deployment, `imageId` being the RISC Zero guest (`prover/IMAGE_ID`)
   pinned at deployment too.

## What is not proven on chain

- **That `C` commits to the real, signed obligations.** The AIR does not compute SHA-256 or ML-DSA-87, so it cannot tie
  the slots to the bytes behind `obligationsHash`. Two things cover it, off chain: the RISC Zero receipt of the same
  epoch (§3.12, `evidence/stark-netting.md`), whose journal states that `C` commits to the debtor-signed obligations
  folding to `obligationsHash`; and every member, who holds the epoch key (hence the salt) and recomputes `C` from the
  obligations it opened (`npm run stark:check`). The operator's signature over `C` makes a wrong `C` attributable.
- **Validity rules outside arithmetic**: signatures, `(debtor, seq)` freshness, scope and the epoch's gross cap stay
  checked by members and watchtowers (and by the RISC Zero guest).
- **Inclusion**: the operator could still have left an obligation out (LIMITS §5).
- **Earlier courts**: courts v2–v5 (epochs 1–24) predate the proof and accept `lock`/`claim` without it; court v6
  (from epoch 25) requires it.

## Security

| | |
|---|---|
| Field | Stark252, p = 2^251 + 17·2^192 + 1 (no extension field needed) |
| Hash | Keccak-256 (Merkle trees and Fiat–Shamir) |
| Trace | 2048 rows × 40 columns: 1024 constrained rows interleaved with 1024 random rows |
| Degree bound | 4096 (composition and DEEP polynomials), constraint degree 2 |
| LDE | blowup 8, 32768 points on the coset 3·⟨ω⟩ |
| FRI | 7 layers folding by 2, remainder of degree < 32 sent in clear |
| Queries | 36 |
| Proof of work | 22 bits |
| **Conjectured security** | **36·log2(8) + 22 = 130 bits** (ethSTARK conjecture: each query of a rate-1/8 code costs a cheating prover 3 bits) |
| Proven security | about 36·1.5 + 22 = **76 bits** (Johnson-bound list decoding, ≈ log2(1/√ρ) = 1.5 bits per query) |
| Field-side errors | out-of-domain sampling and random-linear-combination batching: below 2^−200 |
| Quantum (QROM) | the only assumption is Keccak-256 as a random oracle; in the quantum random-oracle model Grover gives a square-root speed-up on Fiat–Shamir, including the query soundness and the grinding, so the bounds roughly halve: **≈ 65 bits conjectured, ≈ 38 bits proven** (against 130 / 76 classically) |

The bounds are for the protocol as specified; the code is ours, tested (below) but not audited.

## Zero knowledge (the masking argument)

What the verifier sees: the Merkle roots, the out-of-domain values T_k(z), T_k(ω·z) and H(z), the FRI layers'
openings and remainder, and at each of the 36 query points x the trace row T(x), H(x) and R(x).

1. **Trace values are uniform.** Each column is the degree < 2048 interpolant of 2048 values, 1024 of them (the odd
   rows) uniformly random field elements drawn by the prover. For any set S of at most 1024 points outside the trace
   domain, the map from the random rows to (T_k(s))_{s∈S} is onto (a polynomial vanishing on the 1024 real rows times
   any polynomial of degree < 1024 can be added), so those evaluations are uniform and independent of the real rows.
   The trace values the verifier learns, directly or through H, are at x, ω·x for the 36 queries and at z, ω·z:
   at most 74 points ≤ 1024.
2. **H reveals nothing more.** H(x) = Σ α^k C_k(T(x), T(ω·x)) / Z_k(x) is a function of public data and of the trace
   at x and ω·x, so it adds nothing to point 1; likewise H(z).
3. **FRI reveals nothing.** FRI runs on f + R, where R is a uniformly random polynomial of degree < 4096 committed
   with H before z is drawn. f + R is then a uniform polynomial of degree < 4096, independent of the witness; every
   FRI layer, the remainder and R(x) = (f + R)(x) − f(x) are functions of it and of the values in point 1.
4. **Commitments.** The Merkle roots hash full LDE rows, which include the random rows; in the random-oracle model
   they reveal nothing.

So the proof is honest-verifier zero knowledge, statistically up to the hash: a simulator given the public inputs can
produce the same distribution (sample the 74 trace evaluations and f + R uniformly, solve the out-of-domain check for
H(z), program the oracle). The commitment `C` is a keyed Poseidon sponge whose key (the salt) only epoch members
know, so `C` itself hides the obligations from everyone else. On chain, therefore, nothing about a confidential
epoch's obligations is learnt beyond the public nets (already public as the payment plan) and the count (already in
the statement). This argument is ours and not machine-checked.

## Tests

- `core/test/stark-air.test.ts`: the honest trace satisfies every constraint; a changed amount, a wrong net, a wrong
  count, a non-member party and a "negative" amount each break it; the prover refuses out-of-range amounts and self
  obligations; a proof verifies, survives the word encoding, and fails with any tampered word or public input.
- `core/test/stark-poseidon.test.ts`: the permutation matches `@scure/starknet`'s Poseidon on fixed vectors.
- `contracts/test/NettingVerifier.t.sol` (vector `contracts/test/vectors/stark.json`, from the TypeScript prover):
  the Solidity verifier accepts the TypeScript proof; 14 tampered regions (roots, out-of-domain values, remainder,
  nonce, trace value, Merkle path, FRI value) fail; wrong nets, commitment, count, statement and members fail;
  truncated and non-canonical proofs fail; a fuzz test changes one random word by a random XOR (256 runs, all
  rejected); `prove` checks scope, the deterministic plan, the operator's signature (forged, wrong message, rotated
  key) and records once; staged upload; the netproof bytes equal the TypeScript ones; `NettingGate` refuses an
  unproven statement and then locks and claims through the court once it is proven; court v6 itself refuses `lock`
  before the TypeScript proof is verified and accepts `lock` and `claim` after (`test_courtV6RequiresTheVerifiedProof`).
- `contracts/test/V6.t.sol`: court v6 refuses `lock` and `claim` on an unproven statement, accepts a proven one, a
  proof opens only its own statement bytes, a proven statement still needs both signatures, and v5's rules hold
  (firstEpoch, one slash per epoch, unproven equivocations still slash, per-payment locks, quorum disproof, pinned keys).

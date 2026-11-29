# A post-quantum STARK of Setoff's netting, verified on chain

## Since epoch 29: every member attests C (NettingVerifierV2, court v7)

**What the chain proves now.** For court v7's epochs, `NettingVerifierV2` marks a statement netting proven only if
every member listed in the proof signed with its ML-DSA-87 key (checked with `pqcVerify` against the key pinned in the
verifier) `"SETOFF/v1/cosign2" | court v7 | H(statement) | C | members[4] | imageId`, where `C` is the commitment the
member recomputed itself from the obligations it opened and `members` the opening's trading members in order, the
operator signed the statement, the plan is the deterministic netting of the proven nets, and the STARK verifies with
the new parameters (80 queries, 26 bits). So the on-chain statement is: **the netting of the obligations that every
member attested to with ML-DSA-87 is correct**. That is what "anyone can verify the netting" means, and nothing more:
it does not show that the operator relayed every obligation or listed every trading member (inclusion, LIMITS §5),
nor each obligation's debtor signature (members check those; the RISC Zero receipt of §3.12 binds C to
`obligationsHash` and the plan off chain, for epoch 19).

| Contract | Address | Deploy tx | Gas |
|---|---|---|---|
| NettingVerifierV2 (20,958 bytes; names court v7) | `0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733` | `0x2a36bd10afdaeb3927931ba8811c75b2f012ebbeca63b24a9c86f2cefa94dc31` | 4,690,406 |
| ClearingCourt v7 (15,373 bytes; `firstEpoch` 29; watchtowers `watchtower-3`, `watchtower-4`, `watchtower`, quorum 2) | `0x815ccb6498c58b9ef67ea8bec1a542cd9ded1a37` | `0x982a6d0e9957eb397b3ea6cfa68bab12ae69f5efe3060f3a502dc0237fce8026` | 3,806,951 |
| ProofProbeV2 (1,996 bytes) | `0x7ebb1a18c9af5a2b34c7a21a55d75041ce8089f6` | `0xf8eef9d2d9210a0af8b33420f4c5eb26027d5a0f83647bd01b5e77c8ce05506b` | 1,000,000 (minimum charge) |
| Bond 300 QOR; margins 40 QOR each | court v7 | `0x2b991744…86ea`; member-a `0x58f7ae3d…fbe3`, member-b `0xc6ae0494…246c`, member-c `0x4754b805…df20` | |

The verifier's constructor takes the court's address (predicted from the relayer's nonce, the court being created in
the next transaction); the court's constructor checks that the verifier names it and has its operator, chain and
rollup (it would revert `VerifierNamesAnotherCourt` / `VerifierConfigMismatch`). Both are immutable. `npm run
bytecode`: ✓ ClearingCourt (v7), ✓ NettingVerifierV2, ✓ ProofProbeV2 match the source (and v1's NettingVerifier and
ProofProbe still match theirs). The relayer's EVM window was re-scoped to 16 targets, the maximum the chain allows:
every contract in `deployments/` except the retired court v1, which the relayer never calls.

**Confidential epoch 29, end to end through the new path** (6 obligations; opened 10:50 UTC, run between two daemon
cycles with the same tools the daemon calls):

| Step | Transaction | Gas / size | Result |
|---|---|---|---|
| statement | `47D86C5E56C5DC1FF7BABED38455CD17792FDCF1A5B1EF4E7E2EEB89D776CCE9` | 4,820 B post | operator-signed |
| the operator announces C (kind 11) | `9C57E43ECB44F618679949BD3501B4374B718DBBC5F8136FC293C3AF854ABFF0` | 4,746 B | `C = 0x02dc9920…cc1d` |
| member-a cosign2 (kind 10), C recomputed by member-a, equal to the operator's | `E760E207F9B62B2FE5FD836502C73AC869C8D1B622FD5FD3C8482CC88527CA17` | 4,828 B | |
| member-b cosign2 | `8B5B7F3F150CF1CA07E3331DF05C72AF8ACFF45097F22DC8F1A017A3F486BB3A` | 4,828 B | |
| member-c cosign2 | `1B3A408D46812E0E846F6BA876979FB157033CFBC3902FC00379E4DB5E325BFB` | 4,828 B | |
| court v7 `lock`, payment 0, before the proof (an `eth_call` returned `NettingNotProven` first) | `0x7938816dc2ddfd3bc024515b1c9304d869925aad963d726f9e89361b84dbc6d5` | 300,000 (minimum charge) | **reverted** |
| stage the proof: 9 transactions of two data contracts (767 words each) | `0xdf420209…7147` … `0x46257f46…39b0` | 93,559,802 | 18 data contracts, 13,163 words |
| **`proveStaged`: STARK v2 + the operator's statement signature + 3 members' cosign2** (block 10965259) | **`0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146`** | 13,000,000 charged (the minimum, half the 26M limit; ≈ 11.7M executed, below) | **statement `0x73c2748c…5157` netting proven** |
| **court v7 `lock`, payment 0** (debtor's cosign2 from the verifier's record) | **`0x64b30aafd4701221e2e891f38d7d2752488ff1dfc23b29c128124d62c3d62ead`** | 572,122 | `MarginLocked` |
| court v7 `lock`, payment 1 | `0xdb98d3ae5c77f7a3dd622d7720578cb23027afc751ff5c747b67103b8a71cb76` | 534,710 | `MarginLocked` |

Timings: proving 22.4 s (TypeScript; 7 s of it the 26-bit proof of work on worker threads), the whole proof step
(prove, refusal, 9 staging transactions, `proveStaged`) 60 s, the epoch from opening to batch 6.5 min. Record:
[`evidence/stark/onchain-epoch-29.json`](stark/onchain-epoch-29.json). The Python verifier
(`python3 tools/stark_verify.py 29`) rebuilds the proof from the staging calldata, re-verifies the STARK and checks the
operator's and all three members' ML-DSA-87 signatures against the keys the verifier pinned: ✓.

**Gas.** In Foundry (`NettingVerifierV2.t.sol`, the precompile mocked): STARK verification ≈ 10M, `proveStaged`
11,079,648 with three members, staging 121M (the chain charged 93.6M). One ML-DSA-87 `pqcVerify` with its `keyOf`
costs about 150k more on chain than the mock (court v7's `lock`, which does two, is 572,122 on chain against 275,097
in Foundry), so `proveStaged` executes ≈ 11.1M + 4 × 0.15M ≈ 11.7M, well under the 30M per-transaction cap: the
signatures (4 × 4,627 bytes of calldata) do not need staging. Per epoch: 106.6M gas charged (v1: 156.4M), because the
proof now goes up as code (≈ 7k gas per word) instead of storage (≈ 23k).

**Soundness on chain: a malicious prover's proof, refused with `InvalidProof`.** `npm run stark:malicious` builds
`core/scripts/stark-malicious-vector.ts`'s proof on the v2 parameters for the real members: the nets move 1 uqor from
member-a to member-b, the trace violates exactly one rule (the final per-member sums), and the prover commits to the
low-degree part of the composition, so every root, opening, FRI layer and the proof of work are consistent. The
statement (drill epoch 1,000,000, never posted to the inbox) has the forged plan, the operator signs it and **all three
members sign cosign2**, the worst case. Every check before the STARK passes; the STARK refuses it.

| Step | Transaction | Gas | Result |
|---|---|---|---|
| stage the malicious proof through the probe, 9 transactions | `0xadccd54c…9da7` … `0x13dab0f7…c584` | 93,709,699 | stored |
| **`ProofProbeV2.probe` → `proveStaged`** (block 10965408) | **`0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332`** | 14,500,000 (minimum charge; 28,675,425 passed to the verifier) | **`ProveRefused(selector 0x09bde339 = InvalidProof)`** |

`npm run proof:check` asserts the selector (claim C76), and `tools/stark_verify.py --all` re-checks the same calldata
and rejects it too (out-of-domain check). Record: [`evidence/stark/onchain-malicious-v2.json`](stark/onchain-malicious-v2.json).

**Security of the v2 parameters** (`securityOf` in `core/src/stark/stark.ts`, tested):

| | Classical | Quantum (QROM) |
|---|---|---|
| Field, AIR, FRI shape | as v1: Stark252, 2048 × 40 trace, blowup 8, LDE 32768, 7 layers, remainder < 32 | |
| Queries / proof of work | 80 / 26 bits | |
| Conjectured (ethSTARK): 80·3 + 26 | **266 bits** | **133 bits** (Fiat–Shamir in the QROM loses a square: Chiesa–Manohar–Spooner) |
| Proven (BCIKS20 to the Johnson radius, m = 100: 1.4928 bits per query): 80·1.4928 + 26 | **≈ 145 bits** | **≈ 72.7 bits** |
| Keccak-256 collision resistance (Merkle trees, transcript) | 128 bits | ≈ 85 bits (BHT, needs 2^85 quantum memory) |
| **Overall, capped by the hash** | **128 conjectured / 128 proven** | **85 conjectured / 72.7 proven** |
| v1 for comparison (36 queries, 22 bits) | 128 (130 uncapped) / ≈ 75.7 | 65 / ≈ 37.8 |
| Commit-phase list-decoding error | < 2^−170 | |
| Zero knowledge | 2·80 + 2 = 162 evaluations per column ≤ 1024 random rows | |
| Transcript | seed tag `SETOFF/v2/stark-netting` and a keccak digest of every fixed parameter: no v1 transcript is a v2 one | |

The bounds are for the protocol as specified; the code is ours, tested, and reviewed internally
([`evidence/stark-audit.md`](stark-audit.md): findings and what each fix is), not externally audited.

**Tests.** `contracts/test/NettingVerifierV2.t.sol` (25 tests, on `test/vectors/stark-v2.json` from the TypeScript
prover): accepts the proof with every member's cosign2; refuses a missing member signature
(`MissingMemberSignature`), a forged one, one over another C, another image, another court, the v4 co-signature form,
and a signature in an unused slot; a rotated member key (`KeyChanged`); a netproof signature in place of the
statement signature; the H-1 relabelling (`stark-relabel-v2.json`: same C, a valid STARK, refused because the members
signed the real order); the malicious prover with everyone signing (`InvalidProof`, also through ProofProbeV2, which
refuses to run under 20M gas); 14 tampered regions and a fuzzed word; out-of-range public inputs; staging into data
contracts, per uploader, `unstage`; court v7 refusing `lock` before the proof, refusing the v4 form and a relabelled
cosign2 after it, then locking and claiming; court v7's constructor refusing a verifier that names another court or
has another operator or rollup. `core/test/cosign2.test.ts`: exact cosign2 bytes, the post round trip, replay reading
cosign2 with its C and members and refusing a wrong key, an unknown court, a changed C or relabelled slots.
`core/test/stark-air.test.ts`: v1 and v2 vectors verify under their own parameters only, both malicious vectors fail,
the v2 figures, seed tag, parameter digest and every constant of `NettingStarkV2.sol` recomputed.

## Court v6 and NettingVerifier v1 (epochs 19–28)

**What happened.** For confidential epoch 19 (8 obligations, 3 trading members, epoch keys sealed in
hybrid ML-KEM-1024 + X25519), the operator generated an honest-verifier zero-knowledge STARK of the netting with the TypeScript prover
(`core/src/stark/`), and `NettingVerifier` on `qorechain-diana` (EVM chain 9800) verified it in Solidity and marked the
statement **netting proven**: some at most 16 well-formed obligations, committed to by `C`, net to the public plan.
`NettingGate` locked a payment's margin in court v5 for the proven statement while refusing the previous, unproven one.
A tampered copy was refused on chain **by the STARK itself** (`InvalidProof`) on epoch 24, before that statement's honest
proof (below); the epoch-19 tamper run of 28 Nov does not show that, see the note under the table.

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
| `proveStaged` on the tampered copy | `0x140d30511c7c2c803e356ce4839488488a6f15c0a8c9f6a6076bbada32e73de1` | 15,000,000 | reverted, **but not evidence of the STARK refusing it**: sent after the honest proof, it stopped at `AlreadyProven` |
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

**Note on the epoch-19 tamper row.** That `proveStaged` was sent after the same statement was proven, so
`NettingVerifier` reverted with `AlreadyProven` before running the STARK; it shows nothing about the STARK. The tamper
evidence is epoch 24's, below, made in the right order and with the revert name recorded.

**The tampered proof, refused by the STARK (epoch 24).** `stark:onchain --tamper` now runs the tampered copy FIRST,
while the statement is not proven, through `ProofProbe` (`0x3582b8de9ce389acc473266abbe631aba590f99f`, 1,731 bytes,
bytecode checked), which calls `proveStaged` in try/catch and emits the revert selector in a successful transaction (a
reverted transaction keeps no revert data, and the public RPC's 5M-gas `eth_call` cap is below what `proveStaged`
needs, so the reason could not be read back otherwise). The script fails unless the selector is `InvalidProof()`
(`0x09bde339`); `npm run proof:check` re-checks it (claim C65).

| Step (demo epoch 24, 6 obligations) | Transaction | Gas | Result |
|---|---|---|---|
| stage the tampered copy (word 135 XOR 1) through the probe, 6 chunks | `0xd713260f…88d2` … `0x2004437c…6994` | 138,534,756 | stored |
| **`ProofProbe.probe` → `proveStaged` on the tampered copy, statement not yet proven** (block 10961474) | **`0x66e9ddf6670280266b9e9f499c20e769943e7ad6b47cf8fe51faa83861881b4a`** | 15,000,000 (minimum charge) | **`ProveRefused(selector 0x09bde339 = InvalidProof)`** |
| then the honest proof, 5 chunks + `proveStaged` (block 10961480) | `0xf10328fb0ee48eb86d371e007278da926c7233d41d06b88d7a0333346993181b` | 18,005,876 | netting proven |

Record: [`evidence/stark/onchain-epoch-24.json`](stark/onchain-epoch-24.json).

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

**Epoch 26, the same statement refused before its proof and accepted after** (demo epoch, 8 obligations, daemon cycle):

| Step | Transaction | Gas | Result |
|---|---|---|---|
| court v6 `lock`, payment 0, before the proof (an `eth_call` returned `NettingNotProven` just before) | `0xf9b764c131f3158594b2a6df51764306c7cdd0bb593a938fb90277378fe8a954` | 300,000 (minimum charge) | **reverted** |
| `proveStaged` (statement `0x2fd1a30d…fe6f`) | `0xccdd73032291f1561c058985b0d20f65fd13a187e3e5a63023a07e52155c1251` | 17,995,684 (156,430,642 with staging) | netting proven |
| court v6 `lock`, payment 0, after the proof | `0x87a7a58c62f9790c01e99e1ad4abe5f290de841a3fec9c12c06f6a253549bf63` | — | `MarginLocked` |

Cost of the proof step in the cycle: 102.1 s for epoch 25, 124.3 s for epoch 26 (78.5 s and 98.7 s of it proving, TypeScript, one thread), about 156.4M gas and 17.6 QOR
of relayer fees. The whole cycle took 9.1 min (before: about 7). Per-epoch records: `evidence/stark/onchain-epoch-<n>.json`
and the `nettingProof` field of each line of `evidence/operations.jsonl`. The daemon re-opens the relayer's scoped EVM
window (same targets) when fewer than 40 transactions, 3,000 blocks or 300 QOR remain.

## What v1 proves on chain, exactly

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

## What v1 does not prove on chain

- **That `C` commits to the real, signed obligations.** The chain proves that *some* at most 16 well-formed
  obligations committed to by `C` net to the public plan. The AIR does not compute SHA-256 or ML-DSA-87, so it cannot tie
  the slots to the bytes behind `obligationsHash`. That link rests on the operator's ML-DSA-87 signature over `C` (a
  wrong `C` is a signed, attributable lie), on every member, who holds the epoch key (hence the salt) and recomputes `C`
  from the obligations it opened (`npm run stark:check`), and, **for epoch 19, on a RISC Zero receipt** (off chain, see
  below).
- **Validity rules outside arithmetic**: signatures, `(debtor, seq)` freshness, scope and the epoch's gross cap stay
  checked by members and watchtowers; for epoch 19 the receipt also proves freshness, scope and the caps (not the
  signatures, see below).

## Composition checked: epoch 19 (RISC Zero receipt, off chain)

[`stark/epoch-19-nosig.json`](stark/epoch-19-nosig.json) is a succinct STARK receipt of the guest named by the
operator's `netproof` signature (image `0xf11b9e32…4c6e`, [`stark-netting.md`](stark-netting.md)). Its journal's `C`
is `0x02bd56da70f6cbafcf83223827d2d0fa08a381c22158cdc92f5ef9d446000cb4`, the commitment `NettingVerifier` proved for
epoch 19's statement `0x055c861d…a8eb`. The receipt proves that `C` commits to well-formed obligations of the epoch's
opening whose SHA-256 leaves fold to the statement's `obligationsHash` (`count = 8`). `npm run stark -- verify
../evidence/stark/epoch-19-nosig.json` checks the receipt (11 ms; WASM 17 ms), the operator-signed opening and
statement on the inbox, and reads `proven(H(statement))` from `NettingVerifier` to compare `C`; all hold. This receipt
was made without the parties' keys, so it does not re-check the debtors' ML-DSA-87 signatures (its journal says so);
the guest does when given the keys, at ≈ 19× the proving time.
- **Inclusion**: the operator could still have left an obligation out (LIMITS §5).
- **Earlier courts**: courts v2–v5 (epochs 1–24) predate the proof and accept `lock`/`claim` without it; court v6
  (from epoch 25) requires it.

## Security of v1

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

## Zero knowledge, honest-verifier (the masking argument)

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
- `contracts/test/OnchainVectors.t.sol`: the proofs NettingVerifier accepted for epochs 19, 20 and 25, rebuilt from the
  chain's `stage`/`proveStaged` calldata alone (`ops/src/stark-onchain-vectors.ts`), each verify in Foundry and fail
  with one word changed.
- A **malicious prover** (`core/scripts/stark-malicious-vector.ts`, vector `contracts/test/vectors/stark-malicious.json`):
  the public nets are moved by 1 uqor, so the trace built from the real obligations violates exactly one rule (the
  final per-member sums); instead of refusing, the prover commits to the low-degree part of the composition, so every
  root, opening, FRI layer and the proof of work are consistent. TypeScript rejects it (out-of-domain check) and
  `NettingVerifier.prove` reverts `InvalidProof` even though the plan matches and the operator signed.
- `ProofProbe`: a tampered proof on an unproven statement is recorded as `InvalidProof`, the same proof after the honest
  one as `AlreadyProven`; staging is per caller.

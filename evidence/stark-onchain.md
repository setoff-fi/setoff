# A post-quantum STARK of Setoff's netting, verified on chain

## Since epoch 55: no debtor in the proof, one signature per member over its debt set (NettingVerifierV6, court v11)

`NettingVerifierV6` ([design, soundness, limits](../docs/V6-DESIGN.md)) keeps V5's checks on `NettingStarkV6`, whose
AIR (`core/src/stark/air-v6.ts`: one obligation slot per 128-row block, 8,192 rows, 72 columns, 108 transition and 49
boundary constraints) proves that the plan is the netting of the 64 slots committed by `C` (now **two** field elements,
a rate-1, capacity-2 salted Poseidon sponge) and that each member slot's obligations as debtor are exactly those
absorbed into its public **debt-set root** `R_m` (the same sponge over that member's debts only, salted from the epoch
key). There is no per-slot public input: no slot's debtor, no leaf, no `attestLeaves`, no `LeafAttested`. Every listed
member signs one **cosign6** (836 bytes: court, H(statement), C0, C1, the eight members, the sixteen root elements,
the image ID; posted as kind 14), having computed its own root from **its own outbox** (the obligations it signed as
debtor) and checked that the inbox charges it exactly those, byte for byte; `proveStaged` checks every cosign6 with
`pqcVerify` through `DebtorSignatures.verifyAt` (MemberKeys). Court v11 is ClearingCourtV10's bytecode deployed against
this verifier: its `lock` and `claim` check the debtor's cosign6 (read back with `cosignMessageOf`).

**Size and gas, measured on chain.** Proof 31,030 words (992,960 bytes) in 41 data contracts (21 staging transactions,
220.4M gas for epoch 55). `proveStaged` of epoch 55 (6 members, 16 obligations, 7 ML-DSA-87 verifications with the
real `pqcVerify`): **25,331,531 gas**, under the 30M per-transaction cap (Foundry, with `pqcVerify` mocked: 27.24M for 8
members and 64 obligations). One cosign6-sized `verifyAt` with the real precompile, enrolment included: 287,604 gas for
the whole transaction ([`v6-gas-probe.json`](stark/v6-gas-probe.json), `0x1eb26e1a…4342`). Proving: 153 s for epoch
55 on the team machine (V5: 70–100 s), ≈ 4.5 GB peak. The contract is 20,873 bytes. Security, derived for V6
([SECURITY.md](../docs/SECURITY.md#nettingverifierv6-the-live-verifier-term-by-term)): 128 bits classically, 85 as
a quantum heuristic.

| Contract | Address | Deploy tx |
|---|---|---|
| DebtorSignatures (court v11) | `0x9c4b103acfc8754ff5d0eb4b18d8e085b26bf8c3` | `0x8d97182160ad20c7fe0fb4cfe5c6f85121bf4a9e71f28f44e1e9f007c6eea1ba` |
| NettingVerifierV6 (20,873 bytes) | `0x1b0d35e50d12f5df8412f0e1c44562fea349e560` | `0x02c85cb5b7e8cb0388d8960dd37aa683437b77595bb024e1633cf81f5031812e` |
| Court v11 (ClearingCourtV10's bytecode; `firstEpoch` 55; watchtowers `watchtower-3`, `watchtower-4`, `watchtower`, `watchtower-ci`; quorum 2) | `0x75d920f0e3acf2b4984adef2995dbb0a215e4c3d` | `0x8ad488de353be978cdd2e852d7dda17d0b64e0f4750cf87bb74893dc501ec86e` |
| Bond 300 QOR; margins | court v11 | `0x64abc8349a643e730d586fe226a9a0438d3ede44332ec402085129e6dccdb9a2`; member-a/b/c 40 QOR, member-d/e/f 20 QOR (`0xc914d00f…7ed1`, `0xc0ff60c2…cfb4`, `0xb0fa7bbe…d9c2`, `0x4b4caae7…19e7`, `0x38dd0fdd…82fe`, `0x34595d06…7c27`) |

`npm run bytecode` ties all three to `contracts/src` (court v11 to `ClearingCourtV10.sol`). RevertProbe is court
v10's. The relayer's EVM window stays at 16 targets: the three new contracts replace NettingVerifierV2,
NettingVerifierV3 and ProofProbeV4 (`relayerWindowRetired`).

| Step (court v11 `0x75d920f0…4c3d`) | Transaction | Result |
|---|---|---|
| Court v11 `lock`, epoch 55, **before** the proof, through RevertProbe | `0x269e83d41390d75c4e8950dd51afbdf260701bf9b608a89e5ccce356514b02d5` | refused; the event carries `NettingNotProven` |
| Epoch 55's staged proof with the debt-set roots of member slots 0 and 1 swapped, every member's cosign6 over the swapped set, through RevertProbe (`proveStagedFrom`) | `0x0f8bdf721aeadcaded56a31bec6f8366d3d6437c2037925d5112e97ffaf0ba9c` | refused, `InvalidProof` (the signatures pass; the STARK refuses a slot charged to another member's set) |
| **Confidential epoch 55, 6 trading members, 16 obligations**: `proveStaged` (STARK v6 + operator + six cosign6) | `0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836` | netting proven, 25,331,531 gas ([record](stark/onchain-epoch-55.json)) |
| **Demo epoch 56, 6 trading members, 27 obligations**: `proveStaged` | `0x0b20aacc92b89983d0fad13b598334d9f437996f27fb024065549b0306710040` | netting proven, 25,303,810 gas, 220.4M staging, proving 231 s ([record](stark/onchain-epoch-56.json)) |

**Tests.** `contracts/test/NettingVerifierV6.t.sol` (12 tests on `stark-v6.json`, `stark-v6-small.json` and the forged
`stark-v6-wrong-member.json`), `core/test/stark-v6.test.ts`, `core/test/cosign6.test.ts`, `tools/test_stark_verify.py`
(V6) and `web/test/starkV6.test.ts`: honest epochs; tampered words, C0, C1, roots, nets, count; swapped roots and a
malicious prover's slot moved to another member's set, refused even when every member co-signs; a root changed after
co-signing refused at the signatures; no per-slot data in calldata or events; court v11 locking after the V6 proof.

### Zero knowledge for V6: what changes from V5's argument

The formal argument below (for NettingStarkV4) carries over with these changes. Claim: NettingStarkV6 is
statistically honest-verifier zero knowledge in the random-oracle model **relative to its public inputs**: H(statement),
C0, C1, count, members, nets, the deployment and the 16 root elements; **no per-slot input** (V5 also gave the simulator
each slot's leaf and debtor). ε as V4's, with L = 2 · 2^18 salted Merkle leaves.

- *Trace (Lemma 1).* 72 columns on 8,192 real rows and 8,192 uniformly random rows per column (2^14). The verifier
  learns each column at 120 query points, their ω-successors, z and ω·z: 242 ≤ 8,192, all off the trace domain. The
  per-slot debtor one-hots, the debt-set states and the selected-member permutation live only in real rows and are
  covered like any other witness value.
- *Composition, FRI, Merkle, challenges.* Unchanged in form: every constraint reads the current and next rows,
  periodic columns and public data; the seed absorbs C0, C1 and the roots (tag `SETOFF/v6/stark-netting`), which S has.

So a V6 proof reveals what its public inputs reveal, and those name no debtor and no per-member count. What `C` and the
roots hide is computational, as for V5's `C`: each is salted from the epoch key (the roots by σ_mj = SHA-256 of the
epoch key, the member slot and j), so without the key they are pseudorandom; an empty set's root is its two salts. The
sealed posts' posters are outside the proof and still show who posted how many obligations (LIMITS §3).

## Court v10 (epochs 43–54): every obligation's debtor signature checked on chain (NettingVerifierV5)

`NettingVerifierV5` is NettingVerifierV4 (8 members, 64 obligations, 120 distinct queries, 26 bits, salted leaves, the
deployment in the seed, every member's cosign3, the operator's statement signature) on `NettingStarkV5`, whose AIR also
proves, for each obligation slot, its **leaf** `L = hades(v, x, 0)[0]` and its **debtor**, both public inputs
(docs/PROTOCOL.md §3.2, §3.13). From court v10's first epoch obligations are v2: the debtor's ML-DSA-87 signature is
over `"SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch | L`, so the chain checks it without seeing the
obligation. `DebtorSignatures.attestLeaves` checks those signatures with `pqcVerify` (through `MemberKeys.verifyAt`,
under the key MemberKeys assigns for the epoch) before the proof; `proveStaged` refuses a slot whose proven debtor and
leaf were not attested (`MissingDebtorSignature`), attested under a rotated-out key (`DebtorKeyRotated`) or repeated
(`DuplicateLeaf`). Court v10 (`ClearingCourtV10.sol`) judges every signature by `MemberKeys.keyHashFor`. Refusals go
through `RevertProbe`, whose `CallRefused` event keeps the revert data that a reverted transaction loses.

**Why the leaves are signatures of the obligations themselves.** `x = SHA-256("SETOFF/v2/leaf-x" | blind | body) mod
p` with `blind = SHA-256("SETOFF/v2/leaf-blind" | epochKey | body)`, `body` the whole obligation without its signature,
so `L` binds amount, parties, sequence, scope and memo; without the epoch key `L` reveals nothing. What V5 makes public
beyond V4: each slot's debtor (how many obligations each member owes in the epoch). The debtor's signature is the
obligation's only signature, made when it is created; the RISC Zero guest of §3.12 reads v1 signatures and covers no
V5 epoch.

**Size and gas.** 18 more trace columns (78), 28 transition, 4 boundary and 4 leaf constraints; proof 29,241 words in
39 data contracts (20 staging transactions, ≈ 208M gas). `proveStaged` 24.66M and 24.57M gas on chain (Foundry:
25.16M with 8 members and 64 leaves, under the 30M cap). Each `attestLeaves` transaction carries 10 signatures (≈ 47 KB
of calldata, under the RPC's request size); the chain charges at least half of its 13M limit. The contract is 24,558
bytes (limit 24,576), which is why the signature checks live in `DebtorSignatures`. Security, derived for V5's own
parameters ([SECURITY.md](../docs/SECURITY.md#nettingverifierv5-term-by-term)): ≈ 125.5 bits
classically and ≈ 83.6 as a quantum heuristic, set by the binding of `C` and of each leaf (one Stark252 element each).

| Contract | Address | Deploy tx |
|---|---|---|
| DebtorSignatures | `0xd7f12399dfa4df8c5d960b3488133cc8690baae1` | `0xf16199b9adcb4988cc1876f0294fc704997d252f7991fb2957a62903a70ae1b3` |
| NettingVerifierV5 (24,558 bytes) | `0x9bf73f4289a65eff580be16469386e862571d1b9` | `0x27cb4933cd1c74ff1ddbb396974622aa8f7db561ff36e46bf68aac86882c5508` |
| ClearingCourt v10 (`firstEpoch` 43; watchtowers `watchtower-3`, `watchtower-4`, `watchtower`, `watchtower-ci`; quorum 2) | `0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f` | `0x2ed93d617e8da2da4eacbe0fb3bb3f16e161b20f8032003b2a14abba105d2936` |
| RevertProbe | `0x9fae786877834f2bdb31f763e8ff584a162e2478` | `0xc932059455ae5237ea0eef7038142915212f045cfaba8b8b9e39ec9b2712ce37` |
| Bond 300 QOR; margins | court v10 | `0x17e38477…660e`; member-a/b/c 40 QOR, member-d/e 20 QOR (the members of epoch 43); member-f 20 (`0x06398a47…9bd2`); member-a/b/c on their own seeds 40 each (`0x13bcff5f…0547`, `0x1a6e3441…5a38`, `0xd10df898…00cf`) |

The relayer's EVM window stays at 16 targets: the four new contracts replace ProofProbeV2, courts v3 and v4 and
NettingVerifier v1, which the relayer no longer sends to (`relayerWindowRetired`).

**Confidential epoch 43 on court v10: 6 trading members, 30 obligations** (no observer; member-a … member-e and
member-f, enrolled with its own seed for the rotation below):

| Step | Transaction | Gas | Result |
|---|---|---|---|
| court v10 `lock`, payment 0, **before** the proof, through RevertProbe | `0x66b2b5b2d349f75681db91076b4393f560d684e4723b1dc8bfcef1f173df4ada` | | **`CallRefused`: `NettingNotProven(0x86e7fb8b…2905)`**, read from the event |
| stage the proof: 20 transactions | `0xd5c7a225…7da0` … `0xd54f131e…3863` | 207,768,294 | 39 data contracts, 29,241 words |
| **forged debtor signature**: slot 0's leaf (member-a's obligation) signed with member-b's key, submitted as member-a's | `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` | | **`BadDebtorSignature(member-a, L₀)`** |
| the staged proof, every other input honest, **without the debtors' signatures** (`proveStagedFrom` through RevertProbe) | `0x880ce88c1e622373c2848a43ad9b3d47ef82e3bad67bea823b9af91f31b58a51` | | **`MissingDebtorSignature(0, member-a)`** |
| the 30 debtors' signatures over their leaves | `0x1e2a7c45184c461f5f757a1dfc92c9e6336b1139109d917a02260f0bcb1babfa`, `0xbc8e9439dfc1e50637fb6990b79073d25fcc7a22e20fdf2f1e8cb0ce66a63537`, `0x695bb0e347eb91c1d018ef6385740163fea88a5cf11a69892d9f7cbac64bd836` | 6.5M each (minimum charge) | 30 `LeafAttested` |
| **`proveStaged`: STARK v5 + the operator's statement signature + six cosign3 + 30 attested debtor signatures** (block 10,976,977) | **`0x56de493f991242a3f41b6fd4b8165678b7babd59d52ba69cb872e6e7c7426964`** | **24,662,064** | **statement `0x86e7fb8b…2905` netting proven, count 30; court v10's MemberKeys epoch floor 43** |
| court v10 `lock`, payments 0–4 | `0x471660fb…c708`, `0x8a12a593…a445`, `0xf00f157f…1036`, `0xae76cbb3…9d37`, `0x291b0cec…9a26` | ≈ 0.6M each | `MarginLocked` ×5 |

Proving 418.7 s. Record: [`evidence/stark/onchain-epoch-43.json`](stark/onchain-epoch-43.json).
`python3 tools/stark_verify.py 43` (pure Python, with dilithium-py for ML-DSA-87) rebuilds the proof from the 20 staging
transactions and accepts it: the v5 STARK, the operator's signature over the statement, the six cosign3 and the **30
debtor signatures over their leaves**, each under the key `MemberKeys.keyHashFor` returns. Epoch 44 (below, the
rotation) is proven the same way: `0x0454c197ffa4d1dd0205c9dcffc674af1b2546f46dcba81ac19af5f0e0028f2d` (24,569,540
gas, 24 debtor signatures in `0x60e3cd8a…05cc`, `0x337ad0f6…ca3f`, `0x41c7e064…70bcb`; record
[`onchain-epoch-44.json`](stark/onchain-epoch-44.json)).

**Tests.** `contracts/test/NettingVerifierV5.t.sol` (16 tests on `stark-v5.json`, 8 members and 64 obligations, and
`stark-v5-small.json`): honest epoch; missing debtor signature; wrong debtor key (another member's signature, also
when valid for that member); a signature over another leaf or another epoch; a duplicated leaf; a leaf the trace does
not hold (`InvalidProof`); the rotated key accepted and the old key refused, by the verifier and by the court; an
attestation made before a rotation is stale; the court's refusal before the proof recorded by RevertProbe; the STARK
refusing another leaf, swapped debtors or leaves, an active slot claimed empty, and a V4 proof.
`core/test/stark-v5.test.ts`: v2 obligations (leaf, binding of every field, wrong key, other leaf, the replay marking a
forged one `bad-signature`) and the vectors. `tools/test_stark_verify.py` (class `V5`) and
`web/test/starkProofs.test.ts` (v5) check the same in Python and in the browser verifier.

### Zero knowledge for V5: what changes from V4's argument

The formal argument below ("Zero knowledge, stated formally", for NettingStarkV4) carries over to NettingStarkV5 with
these changes; nothing else in it moves. Claim: NettingStarkV5 is statistically honest-verifier zero knowledge in the
random-oracle model **relative to its public inputs**, which are V4's (H(statement), C, count, members, nets, the
deployment) **plus, per obligation slot, its leaf `L_i` and its debtor value `d_i`** (member slot + 1, 0 for an
inactive slot). The simulator S is given all of them; ε is V4's, ≤ (q_H + L)²/2^256 with L = 2 · 2^17 salted Merkle
leaves.

- *Trace (Lemma 1).* AIR_V5 has 78 columns instead of 60 (the 18 new ones hold each slot's leaf permutation
  `hades(v, x, 0)`: its state, squares and cubes, on the block's round rows, then held), on the same 4,096 real rows
  and 4,096 uniformly random rows per column. Lemma 1 is per column, so the width does not enter it: the verifier
  still learns T at the 120 query points, their ω-successors, z and ω·z, |S| = 242 ≤ 4096, all off ⟨ω_4096⟩. The
  private leaf input `x_i` lives only in real rows and is covered like any other witness value.
- *Composition (Lemma 2).* V5 adds 4 leaf constraints on the leaf rows (the coset `LEAF_SHIFT·⟨LEAF_GEN⟩`, inside the
  real rows): the trace's leaf lane and debtor value minus the Lagrange interpolants of the public `L_i` and `d_i`,
  divided by that coset's vanishing polynomial. They read only the current row and public data, so H(x_i) and H(z) are
  still fixed functions of the public inputs and of T at the points of Lemma 1; Z_leaf(z) ≠ 0 because z^4096 ≠ 1.
- *FRI (Lemma 3), Merkle commitments (Lemma 4), challenges.* Unchanged: the same masking polynomial R, the same salted
  Merkle leaves (a fresh 256-bit salt per row, unrelated to the obligation leaves `L_i`), the same distinct-query rule.
  The transcript seed also absorbs the 64 `L_i` and 64 `d_i` (seed tag `SETOFF/v5/stark-netting`); S has them, so it
  programs the oracle exactly as in V4.

So a V5 proof reveals what its public inputs reveal, and V5's public inputs reveal more than V4's: **each slot's debtor,
exactly** (so how many obligations each member owes in the epoch), and each slot's `L_i`. What `L_i` hides rests on
a different argument from the proof's, and it is computational: `L_i = hades(v_i, x_i, 0)[0]`, with `v_i` packing the
amount and the (debtor, creditor) slots and `x_i = SHA-256("SETOFF/v2/leaf-x" ‖ blind ‖ body) mod p`, `blind` derived
from the epoch key. Without the epoch key `x_i` is a random-oracle output an outsider cannot compute, so `L_i` is a
Poseidon image of (v_i, x_i) with a ≈ 251-bit unknown `x_i`; treating the Poseidon permutation, keyed by `x_i`, as a
pseudorandom function (an assumption on Poseidon, not proved here), `L_i` tells nothing about the amount or the
creditor. `C` is in the same position as in V4 (a Poseidon sponge salted from the epoch key). Outside the proof, the
chain also holds each debtor's ML-DSA-87 signature over `L_i` (the `attestLeaves` calldata): a function of the
debtor's key and of `L_i`, nothing more. What this does not hide: with the debtors public and the nets public, a small
epoch narrows the possible obligation graphs further than V4 did (THREAT_MODEL, "What an outsider learns"). This
argument, like V4's, is ours and not machine-checked.

## Epochs 37–42: salted leaves, distinct queries, one deployment per proof (NettingVerifierV4, court v9)

`NettingVerifierV4` is NettingVerifierV3 (capacity 8 members and 64 obligations, every rule below) on `NettingStarkV4`, which adds
three hardenings reviewers asked for and raises the queries from 80 to **120**. Each changes the transcript, so v4 has
its own seed tag (`SETOFF/v4/stark-netting`, and its own parameter digest) and v3 proofs are not v4 proofs.

1. **Salted Merkle leaves.** Every trace leaf is `keccak256(salt ‖ T_0(x) ‖ … ‖ T_59(x))` and every (H, R) leaf
   `keccak256(salt ‖ H(x) ‖ R(x))`, each salt a fresh uniformly random 256-bit word (Web Crypto). A query opens the
   salt with the values (the word just before them), 2 words per query; with 120 queries a proof is 27,045 words
   (865,440 bytes) in 36 data contracts. FRI layers are not salted: they are functions of `f + R`, which is uniform (below).
2. **Distinct query positions.** The 120 positions are drawn from the transcript as before; a position already drawn is
   redrawn from the next transcript word (the same rule in TypeScript, Solidity and Python). Each of the 120 tests is
   at a different point of the LDE, so the security figures count 120 distinct positions, not draws.
3. **The deployment in the seed.** The seed is `tag ‖ paramDigest ‖ chainid ‖ address(verifier) ‖ H(statement) ‖ C ‖
   count ‖ nets ‖ members`; in Solidity `block.chainid` and `address(this)` of the verifier contract running the
   library, so a proof verifies at exactly one address on one chain. The operator proves for the address in
   `deployments/`.

**Zero knowledge, stated formally.** Claim: NettingStarkV4 is statistically honest-verifier zero knowledge in the random
oracle model (for Fiat–Shamir, zero knowledge against any verifier, the challenges coming from the oracle). There is a
simulator S that, given only the public inputs (H(statement), C, count, members, nets, the deployment), outputs proofs
whose distribution is within statistical distance ε ≤ (q_H + L)²/2^256 of real ones, q_H being the number of oracle
queries and L = 2 · 2^17 the number of salted leaves.

- *Lemma 1 (trace values).* Column k's polynomial T_k (degree < 8192) interpolates 4096 real values on ⟨ω_4096⟩ and
  4096 values drawn uniformly from F_p (`randomElement`: 48 random bytes mod p, statistical distance < 2^−130 from
  uniform). For any set S of at most 4096 points with s^4096 ≠ 1, the vector (T_k(s))_{s ∈ S} is uniform and
  independent of the real values: adding Z(x)·g(x), with Z the vanishing polynomial of the real rows and g any
  polynomial of degree < 4096, keeps the real rows and maps the random rows bijectively. The verifier's view depends on
  T_k at the 120 query points x_i (opened), at ω_4096·x_i (through H(x_i)), at z and at ω·z: |S| = 242 ≤ 4096, and
  every such point satisfies s^4096 ≠ 1 (the LDE coset 3·⟨ω_131072⟩ avoids ⟨ω_4096⟩, and the verifier refuses
  z^4096 = 1).
- *Lemma 2 (H).* H(x_i) and H(z) are fixed functions of the public inputs and of T at x_i, ω·x_i (resp. z, ω·z), so S
  computes them from the values of Lemma 1.
- *Lemma 3 (FRI).* R is uniform of degree < 16,384 and committed with H; f + R is then a uniform polynomial of
  degree < 16,384 independent of f. Every FRI layer, root and the remainder are functions of f + R, and R(x_i) =
  (f + R)(x_i) − f(x_i). S samples g uniform of degree < 16,384, runs FRI on g honestly and sets R(x_i) from it.
- *Lemma 4 (commitments, the new part).* An unopened salted leaf is the oracle's answer on (salt ‖ values) with a
  uniform 256-bit salt never revealed: it is uniform and independent of the values unless the distinguisher queried
  the oracle at that salt (probability ≤ q_H / 2^256 per leaf). S fills the 2^17 − 120 unopened leaves of each tree
  with uniform 32-byte strings and the opened ones with the oracle on (fresh salt ‖ simulated values); roots and paths
  are then distributed as in a real proof. v1–v3 had no salts, so this step relied on the unopened rows' own
  min-entropy (each holds random rows' evaluations), an argument that holds in the ROM but is not the textbook one;
  v4 makes it the textbook one.
- *Challenges.* S samples α, z (with z^4096 ≠ 1), γ, the β's, the nonce and 120 distinct positions first, then programs
  the oracle at the transcript states it produces; a programming conflict needs a prior query at a fresh 256-bit
  state (≤ q_H / 2^256 each).

Summing the failure events gives ε. What a proof reveals is therefore what the public inputs reveal: the nets (already
the public plan), the count (in the statement) and C (salted Poseidon, opened only by members). The argument is ours
and not machine-checked; the bounds are for the protocol as specified.

**Security (`securityOf(PARAMS_V4)`, 120 distinct queries, 26 bits, rate 1/8).** FRI terms 386 conjectured and
≈ 205.1 Johnson-bound classically, capped at 128 by Keccak-256 and at **125.5** by the birthday bound on `C` (one
Stark252 element, p ≈ 2^251). Against a quantum adversary, a **heuristic, not a derived QROM bound**: min(FRI halved
≈ 102.5, Keccak-256 under BHT ≈ 85, the binding of `C` under BHT ≈ 83.6) = **≈ 83.6** (v2/v3: ≈ 72.7, set by FRI). The
whole derivation (Johnson term, grinding under Grover, both caps) is in [`docs/SECURITY.md`](../docs/SECURITY.md); going
higher would need a wider commitment (and past 85, a wider hash), not more queries. Salting adds nothing to soundness and takes nothing from it
(the Merkle binding is still Keccak-256 collision resistance). Zero knowledge: 242 evaluations per column ≤ 4096
random rows. What 120 queries cost: proof 27,045 words (+ 9,120), staging ≈ 190M gas per epoch instead of ≈ 127M,
`proveStaged` 24,070,028 (21,426,559 on chain, epoch 37) in Foundry against v3's 16.3M, still under the 30M per-transaction cap; 160 queries
(≈ 136 for the halved proven FRI term, still capped at 85) would put `proveStaged` at ≈ 31.4M in Foundry (≈ 0.18M per query),
at the 30M cap, for no gain in the capped figure.

| Contract | Address | Deploy tx | Gas |
|---|---|---|---|
| NettingVerifierV4 (21,677 bytes; names court v9) | `0x5cc1176773e7af06d8573ec62d66181fc9182b2b` | `0xca00649deb2eea81cf34aadbe87e4f1dd8c57eb4cc0d9ab2673afcf3e4a40c71` | 4,845,971 |
| ClearingCourt v9 (same source as v7 and v8; `firstEpoch` 37; same watchtowers, quorum 2) | `0x2090ef4f11dc71d3966c1b0ce52c8da6abf2bc4f` | `0xdca1b1f465962b5fafd117c31146dc04c788a1133f90ec5de2e3692c3307d9d6` | 3,807,073 |
| ProofProbeV4 (2,003 bytes, 26M floor) | `0x23dc5b4519b50771493b7133b8fb823dc215d9af` | `0x2a81e99851e51e0c6d83a7630f407a431467d68518e24d05973c043a325fc4e4` | 1,000,000 (minimum charge) |
| Bond 300 QOR; margins 40 QOR each | court v9 | `0xb06c886e…46d5`; member-a `0x6d0391b0…f0d4`, member-b `0x2b07b080…db04`, member-c `0x81477898…1b1d` | |

Court v8 proved epochs 35 (below) and 36 (the daemon's first v3 epoch: `0xa4099b09…56ad`, 141.4M gas, 15.9 QOR,
proving 174 s); v9 starts at 37. The relayer window stays at 16 targets (court v2, the second AnchorVerifier and
ProofProbeV3 retired for these three).

**Which verifier proved which epoch** (`NettingProven` events; `npm run judge` prints the current list): V2 29, 31,
33, 34; V3 35, 36; V4 from 37. **Epoch 38 is not proven by any verifier**: `NettingVerifierV4.proven(0x0127051c…6576)`
is false; its three cosign3 name court v8 (`0x5110…76d5`), which V4 refuses (cosign3 names the court), so our submitter
sent no proof, and court v9 cannot lock its payments.

**Epoch 33** (demo, 5 obligations, V2) had no proof record and no daemon log
line; its record, [`evidence/stark/onchain-epoch-33.json`](stark/onchain-epoch-33.json), was rebuilt from the chain by
`python3 tools/epoch_record.py 33 --demo` (the NettingProven event, the 9 stage transactions and the `proveStaged`
calldata `0x054ff584e14d169463b40332697d1bec808a5f9100ec1222dd616b4153a2eaf8`, block 10967599; the STARK and the
operator's and three members' ML-DSA-87 signatures re-verified before writing). It has no proving time and no
pre-proof refusal, which the chain does not hold.

**Confidential epoch 37 under v4: 3 trading members, 18 obligations** (opened 12:58 UTC, between daemon cycles):

| Step | Transaction | Gas / size | Result |
|---|---|---|---|
| opening (confidential: no observer) | `476A9DB013912FC168C3B54C31FB485A84C664738964760404AF3CFAC2FBFFB5` | 5,052 B | |
| statement | `9A50E24D2E7BDEEC0CAD344BF3A376E1225E5E8714E2B6CD1CA396D669D3CD80` | 4,820 B | count 18, 2 payments |
| the operator announces C (kind 11) | `20F6EF56CF6F5581B9EC389A3AD148C30C5C78137FF3130A77C693F46580BA97` | 4,746 B | `C = 0x043d2cc8…86bc` |
| member-a / member-b / member-c cosign3 (kind 12), each C recomputed by the member | `B2AAFFA3…B494`, `4C6D87C5…85C2`, `B149966C…C772` | 4,908 B each | equal to the operator's |
| court v9 `lock`, payment 0, before the proof | `0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292` | 300,000 (minimum charge) | **reverted**, no revert data on chain; `eth_call` replay: `NettingNotProven` ([replay](#replaying-a-refused-lock)) |
| a tampered copy (one word changed: word 178, a trace value of query 0, after its salt) through ProofProbeV4, 18 staging transactions | | 192,436,666 | stored |
| **`ProofProbeV4.probe` → `proveStaged` on it, statement not yet proven** (block 10971051) | **`0xfb7b003e1a9fcde04d6edbe5e03ed0d06f39fd35da74e046bf40845915cea40f`** | 15,000,000 (minimum charge) | **`ProveRefused(InvalidProof)`**: query 0's trace leaf no longer opens to the trace root, so the first Merkle path fails. This is a tamper, not a consistent false statement; the consistent false statement refused at the constraints is V2's (`0xa3681998…c332`, below) |
| stage the honest proof: 18 transactions of two data contracts | `0x07545d41…7aeba` … `0x2efd8604…3053` | 192,128,870 | 36 data contracts, 27,045 words |
| **`proveStaged`: STARK v4 + the operator's statement signature + 3 members' cosign3** (block 10971070) | **`0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2`** | **21,426,559** | **statement `0xddf07781…07a9` netting proven, count 18** |
| **court v9 `lock`, payment 0** | **`0x6dbd6b1b466182f9114ba7bd422ecd17577cf6b49aa81356ff9149bcb39294ba`** | 583,835 | `MarginLocked` |
| court v9 `lock`, payment 1 | `0x1a2359a9d6adf2198e51f1c506b5269727c3c652b90093b308cec69a284945bc` | 546,423 | `MarginLocked` |

Proving 357.8 s (TypeScript, 120 queries, on a machine shared with other proving jobs; the 26-bit proof of work is a
large and variable part), the epoch from opening to the locks 21 min. Record:
[`evidence/stark/onchain-epoch-37.json`](stark/onchain-epoch-37.json). `python3 tools/stark_verify.py 37` rebuilds the
proof from the staging calldata, re-verifies it under v4 for this verifier's address on chain 9800 (salts, distinct
positions), checks the operator's and the three members' ML-DSA-87 signatures against the pinned keys (✓) and rejects
the tampered copy. Per daemon epoch under v4: ≈ 214M gas (192M staging + 21.4M), about 24 QOR of relayer fees.

**Tests.** `contracts/test/NettingVerifierV4.t.sol` runs every v3 test on the v4 vectors (proved for the verifier the
tests place at `0x7e57…0004` on chain 31337) and adds: the same proof, statement and signatures refused by a verifier
of the same configuration at another address and by this one on chain 9800 (`test_aProofIsForOneDeploymentOnly`); the
120 queries open 120 distinct leaves (`test_queriesOpenDistinctLeaves`); a changed trace or (H, R) salt is refused.
`core/test/stark-v4.test.ts`: distinct positions where v3's 80 draws among 128 repeat; the v4 figures (≈ 102.5 for the halved proven FRI term, capped at 85); the vectors verify bound to their
verifier and fail for another address, another chain or none; a changed salt breaks the opened leaf; v4 is no v3; the
seed layout. `tools/stark_verify.py` (class `V4`) and `web/test/starkProofs.test.ts` (v3 and v4) check the same.

### V4 at capacity on chain: 5 trading members, 36 obligations (epoch 40), and a consistently committed forgery refused

**Two more trading members, each with its own seed.** `member-d` (`qor13w7z56ch…`) and `member-e` (`qor1yxt6drp8…`) were
enrolled with `ops/src/enroll.ts`: a fresh BIP-39 seed each (`~/.config/setoff/<role>.mnemonic`, mode 600, not derived
from the shared testnet seed, never printed), 25 QOR from the operator (`D3073C1D…39DC`, `1084E551…26F9`), their
ML-DSA-87 key registered, their ML-KEM-1024 key in the KEM registry (`7313C49A…A1A1`, `7F3331F8…F2E5`), a seal card
(`19E6B95B…9350`, `10C2A4F9…13D8`) and a 20 QOR margin in court v9 (`0x5f0ce90d…f2b2`, `0xa3256f7d…abda4`).

**Demo epoch 40 on court v9: 5 trading members, 36 obligations** (between two daemon cycles; the observer's seed is
published, so anyone can open the obligations and recompute C):

| Step | Transaction | Gas / size | Result |
|---|---|---|---|
| opening (5 trading members, 4 watchtowers, the observer) | `BFBDFCC0916C341BC79867E6A553805C762E313EAAEBEA208541654234A1510B` | 5,208 B | |
| 36 sealed obligations (`epoch.ts oblige-batch`), statement | statement `834F36D6FC244BEB4521C63878E04DE1E810128C19EE1A1C52E8CADADDB8B964` | 4,916 B | count 36, 4 payments |
| the operator announces C (kind 11) | `EE4A8B8684055CF004190344C1F4F6AAD2E3896804F08972EF4379D17671C665` | 4,746 B | `C = 0x0584f90b…` (64-slot commitment) |
| five cosign3 (kind 12), each C recomputed by the member | member-a `E2BD63EF…DFA4`, member-b `1DEC04B2…915C`, member-c `103293BB…3261`, member-d `036C7BEC…2862`, member-e `D7D4A57D…F85E` | 4,908 B each | equal to the operator's |
| court v9 `lock`, payment 0, before the proof | `0x9c05fbca1a7f634a537c45be629016f6bb71793f67750b2e8fe3a92cd3134345` | 300,000 (minimum charge) | **reverted**, no revert data on chain; `eth_call` replay: `NettingNotProven` ([replay](#replaying-a-refused-lock)) |
| stage the proof: 18 transactions | `0xb1367cce…a96c` … `0x89fcaf58…b9bf` | 192,124,478 | 36 data contracts, 27,045 words |
| **`proveStaged`: STARK v4 + the operator's statement signature + all five members' cosign3** (block 10973757) | **`0xd07ad708dc4ad222681280555c3cc24d9d3a69733ba6b7c7b57ea9a2b4d25c60`** | **21,987,153** | **statement `0xe4c2795e…5798` netting proven, count 36, 5 members** |
| court v9 `lock`, payments 0–3 (debtors member-e, member-d, member-b, member-b) | `0xc4f4a283be097f2b539cd5c36c51587ead3395d62011620f4d11aaf3f1326112`, `0x7ab2fb607326a997d00b4a59758c8cb20330f6272dbd7a2900e9decd6217ca03`, `0xb3ef20977b8df81a955c56c4884390f7b605571d2adc54bc5478ea7d16c37a6d`, `0x7a40f11633c9956b5d17f861992dbc7f152e38cccfc752bd8b393c92c492948d` | 589,034 / 589,166 / 554,762 / 551,538 | `MarginLocked` ×4 |

Nets: member-a +5.00 QOR, member-b −5.80, member-c +3.20, member-d −1.60, member-e −0.80. Proving 296.3 s. Record:
[`evidence/stark/onchain-epoch-40.json`](stark/onchain-epoch-40.json). `python3 tools/stark_verify.py 40`: ✓ 27,045
words from 18 stage transactions, the v4 STARK, the operator's and **five** members' ML-DSA-87 cosign3 against the
pinned keys. The daemon proves its own epochs on V4 since epoch 39 (`0x2772c7439370f869b80fc990eef787eca3febaa8c657033e1d47888a536c4df9`,
21,310,691 gas, proving 207 s).

**A false statement with fully consistent commitments, refused with `InvalidProof` (located off chain at the AIR identity, not at a Merkle path).**
`npm run stark:malicious -- --v4`: 20 obligations between member-a, member-b and member-c, the public nets moved by 1
uqor (the statement's plan is the plan of the forged nets, so the plan check passes), the operator signs the statement
and all three members sign cosign3 for court v9 (everyone colluding). The prover builds the honest trace from the real
obligations and, instead of refusing, commits to the low-degree part of the composition, so every commitment is
consistent: before sending, the script re-opened **all 1,320 Merkle paths** of the proof (120 queries × the trace leaf,
the (H, R) leaf and 9 FRI layers, at 120 distinct positions) against their roots, salts included, and the proof of
work holds. Only the out-of-domain identity H(z)·Z(z) = Σ α^k C_k(z) fails, which the verifier checks before any query.

| Step | Transaction | Gas | Result |
|---|---|---|---|
| stage the forged proof through ProofProbeV4, 18 transactions | | 192,434,362 | stored |
| **`ProofProbeV4.probe` → `NettingVerifierV4.proveStaged`** (block 10974055) | **`0x4ffb21ec5d028660d6903801db90a11462b7edb6553ebb2c5fb57c61f1f920c9`** | 15,000,000 (minimum charge; 29,673,167 passed to the verifier) | **`ProveRefused(InvalidProof)`** |

The chain records only `ProveRefused(InvalidProof)` (the probe's event, with the selector); where the proof fails is
the off-chain finding of the two separate verifiers (TypeScript and Python, same team, no shared code) on the same calldata: TypeScript (`verify`: "out-of-domain
constraint check") and Python (`tools/stark_verify.py` rebuilds the proof from the 18 staging transactions: "out-of-
domain: H(z) differs from the AIR's composition at z"); the Solidity verifier returns false at the same check
(`_checkOod`, before `_query`), which is the only path to `InvalidProof` once the plan and every signature have
passed. Record: [`evidence/stark/onchain-malicious-v4.json`](stark/onchain-malicious-v4.json) (with the consistency
counts).

**Key rotation under court v9.** Court v9 and NettingVerifierV4 hold no reference to MemberKeys and refuse a rotated
key with `KeyChanged`; court v10 and NettingVerifierV5 (above) read it ([key-rotation](key-rotation.md)).

### Replaying a refused lock

A reverted EVM transaction keeps no revert data on chain: its receipt says `status 0` and nothing else. So for every
court refusal cited here (a `lock` sent before the epoch's proof), `NettingNotProven` is the error an **`eth_call`
replay** of the same call (same sender, same calldata) at the block before it returns; our relayer also ran that call
before sending. Anyone can repeat it, and `npm run proof:check` does it for each of them (claims C67, C73, C80, C86,
C91, C98):

```bash
RPC=https://evm-testnet.qore.host T=0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292   # court v9, epoch 37
cast call $(cast tx $T to --rpc-url $RPC) $(cast tx $T input --rpc-url $RPC) --from $(cast tx $T from --rpc-url $RPC) \
  --block $(( $(cast tx $T blockNumber --rpc-url $RPC) - 1 )) --rpc-url $RPC
# … execution reverted, data: "0xb832f8a9ddf07781…": NettingNotProven(bytes32) with epoch 37's statement hash
```

| Refusal | Court | Block | Replay at the block before |
|---|---|---|---|
| epoch 18, `NettingGate.lock` | NettingGate (court v5) | 10,937,632 | `NettingNotProven` |
| epoch 26 `0xf9b764c1…a954` | v6 | 10,961,234 | `NettingNotProven` |
| epoch 29 `0x7938816d…c6d5` | v7 | 10,965,247 | `NettingNotProven` |
| epoch 35 `0x0a6b33a6…0980` | v8 | 10,968,611 | `NettingNotProven` |
| epoch 37 `0xa67f7a17…e292` | v9 | 10,971,023 | `NettingNotProven` |
| epoch 40 `0x9c05fbca…4345` | v9 | 10,973,736 | `NettingNotProven` |

## Epochs 35–36: capacity 8 members and 64 obligations (NettingVerifierV3, court v8)

**What changed.** The AIR of v1/v2 had 4 member slots and 16 obligation slots, so an epoch with a 5th trading member
or a 17th obligation could not be proven, and courts v6/v7 could never enforce it (audit M-1; until now a cap enforced
by the operator's tools). `NettingVerifierV3` verifies the same STARK construction on an AIR of **8 member slots and
64 obligation slots** (`AIR_V3`, `NettingStarkV3`), with every v2 property kept: every listed member's ML-DSA-87
co-signature over `C` and the ordered member list (cosign3, eight slots, 293 bytes), checked with `pqcVerify` against
pinned keys; the operator's signature over the statement bytes; scope, count and the deterministic plan; the seed bound
to the statement and a digest of every fixed parameter; v2's 80 queries and 26 bits of proof of work. Court v8 is the
same `ClearingCourt` source as v7, deployed with this verifier: `lock` and `claim` check the debtor's cosign3 from the
verifier's record. The statement on chain is unchanged: **the netting of the obligations that every member attested
to with ML-DSA-87 is correct**, now for epochs of up to 8 trading members and 64 obligations (that capacity is
Foundry-tested; the epochs proven on chain, 35 and 36 here and 37 under V4, have 3 trading members and at most 20
obligations).

**The RISC Zero guest is untouched.** For `count ≤ 16` the v3 commitment is v2's 16-slot `C` (the AIR commits at
block 7 and requires every later slot to be empty), and the slot packing is v2's for the first four members, so for an
epoch the guest covers (≤ 16 obligations, ≤ 4 parties) its journal's `C` is the one NettingVerifierV3 proves:
`stark-v3-small.json` (v2's vector epoch proved under v3) has exactly `stark-v2.json`'s `C`. Above 16 obligations, `C`
is the sponge over all 64 slots. Binding the member list inside `C` (audit H-1, fix 1) was considered and not done: it
would change the guest's `C`, and the guest's image is pinned in every verifier. The list stays bound by every
member's cosign3.

| Contract | Address | Deploy tx | Gas |
|---|---|---|---|
| NettingVerifierV3 (21,472 bytes; names court v8) | `0xcceee0453a1984243d7469c178c5f810e3f83f8b` | `0x5f071d9e122e19ca40d0af00eea157cea2b031f237de0a524427770e95a63ae8` | 4,801,648 |
| ClearingCourt v8 (15,373 bytes; `firstEpoch` 35; watchtowers `watchtower-3`, `watchtower-4`, `watchtower`, quorum 2) | `0x5110226596f0365961902737a0cd34f43e4176d5` | `0x302a80faa4958182be8e8e92114618de035b8127bd7706b440683f3b5b4eb67f` | 3,807,073 |
| ProofProbeV3 (2,003 bytes) | `0xc9dab6adf78f4838224f226b6eb8bec08272c079` | `0x6c1a9c05fa8aa7d55b87201ac47881f87c039638b8fe9830d1321e1989fd1a6b` | 1,000,000 (minimum charge) |
| Bond 300 QOR; margins 40 QOR each | court v8 | `0xa64d74bb…6b27`; member-a `0xcb8ed3db…25a4`, member-b `0xc7d36307…a7e2`, member-c `0x0a0d0e41…fd11` | |

The relayer's EVM window stays at its 16-target maximum: the three new contracts replace NettingGate (in front of court
v5), ProofProbe v1 and the first AnchorVerifier, which the relayer no longer sends to (`relayerWindowRetired` in
`deployments/`).

**Demo epoch 35, past v2's capacity: 3 trading members, 20 obligations** (opened 12:06 UTC between two daemon cycles,
with the tools the daemon calls; the observer's seal seed is published, so anyone can open its obligations and
recompute `C`):

| Step | Transaction | Gas / size | Result |
|---|---|---|---|
| court v8 deployed, then NettingVerifierV3 and ProofProbeV3 (above) | `0x302a80fa…b67f` | | |
| opening, 20 sealed obligations | `2C0BBC9A9DAE9F327DA5523AEDFEC64A96F7F8B468B899165485EAFEB758D826` (opening) | 5,223 B per sealed post | |
| statement | `D70277669B5BA9E66260D9C0E5F6C5DC9DB63D348E6154C0409ABFC94523B7E0` | 4,820 B | count 20, 2 payments |
| the operator announces C (kind 11) | `458B5158EF22F9280AB03E7E6CE52B36EC8357754CAE7F02E7E51BD6CFEE0AA0` | 4,746 B | `C = 0x05cbde19…fbee` (64-slot commitment) |
| member-a cosign3 (kind 12), C recomputed by member-a, equal to the operator's | `E4F627E47F9CBDEF483D323F5C2DCD482BF445FC31573A280FF141D0717C8E88` | 4,908 B | |
| member-b cosign3 | `8E5A7ECD6F059252957D40CF5741D0678716187B9B2B1D6811DD5AEC8AE60FD1` | 4,908 B | |
| member-c cosign3 | `07DBB378093211FC42D01D7584027DD0FE5A9FDBD96DD21A21D2F880FDE24974` | 4,908 B | |
| court v8 `lock`, payment 0, before the proof | `0x0a6b33a6f202aa69dba27d6b6b2d1f920b709e536197a5be0a4f38c2f5b50980` | 300,000 (minimum charge) | **reverted**, no revert data on chain; `eth_call` replay: `NettingNotProven` ([replay](#replaying-a-refused-lock)) |
| a tampered copy (word 177: trace value of query 0) staged through ProofProbeV3, 12 transactions | `0x…` (12) | 127,565,410 | stored |
| **`ProofProbeV3.probe` → `proveStaged` on the tampered copy, statement not yet proven** (block 10968624) | **`0x3a3dfe1267c65bbe428e7df6715fb67cbf6535d3159bfe7f632fcecf86d5fb71`** | 14,500,000 (minimum charge) | **`ProveRefused(InvalidProof)`** |
| stage the honest proof: 12 transactions of two data contracts | `0x20b68929…1bc3` … `0xe7f4fc85…af5c` | 127,361,440 | 24 data contracts, 17,925 words |
| **`proveStaged`: STARK v3 + the operator's statement signature + 3 members' cosign3** (block 10968644) | **`0xbe0143f8951040bc3e717b2be293461211fa9e6afed3ff7046edb192dfc8aa8b`** | **14,033,249** | **statement `0x73cacbfe…d9e6` netting proven, count 20** |
| **court v8 `lock`, payment 0** (debtor's cosign3 from the verifier's record) | **`0x2d6fca1f14a294589ab5ed45e5f405d5a771a52885f734dad41b661b1f819708`** | 583,595 | `MarginLocked` |
| court v8 `lock`, payment 1 | `0x257756273a252e0e8c236a6debd9a04f837472bf74ae3daa9faec98aeabd4cca` | 546,183 | `MarginLocked` |

Nets: member-a +4.88 QOR, member-b −8.69, member-c +3.81. Timings: proving 90.6 s (TypeScript, the machine shared with
other jobs at a load average of about 40 on 14 cores), the proof step (prove, refusal, tampered copy, 24 staging
transactions, `proveStaged`) about 2 min, the epoch from opening to the locks 12 min. Record:
[`evidence/stark/onchain-epoch-35.json`](stark/onchain-epoch-35.json). `python3 tools/stark_verify.py 35` rebuilds the
proof from the staging calldata, re-verifies the v3 STARK, checks the operator's and the three members' ML-DSA-87
cosign3 against the keys the verifier pinned (✓), and rejects the tampered copy (trace Merkle path). Relayer cost of the
epoch with the tampered run: about 270M gas charged; a daemon epoch (no tampered copy) ≈ 142M (127M staging + 14M).

**Gas at full capacity (8 members, 64 obligations; Foundry, `NettingVerifierV3.t.sol`, the precompile mocked).**

| | v2 (4 / 16) | v3 (8 / 64) |
|---|---|---|
| Trace, LDE, FRI layers | 2048 × 40, 2^15, 7 | 8192 × 60, 2^17, 9 |
| Proof | 13,163 words (421,216 bytes) | 17,925 words (573,600 bytes) |
| STARK verification | ≈ 10M | ≈ 15.0M (3 members, 8 obligations), 16.9M with the proof passed in memory (8 / 64) |
| `proveStaged`, all signatures included | 11,079,648 (3 members) | **16,339,970** (8 members); on chain ≈ + 0.15M per `pqcVerify`, so ≈ 17.7M, under the 30M cap |
| `proveStaged` calldata | ≈ 19 KB | **43,460 bytes** with 8 co-signatures, under the RPC's ≈ 64 KB |
| Staging (Foundry) | 121M (chain: 93.6M) | 166M in 12 transactions of ≈ 14M (24 data contracts) |
| Court `lock` (Foundry) | 275,097 | 287,422 |

**Size: why 8 members and 64 obligations.** Gas grows with the logarithm of the AIR (one more Merkle level and one
more FRI layer per doubling) while proving time and memory grow linearly, and every daemon cycle proves the full AIR
whatever the epoch's size. Measured with `core/scripts/stark-bench.ts` (80 queries, the machine shared with other
jobs):

| AIR | Trace | Proof | Proving | Peak memory | `proveStaged` |
|---|---|---|---|---|---|
| 8 members, 64 obligations (deployed) | 8192 × 60, LDE 2^17 | 17,925 words | 90.6 s on chain (epoch 35), 168 s under heavier load | ≈ 1.4 GB | 16.3M (Foundry), 14.0M on chain |
| 8 members, 128 obligations (benchmark only) | 16384 × 60, LDE 2^18 | 19,606 words | 448 s | ≈ 1.7 GB | ≈ 17–18M (extrapolated: +1 Merkle level, +1 FRI layer) |

128 obligations would fit the gas caps too, but doubles the proving time and memory of every 30-minute cycle; 64 is
the largest size that fits comfortably. More than 8 members would push `proveStaged`'s calldata (one 4,627-byte
ML-DSA-87 co-signature per member) past the RPC's ≈ 64 KB: 8 members take 43,460 bytes.

**Security** (`securityOf(PARAMS_V3)`, tested equal to v2's): the FRI terms depend on the rate, the queries and the
grinding, not on the trace length, so v3 keeps v2's figures: 266 conjectured / ≈ 145 Johnson-bound classically, capped
by Keccak-256 and the binding of `C` at **125.5 / 125.5**; the quantum heuristic (classical halved) 133 / ≈ 72.7, capped
at **83.6 / ≈ 72.7** by the hash and the binding of `C` ([derivation](../docs/SECURITY.md)). The commit-phase
list-decoding error at n = 2^17 is below 2^−166. Zero knowledge: 162 evaluations per column ≤ 4096 random rows.
Degree budget: transition quotients 2·8191 − 4095 = 12,287 and the last-row boundary 16,381, both < 16,384.

**Tests.** `contracts/test/NettingVerifierV3.t.sol` (27 tests, on `test/vectors/stark-v3*.json` from the TypeScript
prover): the full-capacity proof (all 8 slots listed, all 64 obligation slots active) verifies and proves with every
member's cosign3; a count of 65 or 63, and a v2 proof, are refused; the v2-sized epoch proves under v3 with v2's `C`
and is refused for a count of 17; a missing, forged, other-C, other-image, other-court, v4-form or cosign2-form
co-signature, a signature in an unused slot, a rotated key, the netproof in place of the statement signature, a wrong
plan or a duplicated member are refused; the H-1 relabelling of the full vector (same `C`, valid STARK) is refused;
the malicious prover (20 obligations, everyone signing) is refused with `InvalidProof`, also through ProofProbeV3,
which refuses to run under 22M gas; 16 tampered regions and a fuzzed word fail; staging, per-uploader slots and
`unstage`; court v8 refuses `lock` before the proof and the v4, cosign2 and relabelled forms after it, then locks
and claims; its constructor refuses a verifier naming another court or with another operator. `core/test/stark-v3.test.ts`:
honest traces of 64, 17, 16 and 1 obligations over 8 members satisfy every constraint; a wrong net or count, an unlisted
member, the 16-slot `C` claimed for 20 obligations and an obligation hidden after the 16th slot break it; the vectors,
the v3 seed tag and digest and every constant of `NettingStarkV3.sol`. `core/test/cosign3.test.ts`: cosign3 bytes, the
post, the 16/64-slot commitment rule and a replay of a 5-member, 18-obligation epoch. `tools/stark_verify.py` (class
`V3`): the Python verifier, sharing no code with the TypeScript or Solidity ones, accepts the v3 vectors and rejects the
malicious and tampered ones.

## Epochs 29–34: every member attests C (NettingVerifierV2, court v7)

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
| court v7 `lock`, payment 0, before the proof | `0x7938816dc2ddfd3bc024515b1c9304d869925aad963d726f9e89361b84dbc6d5` | 300,000 (minimum charge) | **reverted**, no revert data on chain; `eth_call` replay: `NettingNotProven` ([replay](#replaying-a-refused-lock)) |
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

| | Classical | Quantum (heuristic: classical halved; not a derived QROM bound) |
|---|---|---|
| Field, AIR, FRI shape | as v1: Stark252, 2048 × 40 trace, blowup 8, LDE 32768, 7 layers, remainder < 32 | |
| Queries / proof of work | 80 / 26 bits | |
| Conjectured (ethSTARK): 80·3 + 26 | **266 bits** | **133 bits** (Fiat–Shamir in the QROM loses a square: Chiesa–Manohar–Spooner) |
| Johnson-bound (BCIKS20 to the Johnson radius, m = 100: 1.4928 bits per query): 80·1.4928 + 26 | **≈ 145 bits** | **≈ 72.7 bits** |
| Keccak-256 collision resistance (Merkle trees, transcript) | 128 bits | ≈ 85 bits (BHT, needs 2^85 quantum memory) |
| Binding of `C` (Poseidon, one Stark252 element, p ≈ 2^251) | 2^(251/2) = 125.5 bits (birthday; CICO design level 128, audit I-2) | ≈ 83.6 bits (BHT) |
| **Overall: the minimum** ([derivation](../docs/SECURITY.md)) | **125.5 conjectured / 125.5 Johnson-bound** | **83.6 / 72.7 (heuristic)** |
| v1 for comparison (36 queries, 22 bits) | 125.5 (130 uncapped) / ≈ 75.7 | 65 / ≈ 37.8 |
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
| `NettingGate.lock`, epoch 18 payment 0 (not proven) | `0x5e049813b2b6cc86266be50e759681f380c10894b4961307c38298928484cac3` | 1,000,000 | **reverted**, no revert data on chain; `eth_call` replay: `NettingNotProven(0xefb70c3ca6d5…)` ([replay](#replaying-a-refused-lock)) |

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

## Court v6 requires the proof, and the daemon proved every epoch 25–28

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
| court v6 `lock`, payment 0, before the proof | `0xf9b764c131f3158594b2a6df51764306c7cdd0bb593a938fb90277378fe8a954` | 300,000 (minimum charge) | **reverted**, no revert data on chain; `eth_call` replay: `NettingNotProven` ([replay](#replaying-a-refused-lock)) |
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
   `pqcVerify` against the operator key pinned at deployment, `imageId` being the RISC Zero guest (`prover/ONCHAIN_IMAGE_ID`,
   `f11b9e32…`) pinned at deployment too.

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
| Quantum (QROM) | the only assumption is Keccak-256 as a random oracle; in the quantum random-oracle model Grover gives a square-root speed-up on Fiat–Shamir, including the query soundness and the grinding, so we take the bounds as roughly halved, a heuristic rather than a derived QROM bound: **≈ 65 bits conjectured, ≈ 38 bits from the Johnson-bound term** (against 130 / 76 classically) |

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
know, so `C` itself hides the obligations from everyone else. On chain, therefore, this proof (V1) reveals nothing about a confidential
epoch's obligations beyond the public nets (already public as the payment plan) and the count (already in
the statement); V5 also makes each obligation's debtor public (see "Zero knowledge for V5" above). This argument is ours and not machine-checked.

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

# Security of the netting STARK: the whole derivation

Every security figure Setoff states for the netting STARK comes from this page; the other documents give the result
and link here. The figures are computed by `securityOf` in [`core/src/stark/stark.ts`](../core/src/stark/stark.ts)
(tested): the FRI terms, the Keccak-256 cap (`capped`) and the stated figure with the binding of `C` (`overall`). Proof
records in `evidence/stark/onchain-epoch-*.json` written before `overall` existed carry only the FRI terms and the
Keccak-256 cap. The verifiers are our own code, reviewed internally ([audit](../evidence/stark-audit.md)), not
externally audited.

**In one line, for the live verifier (`NettingVerifierV5`, court v10; its own derivation [below](#nettingverifierv5-the-live-verifier-term-by-term)): ≈ 125 bits classically (125.5, set by the
Poseidon commitment `C` and, equally, by each obligation leaf `L`), and ≈ 83.6 bits against a quantum adversary, a
heuristic (not a proof).**

Two words used below. **Classical** figures are security levels against an ordinary computer; the FRI one is either
*conjectured* (ethSTARK) or *Johnson-bound* (a published theorem, BCIKS20). **Quantum** figures are a **heuristic**
throughout: we halve the classical terms and apply quantum collision search to the hashes; nobody has derived a
quantum random-oracle (QROM) bound for this protocol, so none of the quantum figures is a proven bound.

## Parameters

| Verifier (court) | Queries | Proof of work | Rate ρ | Merkle and transcript hash | Commitment `C` |
|---|---|---|---|---|---|
| `NettingVerifier` v1 (court v6) | 36 | 22 bits | 1/8 (blowup 8) | Keccak-256 | salted Poseidon (Starknet parameters, Stark252) |
| `NettingVerifierV2` (court v7), `V3` (court v8) | 80 | 26 bits | 1/8 | Keccak-256 | same |
| `NettingVerifierV4` (court v9) | 120, at **distinct** positions | 26 bits | 1/8 | Keccak-256, salted leaves | same |
| `NettingVerifierV5` (court v10) | 120, distinct | 26 bits | 1/8 | Keccak-256, salted leaves | same; and one Poseidon leaf per obligation (`hades(v, x, 0)[0]`, one field element), which its debtor signs |

## The terms

With t queries, rate ρ = 2^−3 and g bits of proof of work:

1. **FRI, conjectured** (ethSTARK conjecture): t·log2(1/ρ) + g = 3t + g.
2. **FRI, Johnson-bound** (BCIKS20, list decoding up to the Johnson radius with m = 100): each query contributes
   log2(1/ρ)/2 − log2(1 + 1/(2m)) = 1.5 − 0.0072 = **1.4928 bits**, so 1.4928·t + g. The commit-phase list-decoding
   error is below 2^−170 for v2 (LDE 2^15) and below 2^−166 for v3 and v4 (LDE 2^17), negligible next to the query term.
   (The proof records call this term `proven`; it is a classical figure.)
3. **Grinding under Grover.** The g-bit proof of work costs a quantum prover about 2^(g/2) evaluations, so it adds
   g/2 = 13 bits (11 for v1) against a quantum adversary, not g.
4. **Fiat–Shamir against a quantum adversary: heuristic.** In the quantum random-oracle model Fiat–Shamir loses at
   most a square for the protocols where that is shown (Chiesa–Manohar–Spooner); we assume the same here and halve the
   classical FRI terms, grinding included as in 3: (3t + g)/2 and (1.4928·t + g)/2. This is **a heuristic, not a QROM
   bound derived for this protocol**. (The records' fields `qromConjectured` and `qromProven` are these halved terms;
   despite the name, `qromProven` is not a proven quantum bound.)
5. **Keccak-256 cap** (Merkle trees, transcript): collision resistance 2^128 classically; BHT quantum collision search
   needs about 2^(256/3) ≈ **2^85** operations (and as much quantum memory).
6. **Poseidon cap: the binding of `C`.** `C` is one Stark252 field element, the output of the Starknet Poseidon
   (Hades) permutation, and the Stark252 prime is p = 2^251 + 17·2^192 + 1 ≈ **2^251**, so `C` has 251 bits, not 252.
   Opening `C` to another obligation list is a Poseidon CICO problem (audit I-2) that Starknet's parameters target at
   128 bits, but a generic birthday search for two lists with the same `C` costs only 2^(251/2) = **2^125.5**
   classically, below that design level and below Keccak-256's 128: so **the binding of `C` sets the classical
   figure**. Against a quantum adversary, BHT collision search costs ≈ 2^(251/3) ≈ **2^83.6** (rounded down).
   This cap is separate from the proof: it bounds how well `C` ties the proven obligations to the ones the members
   co-signed. It is the same commitment for v1 to v5.

## The results

Each figure is the minimum of the terms that apply (`securityOf(…).overall`).

| Verifier | FRI conjectured / Johnson-bound | **Classical: min(FRI, Keccak 128, `C` 125.5)** | Quantum, FRI halved (conjectured / Johnson-bound) | **Quantum heuristic: min(FRI halved, Keccak BHT 85, `C` BHT 83.6)** |
|---|---|---|---|---|
| v1 (36, 22 bits) | 130 / ≈ 75.7 | **125.5 / ≈ 75.7** | 65 / ≈ 37.8 | **65 / ≈ 37.8** |
| v2, v3 (80, 26 bits) | 266 / ≈ 145.4 | **125.5 / 125.5** | 133 / ≈ 72.7 | **83.6 / ≈ 72.7** |
| v4 (120 distinct, 26 bits) | 386 / ≈ 205.1 | **125.5 / 125.5** | 193 / ≈ 102.5 | **83.6 / 83.6** |
| v5 (120 distinct, 26 bits; [below](#nettingverifierv5-the-live-verifier-term-by-term)) | 386 / ≈ 205.1 | **125.5 / 125.5** | 193 / ≈ 102.5 | **83.6 / 83.6** |

For v2/v3 the quantum heuristic from the Johnson-bound term is ≈ 72.7, set by FRI. From v4 on, more queries would not
raise the figures: a commitment with more than one field element of capacity would (and, past 85 bits quantum, a wider
hash than the EVM's Keccak-256). The `capped` figures in the proof records (`qromProven` 85 for v4 and v5) are the FRI
terms capped by Keccak-256 only; the binding of `C` applies on top, as in `overall`.

## NettingVerifierV5, the live verifier, term by term

Every input below is read from the deployed code, not carried over from V4: the constants of
[`NettingStarkV5.sol`](../contracts/src/NettingStarkV5.sol) (which `npm run bytecode`, run by the live testnet check, ties to
`0x9bf73f42…d1b9`), `PARAMS_V5` in [`core/src/stark/stark.ts`](../core/src/stark/stark.ts) and the obligation leaf in
[`core/src/stark/leaf.ts`](../core/src/stark/leaf.ts); `securityOf(PARAMS_V5)` gives the same numbers, recorded as
`nettingVerifierV5.security` in `deployments/qorechain-diana.json` and in every `onchain-epoch-4{3,4,5}.json`.

| Input | V5 value (source) |
|---|---|
| Field | Stark252, p = 2^251 + 17·2^192 + 1 (`P`) |
| Trace | 2^13 rows (`LOG_TRACE` 13): 4,096 real rows and 4,096 random ones (`ROWS` 4096), 78 columns (`WIDTH`) |
| Blowup, LDE | 8 (`LOG_BLOWUP` 3), so ρ = 2^−3; LDE 2^17 points (`LOG_LDE` 17) on the coset 3·⟨ω_131072⟩ |
| FRI | 9 folding layers (`FRI_LAYERS`), remainder of 32 coefficients (`REMAINDER`) |
| Queries | t = 120 (`QUERIES`), at distinct positions (a repeated draw is redrawn) |
| Grinding | g = 26 bits (`GRINDING_BITS`) |
| Merkle and transcript hash | Keccak-256, salted trace and (H, R) leaves; the seed carries `SETOFF/v5/stark-netting`, the parameter digest, `block.chainid` and the verifier's address |
| Commitment `C` | one Stark252 element, salted Poseidon (Hades, Starknet parameters, 91 rounds) over the 64 slots |
| Obligation leaf `L` | one Stark252 element per slot: L = hades(v, x, 0)[0], x = SHA-256("SETOFF/v2/leaf-x" ‖ blind ‖ body) mod p, blind = SHA-256("SETOFF/v2/leaf-blind" ‖ epochKey ‖ body) |
| Signatures | ML-DSA-87 (operator over the statement, every member's cosign3 over `C`, every debtor over its `L`), `pqcVerify` under `MemberKeys` |

1. **FRI, conjectured:** 3t + g = 3·120 + 26 = **386**.
2. **FRI, Johnson-bound:** 1.4928·120 + 26 = 179.1 + 26 = **≈ 205.1**; the commit-phase list-decoding error with an
   LDE of 2^17 is below 2^−166, negligible.
3. **Quantum heuristic (FRI halved, grinding at g/2):** 386 / 2 = **193** and 205.1 / 2 = **≈ 102.5**.
4. **Keccak-256 cap:** 128 classically, ≈ 85 under BHT.
5. **SHA-256 (the leaf's x and blind):** a collision of x is a collision of SHA-256 reduced mod p, so at most
   min(128, 251/2) = 125.5 classically and ≈ 83.6 under BHT, no lower than the Poseidon terms below.
6. **Binding of `C`:** one 251-bit element, generic collision 2^125.5 classically, ≈ 2^83.6 under BHT.
7. **Binding of each leaf `L` (new in V5):** a debtor's signature covers `L`, not the obligation, so it binds the
   obligation only as well as `L` does. `L` is one 251-bit Poseidon output: two obligation bodies with the same `L`
   (which a debtor that wants to deny its own obligation would need) cost a generic collision search, **2^125.5**
   classically and ≈ **2^83.6** under BHT; a third party matching an `L` it did not choose needs a second preimage
   (≈ 2^251, ≈ 2^125.5 under Grover). Same caps as `C`.
8. **Signatures:** ML-DSA-87, FIPS 204 category 5, above every figure here.

**V5: classical min(205.1, 128, 125.5, 125.5) = 125.5; quantum heuristic min(102.5, 85, 83.6, 83.6) = 83.6.** The
78-column width does not enter the FRI terms (they depend on ρ, t and g), it enters zero knowledge: each column's
polynomial is opened at 2t + 2 = 242 points against 4,096 random rows.

Not counted above: zero knowledge (honest-verifier, statistical in the random-oracle model; 2t + 2 evaluations per
column against 1,024 (v1, v2) or 4,096 (v3 to v5) random rows, argument in
[`evidence/stark-onchain.md`](../evidence/stark-onchain.md)), and the ML-DSA-87 signatures (FIPS 204, category 5),
checked with `pqcVerify`.

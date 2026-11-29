# Security of the netting STARK: the whole derivation

Every security figure Setoff states for the netting STARK comes from this page; the other documents give the result
and link here. The figures are computed by `securityOf` in [`core/src/stark/stark.ts`](../core/src/stark/stark.ts)
(tested): the FRI terms, the Keccak-256 cap (`capped`) and the stated figure with the binding of `C` (`overall`). Proof
records in `evidence/stark/onchain-epoch-*.json` written before `overall` existed carry only the FRI terms and the
Keccak-256 cap. The verifiers are our own code, reviewed internally ([audit](../evidence/stark-audit.md)), not
externally audited.

**In one line, for the live verifier (`NettingVerifierV5`, court v10, the same figures as `NettingVerifierV4`): ≈ 125 bits classically (125.5, set by the
Poseidon commitment `C`), and ≈ 83.6 bits against a quantum adversary, a heuristic (not a proof).**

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
   co-signed. It is the same commitment for v1 to v4.

## The results

Each figure is the minimum of the terms that apply (`securityOf(…).overall`).

| Verifier | FRI conjectured / Johnson-bound | **Classical: min(FRI, Keccak 128, `C` 125.5)** | Quantum, FRI halved (conjectured / Johnson-bound) | **Quantum heuristic: min(FRI halved, Keccak BHT 85, `C` BHT 83.6)** |
|---|---|---|---|---|
| v1 (36, 22 bits) | 130 / ≈ 75.7 | **125.5 / ≈ 75.7** | 65 / ≈ 37.8 | **65 / ≈ 37.8** |
| v2, v3 (80, 26 bits) | 266 / ≈ 145.4 | **125.5 / 125.5** | 133 / ≈ 72.7 | **83.6 / ≈ 72.7** |
| v4 (120 distinct, 26 bits) | 386 / ≈ 205.1 | **125.5 / 125.5** | 193 / ≈ 102.5 | **83.6 / 83.6** |
| v5 (V4's knobs, 78 columns) | 386 / ≈ 205.1 | **125.5 / 125.5** | 193 / ≈ 102.5 | **83.6 / 83.6** |

So for the live verifier (V5, as V4): **≈ 125 bits classically** (125.5, set by the binding of `C`; Keccak-256 alone gives
128), and **≈ 83.6 bits against a quantum adversary, as a heuristic**, set by the binding of `C` under BHT (Keccak-256's
BHT cap is 85), no longer by FRI. For v2/v3 the quantum heuristic from the Johnson-bound term is ≈ 72.7, set by FRI.
V5's obligation leaves are one field element each, like `C`, so they bind at the same 125.5 / 83.6 (a debtor's signed leaf opening to another obligation needs a Poseidon collision); the FRI terms do not depend on the trace width. More queries would not raise V4's or V5's figures: a commitment with more than one field element of capacity would (and,
past 85 bits quantum, a wider hash than the EVM's Keccak-256). The `capped` figures in the proof records (`qromProven`
85 for v4) are the FRI terms capped by Keccak-256 only; the binding of `C` applies on top, as in `overall`.

Not counted above: zero knowledge (honest-verifier, statistical in the random-oracle model; 2t + 2 evaluations per
column against 1,024 (v1, v2) or 4,096 (v3, v4) random rows, argument in
[`evidence/stark-onchain.md`](../evidence/stark-onchain.md)), and the ML-DSA-87 signatures (FIPS 204, category 5),
checked with `pqcVerify`.

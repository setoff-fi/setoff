# Security of the netting STARK: the whole derivation

Every security figure Setoff states for the netting STARK comes from this page; the other documents give the result
and link here. The FRI terms are computed by `securityOf` in [`core/src/stark/stark.ts`](../core/src/stark/stark.ts)
(tested; each proof record in `evidence/stark/onchain-epoch-*.json` carries them under `security`). The verifiers are
our own code, reviewed internally ([audit](../evidence/stark-audit.md)), not externally audited.

## Parameters

| Verifier (court) | Queries | Proof of work | Rate ρ | Merkle and transcript hash | Commitment `C` |
|---|---|---|---|---|---|
| `NettingVerifier` v1 (court v6) | 36 | 22 bits | 1/8 (blowup 8) | Keccak-256 | salted Poseidon (Starknet parameters, Stark252) |
| `NettingVerifierV2` (court v7), `V3` (court v8) | 80 | 26 bits | 1/8 | Keccak-256 | same |
| `NettingVerifierV4` (court v9) | 120, at **distinct** positions | 26 bits | 1/8 | Keccak-256, salted leaves | same |

## The terms

With t queries, rate ρ = 2^−3 and g bits of proof of work:

1. **FRI, conjectured** (ethSTARK conjecture): t·log2(1/ρ) + g = 3t + g.
2. **FRI, proven** (BCIKS20, up to the Johnson radius with m = 100): each query contributes
   log2(1/ρ)/2 − log2(1 + 1/(2m)) = 1.5 − 0.0072 = **1.4928 bits**, so 1.4928·t + g. The commit-phase list-decoding
   error is below 2^−170 for v2 (LDE 2^15) and below 2^−166 for v3 and v4 (LDE 2^17), negligible next to the query term.
3. **Grinding under Grover.** The g-bit proof of work costs a quantum prover about 2^(g/2) evaluations, so it adds
   g/2 = 13 bits (11 for v1) against a quantum adversary, not g.
4. **Fiat–Shamir in the quantum random-oracle model** loses at most a square (Chiesa–Manohar–Spooner), so the quantum
   FRI terms are the classical ones halved, grinding included as in 3: (3t + g)/2 and (1.4928·t + g)/2. This is a
   **heuristic**, not a QROM bound derived for this protocol.
5. **Keccak-256 cap** (Merkle trees, transcript): collision resistance 2^128 classically; BHT quantum collision search
   needs about 2^(256/3) ≈ **2^85** operations (and as much quantum memory).
6. **Poseidon cap: the binding of `C`.** `C` is one Stark252 field element, the output of the Starknet Poseidon
   (Hades) permutation, whose capacity is **one field element (≈ 252 bits)**. Its binding rests on Poseidon's CICO
   hardness (audit I-2): ≈ 128 bits classically at its design level (a generic birthday search on one field element is
   ≈ 2^126). Against a quantum adversary, generic collision search (BHT) on ≈ 252 bits costs ≈ 2^(252/3) =
   **2^84**. This cap is separate from the proof: it bounds how well `C` ties the proven obligations to the ones the
   members co-signed.

## The results

Overall = the minimum of the terms that apply.

| Verifier | FRI conjectured / proven | Classical: min(FRI, Keccak 128) | Quantum FRI, halved (conjectured / proven) | **Quantum heuristic: min(FRI halved, Keccak BHT 85, Poseidon BHT 84)** |
|---|---|---|---|---|
| v1 (36, 22 bits) | 130 / ≈ 75.7 | 128 / ≈ 75.7 | 65 / ≈ 37.8 | **65 / ≈ 37.8** |
| v2, v3 (80, 26 bits) | 266 / ≈ 145.4 | 128 / 128 | 133 / ≈ 72.7 | **84 / ≈ 72.7** |
| v4 (120 distinct, 26 bits) | 386 / ≈ 205.1 | 128 / 128 | 193 / ≈ 102.5 | **84 / 84** |

So for the live verifier (V4): **128 bits classically** (set by Keccak-256; the binding of `C` at Poseidon's ≈ 128-bit
design level), and **≈ 84 bits against a quantum adversary as a heuristic**, set by the Poseidon binding of `C` (one
bit below Keccak-256's BHT cap of 85), no longer by FRI. More queries would not raise it: a wider hash than the EVM's
Keccak-256 and a commitment with more than one field element of capacity would. The `capped` figures in the proof
records (`qromProven` 85 for v4) are the FRI terms capped by Keccak-256 only; the Poseidon cap of 84 applies on top.

Not counted above: zero knowledge (honest-verifier, statistical in the random-oracle model; 2t + 2 evaluations per
column against 1,024 (v1, v2) or 4,096 (v3, v4) random rows, argument in
[`evidence/stark-onchain.md`](../evidence/stark-onchain.md)), and the ML-DSA-87 signatures (FIPS 204, category 5),
checked with `pqcVerify`.

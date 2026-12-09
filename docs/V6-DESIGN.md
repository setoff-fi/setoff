# NettingVerifierV6: no debtor in the proof, and a two-element commitment (design, measurements, deployment)

Status: **live from epoch 55 (30 Nov) to epoch 110 (8 Dec)**; from epoch 113 the same proof is verified by
`NettingVerifierV7` over several transactions, under the chain's 16,777,216-gas transaction cap ([V7-DESIGN](V7-DESIGN.md)). `NettingVerifierV6` `0x1b0d35e50d12f5df8412f0e1c44562fea349e560`, court v11
(ClearingCourtV10's bytecode) `0x75d920f0e3acf2b4984adef2995dbb0a215e4c3d` and its `DebtorSignatures`
`0x9c4b103acfc8754ff5d0eb4b18d8e085b26bf8c3` (deployments `nettingVerifierV6`, `clearingCourtV11`,
`debtorSignaturesV11`); epochs on chain and their transactions: [evidence/stark-onchain.md](../evidence/stark-onchain.md).
Court v10 and `NettingVerifierV5` proved epochs 43–54. Sections 1–5 are the design and its measurements as prototyped;
§6 records the migration as done, §7 the risks that remain; §8 the decision.

V5 has two limits this note addresses:

- **L2, debtors are public.** For the chain to check every obligation's ML-DSA-87 debtor signature, V5's STARK
  publishes, per obligation slot, its leaf `L` and its debtor (and `attestLeaves` emits one `LeafAttested` event per
  obligation): who owes in which slot, and how many obligations each member owes, are on chain.
- **L5, `C` is one Stark252 element**, so its binding is 2^125.5 classically and ≈ 2^83.6 under BHT, below Keccak-256's
  128 / 85 caps: the commitment, not the proof, sets both security figures (and so does each V5 leaf `L`).

V6 is (a) per-member debt-set roots instead of per-obligation public debtors, and (b) rate-1, capacity-2 sponges, so `C`
and every root are two field elements. Both are implemented end to end (TypeScript prover and verifier, Solidity
verifier, Foundry and node tests) and measured below.

## 1. Design

### 1.1 What the members sign

Per epoch, with `v_b` the slot value of slot `b` (air.ts: `16·amount + packing(debtor slot, creditor slot)`, inactive
slots 0), `salt = starkSalt(epochKey)` and, per member slot `m`, `σ_m1, σ_m2 = SHA-256("SETOFF/v6/debt-salt" ‖ epochKey ‖ u8 m ‖ u8 j) mod p`:

```
C   = (s0, s1),  s = (0, 0, salt);     for b = 0..63:                 s ← hades(s + (v_b, 0, 0))
R_m = (a1, a2),  a = (0, σ_m1, σ_m2);  for each b with debtor(b) = m: a ← hades(a + (v_b, 0, 0))   (slot order)
```

`hades` is the Starknet Poseidon permutation the AIR already proves (width 3). Every listed member signs, with ML-DSA-87,
one message for the epoch:

```
cosign6 = "SETOFF/v6/cosign" | court (20) | H(statement) | C0 | C1 | members[8] (160) | R[8][2] (512) | imageId   (836 bytes)
```

It replaces cosign3 (293 bytes). Each member's signature covers its own root (and C, and the others' roots), so the
chain checks **one signature per member over its debt set** and there is no per-obligation on-chain signature and no
`attestLeaves` transaction. Code: [`core/src/stark/commitment-v6.ts`](../core/src/stark/commitment-v6.ts)
(`commitmentV6`, `debtSetSalts`, `debtSetRoots`, `ownDebtSetRoot`, `cosign6Message`).

A member computes its `R_m` **from its own outbox** (the obligations it signed as debtor this epoch), after checking
that they are exactly the inbox's obligations with it as debtor, in inbox order. That is what makes the root a debtor-side
attestation rather than a second copy of `C` (see 2.3).

### 1.2 The AIR ([`core/src/stark/air-v6.ts`](../core/src/stark/air-v6.ts), [`NettingStarkV6.sol`](../contracts/src/NettingStarkV6.sol))

One obligation slot per block of 128 rows (V5: two), 64 blocks, so 8,192 constrained rows, a 2^14 trace with the
interleaved random rows and a 2^18 LDE. 72 columns:

| Columns | What |
|---|---|
| `a, d[8], c[8], bx, by, ax, ay` (21) | the slot: amount, debtor and creditor one-hots, the two 50-bit range decompositions (V5's slot, unchanged) |
| `bal[8], cnt` (9) | running nets and count (V5's) |
| `s, q, w` (9) | the commitment sponge: **rate 1**, absorbs `v_b` into lane 0 on each block's last row; `C = (s0, s1)` on the last row |
| `ms, mq, mw` (9) | the **selected-member permutation**: starts each block at `Σ_m d_m·acc_m + (v_b, 0, 0)` |
| `acc[8][3]` (24) | the eight debt-set states: held inside a block; on its last row `acc_m ← acc_m + d_m·(ms − acc_m)` |

Constraints (108 transition, 49 boundary), all of degree ≤ 2 in the trace columns times a periodic column, as in V1–V5:
V5's slot, balance and count constraints for one slot; Hades rounds, idle rows and restart for both permutations; the
`acc` update/hold; at row 0 `s = (v_0, 0, ·)`, `ms = Σ d_m·acc_m + (v_0, 0, 0)`, `acc_m0 = 0`, `bal = cnt = 0`; on the last row
the nets, the count, `C0`, `C1` and the 16 root elements (each `acc_mj + d_m·(ms_j − acc_mj)`, the last block's update).
Public inputs: statement hash, `C0`, `C1`, count, nets[8], members[8], roots[16]. **No per-slot input.**

The selected-member permutation is why a block holds one slot: two slots of the same debtor must be absorbed one after
the other into the same state (two 91-round permutations, 182 rows, do not fit a 128-row block), and one permutation per
block, fed by the one-hot debtor, needs neither a per-member permutation nor a sorted copy of the slots.

### 1.3 Transcript, verifier, contracts

V4/V5's transcript unchanged (120 distinct queries, 26 bits of grinding, salted Keccak-256 leaves, the deployment in
the seed), seed tag `SETOFF/v6/stark-netting`, seed = tag ‖ paramDigest ‖ chainid ‖ verifier ‖ H ‖ C0 ‖ C1 ‖ count ‖
nets ‖ members ‖ roots. 10 FRI layers (V5: 9). Proof 31,030 words (V5: 29,241).

- [`NettingStarkV6.sol`](../contracts/src/NettingStarkV6.sol): the Solidity twin of `verify` with `PARAMS_V6`
  (constants from `core/scripts/stark-constants-v6.ts`, checked by `core/test/stark-v6.test.ts`).
- [`NettingVerifierV6.sol`](../contracts/src/NettingVerifierV6.sol): V5's checks without `_checkLeaves`/`Slots`;
  `proveStaged(statement, members, nets, uint256[2] C, opSig, memberSigs[8], uint256[16] roots, id)`; every listed
  member's cosign6 checked through `DebtorSignatures.verifyAt` (MemberKeys); records C1 and the roots.
  `proven`, `cosignMessageOf`, `memberKeys`, `signatures`, `keyOfHash` keep V5's ABI, so **court v11 is
  ClearingCourtV10's bytecode, unchanged**, deployed against V6 (tested: `test_courtV11LocksAfterTheV6Proof`).
- **DebtorSignatures replacement:** none needed. V6 reuses `DebtorSignatures` unchanged (a new instance bound to court
  v11) as its signature judge (`verifyAt`, `rememberKey`, `keyOfHash`); `attestLeaves` is simply never called.

## 2. Soundness argument

Informal, at the level of [SECURITY.md](SECURITY.md); the FRI/DEEP-ALI part is V4/V5's and unchanged.

### 2.1 What a satisfying trace means

If every constraint holds on the 8,192 rows:

1. **Slots.** Per block, `d` and `c` are boolean, `Σd ∈ {0,1}`, `Σc = Σd`, `d·c = 0`, only valid member slots are used,
   and the amount is in [1, 10^15] when active and 0 when not (V5's constraints, one slot). `a, d, c` are constant over
   the block. So each block is an obligation (debtor, creditor, amount) or empty, and `v_b` packs it injectively.
2. **Nets, count:** V5's.
3. **C.** Row 0 fixes `s = (v_0, 0, salt)`, rounds rows apply Hades, idle rows hold, each block's last row adds `v_{b+1}`
   to lane 0 only. So the last row's `(s0, s1)` is the rate-1 sponge of the 64 slot values: `C` as members compute it.
4. **Roots.** Row 0 fixes `acc_m = (0, σ_m1, σ_m2)` and `ms = Σ d_m acc_m + (v_0, 0, 0)`; every block restarts `ms` the same
   way from the updated states, runs Hades, and on its last row replaces exactly `acc_debtor` by the output (`d` one-hot)
   or nothing (inactive: `Σd = 0`, the permutation runs on zeros and no state changes). By induction over blocks,
   `acc_m` at the end is the sponge of exactly the values of the slots whose debtor is `m`, in slot order. The last-row
   boundary binds `(acc_m1, acc_m2)` after the last block's update to the public `R_m`.

So a valid proof shows: **the nets and count are those of the 64 slot obligations committed by `C`, and for every
member slot `m`, the obligations charged to `m` are exactly the ones absorbed into the public `R_m`**: no slot is
absorbed into another member's set, none into two, none skipped (tests: swapped roots, a slot moved to another member's
set by a malicious prover, both refused; `core/test/stark-v6.test.ts`, `contracts/test/NettingVerifierV6.t.sol`).

### 2.2 Binding of C and of each root

Both are rate-1 sponges of the width-3 Hades permutation with **two lanes (≈ 502 bits) of capacity and two lanes of
output**. Generic bounds: collision ≈ 2^(min(c, n)/2) = 2^251 classically. The salts are prover-chosen in the AIR (as
V5's `salt`), so the attack that matters for an operator opening a co-signed `C` or `R_m` to another list is a
free-start second preimage: ≈ 2^198 generically, ≈ 2^99 with Grover. The absorbed values are < 2^57, which only removes
attack freedom. **But the Starknet Poseidon permutation is designed for ≈ 128 bits** (the same cap V5's figures note),
so the binding is stated as min(generic, Poseidon's design level) = **≈ 128 classically**, a tie with Keccak-256, not a
margin; **no quantum figure is stated for the binding** (every generic quantum bound above exceeds Keccak-256's 85
under BHT, which sets the quantum heuristic).

One degenerate case: **the empty set's root is its salts**, so any value "opens" as an empty debt set (salts := the
value). This never helps an attacker on its own: the same trace defines `C`, which every member co-signed and which
binds the debtor of every slot, so a proof that charges a member nothing while it owes something already breaks `C`.
With a non-empty set, matching a signed root from another list or salt is a collision or second preimage (§2.2). (A
finalisation permutation per member would remove the case at 8 extra permutations; not worth a 2^15 trace.)

### 2.3 What the roots add over the co-signature of C

`C` binds every slot's debtor, and every member signs `C`, so on its own a root is redundant with `C`: a member that
recomputes `R_m` from the inbox approves nothing more than by signing `C`. The roots are worth something because a
member computes `R_m` **from its own outbox**: then a debt charged to `m` that `m` never signed (an operator forgery that
`m`'s replay wrongly accepted, or a co-signature obtained from a buggy or careless daemon) is outside `m`'s root and the
STARK refuses the proof. That is the guarantee V5's per-obligation signatures gave, with two differences:

- the debtor's approval is **at epoch close** (its cosign6 over its root), not at obligation creation;
- it is **one ML-DSA-87 signature per member** over its whole debt set, not one per obligation: the chain no longer
  holds a creation-time signature per obligation (the obligations' own v2 signatures over `L` still exist, checked off
  chain by every member's replay, and can still be disclosed one by one with their `blind`).

Three limits of this guarantee (internal review of the V6 AIR, 30 Nov):

- **Roots bind obligation values, not identities.** The sponge absorbs `v` = (amount, debtor slot, creditor slot), not
  the obligation's leaf `L`: two obligations with the same debtor, creditor and amount are indistinguishable in `R_m`.
  So the member compares its outbox with the inbox **by identity** before signing: the daemon's `cosign` requires the
  inbox's obligations charged to it to be exactly the ones it signed, byte for byte (SHA-256 of each signed obligation,
  which includes its `(debtor, seq)`), in the same order, and refuses otherwise (`ops/src/epoch.ts`, `cosign6`).
  Absorbing V5's leaf `L = hades(v, x, 0)[0]` instead of `v` (one more permutation per block, ≈ 9 columns) would put the
  identity in the root; not done for the first deployment.
- **Roots protect debtors only.** They help a member only if it builds `R_m` from its own outbox (as the daemon does);
  a creditor's protection is still its check of `C` against the inbox (every obligation it receives must be in the
  statement it co-signs). The roots of unused member slots are prover-chosen and co-signed as given (meaningless).
- **cosign6 names no verifier address or chain id**: it is bound to the deployment through the court address, the
  statement (whose chain id and rollup id the verifier checks) and the image ID. The verifier's field inversion reverts
  if the out-of-domain point equals a domain point (probability ≈ 2^−237; liveness only). The TypeScript verifier
  checks that member entries are 20 bytes.

### 2.4 Security figures (method of SECURITY.md, `securityOf(PARAMS_V6)`, tested)

| Term | V5 (epochs 43–54) | V6 (epochs 55–110) |
|---|---|---|
| FRI conjectured / Johnson-bound (120 distinct queries, ρ = 2^−3, 26 bits) | 386 / 205.1 | 386 / 205.1 (commit-phase error < 2^−165 at LDE 2^18) |
| Quantum heuristic, FRI halved | 193 / 102.5 | 193 / 102.5 |
| Keccak-256 (Merkle, transcript) | 128 / 85 | 128 / 85 |
| Binding of C | 125.5 / 83.6 (one element) | **≈ 128 / not stated** (two elements, capacity 2; Poseidon's design level, §2.2) |
| Binding of each leaf `L` / each root `R_m` | 125.5 / 83.6 (`L`, one element) | **≈ 128 / not stated** (`R_m`, two elements) |
| **Classical: min** | **125.5** | **128** (Keccak-256 and Poseidon's design level, a tie) |
| **Quantum heuristic: min** | **83.6** | **85** (set by Keccak-256 under BHT) |

So (b) moves the stated figures from 125.5 / 83.6 to **128 / 85**: +2.5 bits classically and +1.4 bits as the quantum
heuristic. The commitment is no longer below Keccak-256: classically the two tie at 128 (Poseidon's design level, not a
generic bound, so a tie rather than a margin), and going further needs a wider Merkle/transcript hash than the EVM's
and a commitment with a higher design level (out of scope here). The SHA-256 terms of V5 (the leaf's `x` and `blind`) are not
in V6's on-chain statement (the AIR absorbs `v` directly); the salts' SHA-256 only affects hiding.

## 3. What leaks

| | V5 (epochs 43–54) | V6 (epochs 55–110) |
|---|---|---|
| Slot → debtor mapping | public (`debtors[64]` input, seed, `LeafAttested` events) | **not in the proof** (trace only; HVZK as V4/V5: 242 openings per column against 8,192 random rows) |
| Obligations per member as debtor | public (count the slots / events) | **not in the proof**: no length is absorbed or revealed; an empty set's root is its secret salts, as random-looking as any. **But the inbox shows it**: debtors post their own sealed obligations, so each post's poster is public |
| Per-obligation leaf `L` | public (hiding without the epoch key) | not on chain |
| Timing of debtor attestations | public (`attestLeaves` transactions) | none (one cosign6 per member, same message for all) |
| Still public | members, nets, total count, the payment plan, C, roots (pseudorandom), who co-signed, proof timing | same |

Nets already say who is a net debtor; V6 hides the composition behind them. The operator still sees everything (it
proves), as in every version. The roots of unused member slots are unconstrained (an unused slot cannot be a debtor)
and meaningless; the members co-sign them as they are.

## 4. Measured costs

Apple M4 (24 GB), Node 22, Foundry 1.5.1 (`pqcVerify` mocked as in every Foundry test of this repo).

| | V5 (epochs 43–54) | V6 (epochs 55–110) |
|---|---|---|
| Trace | 2^13 (4,096 real rows) × 78 columns | 2^14 (8,192 real rows) × 72 columns |
| Constraints | 142 transition + 27 boundary + 4 leaf | 108 transition + 49 boundary |
| Proof | 29,241 words (935,712 bytes) | 31,030 words (992,960 bytes), +6.1% |
| Proving, 64 obligations, alone, two runs (proof of work excluded) | 93.9 s, 64.6 s (59.8 s, 62.3 s) | 131.7 s, 162.1 s (126.8 s, 148.4 s): ≈ 2.1–2.4× without the random grinding time |
| Proving, three V6 proofs in parallel | | 183–191 s each |
| Peak memory of the prover (`time -l`) | 2.5 GB | 4.5 GB |
| TypeScript verification | 0.31 s | 0.27–0.45 s |
| `proveStaged` gas (8 members, 64 obligations, Foundry) | 25,162,669 | **27,244,611** (26.36M in another run), 2.76M under the 30M cap |
| `proveStaged` calldata | 47,556 bytes | 44,004 bytes |
| Staging | 20 transactions, ≈ 208M gas on chain (Foundry 211M) | 21 transactions of 1,534 words, 229M execution in Foundry (≈ 220M on chain by the words ratio) |
| Debtor signatures on chain | 64 × `attestLeaves` (7 transactions of ≤ 10; 82.3M gas in Foundry for 64; each charged ≥ 6.5M on chain) | **none** (the 8 cosign6 are inside `proveStaged`) |
| pqcVerify per 64-obligation epoch | 1 + 8 + 64 = 73 | 1 + 8 = 9 |
| Contract size | 24,558 bytes (18 under the limit) | **20,873 bytes** (3,703 under 24,576) |
| Court | v10 | v11 = v10's bytecode |

Gas per epoch (stage + debtor signatures + prove): V5 ≈ 211 + 82 + 25 = 318M; V6 ≈ 229 + 27 = 256M in Foundry.
The 2M more in `proveStaged` comes from the deeper Merkle paths and the extra FRI layer, the 836-byte cosign messages,
and 16 storage writes for the roots (≈ 0.35M; storing them in a data contract would save most of it).

Reproduce: `node --import tsx --test core/test/stark-v6.test.ts` (small shape, ≈ 4 minutes);
`node --max-old-space-size=8192 --import tsx core/scripts/stark-vectors-v6.ts --only=full|small|forged` (one proof each);
`forge test --match-contract NettingVerifierV6Test -vv` (contracts/).

## 5. Tests on the branch

- `core/test/stark-v6.test.ts` (4 members / 16 slots for speed, plus the committed full-size vectors): shape and
  security figures; **honest** proof verifies and C / roots equal the members' recomputation (each member from its own
  debts); **tampered** H(z), a trace opening, C0, C1, each root element, nets, count, a non-canonical root, another
  deployment: refused; **wrong-member set**: swapped roots refused, a malicious prover's trace that moves a slot to
  another member's set under the honest public roots refused, the honest prover refuses to prove roots that are not
  its trace's; **leaked mapping**: the seed (all public inputs) has a fixed size with no per-slot field, two epochs with
  the same debts in another slot → member mapping have identical public inputs apart from C and the roots, a guessed
  mapping without the epoch key does not reproduce the roots; Solidity constants equal the TypeScript ones.
- `contracts/test/NettingVerifierV6.t.sol` (8 / 64, the committed vectors): parameters, size, **honest** full and small
  epochs through `proveStaged` (gas), records; **tampered** proof words and public inputs refused (STARK alone and on
  chain with a full set of co-signatures); a root changed after co-signing refused at the co-signatures; **wrong-member
  set**: swapped roots and the forged wrong-member proof (`stark-v6-wrong-member.json`) refused even when every member
  co-signs them; **leaked mapping**: `proveStaged` calldata has the same size for 64 and 8 obligations, the verifier
  emits only two fixed-size events, no `LeafAttested`, no per-leaf view; court v11 (v10's bytecode) locks after a V6
  proof and reads its cosign6 back.

## 6. Migration steps (done on 30 Nov for epoch 55)

1. **Contracts.** Predict court v11's address; deploy a new `DebtorSignatures` (same code) for it, `NettingVerifierV6`
   (operator, imageId, court v11, that DebtorSignatures), then `ClearingCourtV10`'s bytecode as court v11 (`firstEpoch`
   = the first V6 epoch, same watchtowers and quorum, `memberKeys` = 0x7ea0…6759). Bond the operator; members deposit
   margin in v11 (their v10 margin leaves after the withdrawal delay); keys are enrolled in MemberKeys for court v11 on
   first use (rotations recorded for v10 do not carry over). `npm run bytecode` must tie NettingStarkV6 to the
   deployment.
2. **Relayer / probes.** Add V6, the new DebtorSignatures and court v11 to the relayer's 16-target EVM window (retire
   three targets); RevertProbe is reused.
3. **Daemon and ops** (`ops/src/daemon.ts`, `epoch.ts`, `stark-onchain.ts`, `deploy-court.ts`, `judge.ts`,
   `stark-check.ts`, ABIs): prove with `PARAMS_V6` and `memberSalts = debtSetSalts(epochKey)`; drop the `attestLeaves`
   step; `proveStaged` with `C[2]`, `roots[16]` and no `Slots`; each member computes its own root from its outbox
   (`ownDebtSetRoot`), checks it against the inbox, recomputes C and the other roots, then signs **cosign6** instead of
   cosign3 (a new ledger post kind: 836-byte message, about 5.5 KB with the signature); court v11 locks with the
   debtor's cosign6 (its `cosignMessageOf`). Raise the prover's heap (`--max-old-space-size=8192`).
4. **Web** (`web/src/stark-verify.ts`, `stark-chain.ts`, Proofs page, snapshots): V6 verification in the browser (no
   debtor column to show), the proven records' C1 and roots.
5. **Docs and evidence:** SECURITY.md (V6 row: 128 / 85), PROTOCOL.md §3.2/§3.13 (cosign6, roots), LIMITS.md (L2, L5
   resolved, the new semantics of 2.3), PROOF.md claims that say "every obligation's debtor signature is checked on
   chain" (no longer true for V6 epochs), numbers, evidence for the first V6 epochs.

## 7. Risks

1. **A new AIR, reviewed internally once.** One slot per block, a selected-member permutation and 24 state columns are
   new; V5's audit (`evidence/stark-audit.md`) does not cover them. An internal review on 30 Nov found no critical or
   high issue and could not forge (its findings: §2.2–§2.4); no external audit.
2. **Gas margin.** Measured on chain with the real `pqcVerify`: 25.33M for epoch 55 (6 members, 16 obligations). The
   full shape (8 members, 64 obligations) is 27.2M in Foundry with `pqcVerify` mocked, plus two more real signature
   checks: still under 30M by the per-signature cost measured on chain, but with a margin of about 2M.
3. **Prover.** About 2.1–2.4× V5's proving work and 4.5 GB peak memory (V5: 2.5 GB) on the 24 GB machine that already freezes under
   load; an epoch close takes about two minutes more.
4. **Semantics.** V5's headline ("every obligation's debtor signature checked on chain with pqcVerify", 64 per full
   epoch) becomes "every member's signature over its debt set, from its outbox" (9 pqcVerify per epoch). Weaker on
   creation-time evidence, stronger on privacy; claims and docs must change.
5. **Daemon correctness.** The guarantee of 2.3 holds only if members compute their roots from their own outbox;
   computed from the inbox, the roots add nothing over C. Inbox order must match each member's own order, or proving
   fails (liveness, not safety).
6. **Degenerate roots** (empty set, unused slots): bound by C, documented above.
7. **Migration.** New court, new margins and bond, a new MemberKeys court scope, the relayer window, and every evidence
   page and test count regenerated.
8. **Small gain from (b).** +2.5 / +1.4 bits; Keccak-256 now caps both figures (classically tied with Poseidon's design level).
9. **The posters still show the debtors.** Debtors post their own sealed obligations, so the inbox shows who owes in an
   epoch and how many obligations each posted; V6 removes this from the proof, not from the inbox.

## 8. Decision: deployed on 30 Nov

The prototype's recommendation (no-go before the deadline) was revisited the day after: the owner decided to deploy,
on three conditions met before any epoch was proven: an internal review of the V6 AIR (no critical or high finding; its
medium and low findings are folded into §2.2–§2.4 and the daemon's outbox check), an on-chain measurement of the gas
with the real `pqcVerify` (`proveStaged` of epoch 55: **25,331,531 gas** for 6 members and 16 obligations; demo epoch
56: 25,303,810 for 27 obligations; under the
30M cap; one cosign6-sized `verifyAt` 287,604 gas for its whole transaction), and the members computing their roots
from their own outbox (`ops/src/epoch.ts`, `cosign6`). A fallback (stay on V5) was kept open until the first V6 epoch
was proven. What V6 gives up against V5 (a creation-time debtor signature per obligation checked on chain) and what
still leaks (the sealed posts' posters show who owes and how many obligations each posted) are stated in LIMITS.md §3.

# Setoff on-chain netting STARK: soundness and zero-knowledge audit

Scope: `contracts/src/NettingStark.sol`, `NettingVerifier.sol`, `ProofProbe.sol`, `ClearingCourt.sol` (v6 gate),
`core/src/stark/*` (TS prover/verifier, AIR, Poseidon, Merkle/transcript), `core/src/netting.ts`,
`docs/PROTOCOL.md` §3.12–3.13, `evidence/stark-onchain.md`, `contracts/test/NettingVerifier.t.sol` and its vectors.
Audited at `7051197` (main; the audited files are unchanged since `f0a849b`, later commits only touch `tools/`).
Read-only on the repo. Line numbers refer to that revision. (Resolutions: at the end.)

What I ran:
- `forge test --match-path test/NettingVerifier.t.sol` in a copy (`/tmp/starkaudit/contracts`): 19/19 pass.
- `core` TS tests `stark-air`, `stark-poseidon`, `stark`: 12/12 pass.
- Every hard-coded constant in `NettingStark.sol:43-53` recomputed from `field.ts` (`/tmp/starkaudit/consts.ts`):
  all match (ω_LDE, ω_LDE⁻¹, ω_1024, ω_1024^1023, ω_1024^987, ω_128 = ω_1024^8, 3⁻¹, 3^128, ω_LDE^128, 128⁻¹, 2⁻¹;
  ω_2048² = ω_1024, ω_32768^16 = ω_2048, 3 ∉ ⟨ω_32768⟩, 3^1024 ∉ ⟨ω_32⟩ so the LDE coset avoids the row domain).
- A PoC of H-1 with the real TS prover/verifier (`/tmp/starkaudit/relabel-poc.ts`, about 9 s).

## Summary

| ID | Severity | Title |
|---|---|---|
| H-1 | High | `C` does not bind member addresses: a valid proof (and a passing `stark:check`) with relabelled or substituted members |
| M-1 | Medium | Capacity cliff: an epoch with > 16 obligations or > 4 trading members cannot be proven, so court v6 refuses every lock/claim of it (any member can push an epoch over) |
| M-2 | Medium | Only the operator can make a statement provable; a withheld `netproof` signature or a rotated operator key bricks v6 enforcement |
| L-1 | Low | Security figures: 130 "bits" exceeds the 128-bit Keccak-256 collision bound; the 76 proven figure leaves out the Johnson slack and duplicate queries |
| L-2 | Low | `ClearingCourt` does not check that its `NettingVerifier` has the same operator, scope and image |
| L-3 | Low | `ProofProbe` records any revert, out-of-gas included, as a refusal, and an accepted probe has side effects |
| L-4 | Low | Staged proofs: no reset, poisoned ids, an unauthenticated archive lookup, ~138M gas staging |
| I-1 | Info | The mask `R` shares FRI coefficient γ⁰ with column 0's z-quotient (sound, but not covered by the written argument) |
| I-2 | Info | The commitment's binding rests on Poseidon CICO hardness: the salt (capacity) is a free witness |
| I-3 | Info | No degree adjustment: trace DEEP quotients are tested against 4096, not 2048 (sound; the docs imply more) |
| I-4 | Info | `verifyStark` public inputs reduced mod p but hashed raw; `_fe(int256.min)` reverts; the "never reverts" comment is not quite true |
| I-5 | Info | Duplicate and ±x query positions, no leaf/node domain separation (fixed depth makes it safe), no parameter digest in the seed |
| I-6 | Info | Wording of the ZK argument ("outside the trace domain") |

Checked and found correct (detail at the end): Fiat–Shamir order and completeness, canonical-element checks, the
AIR's completeness for the stated relation, constraint-by-constraint parity between Solidity and TS, row/boundary
placement, periodic columns, composition degrees, DEEP/OOD, FRI folding, layer count, remainder, Merkle index bits,
proof of work, the ZK masking argument (for the honest-verifier simulator, with the counts given), `_checkPlan` against
`paymentPlan`, and the `AlreadyProven` ordering.

---

## H-1 (High): `C` does not bind member addresses; relabelled or substituted members prove and pass `stark:check`

**Where.**
- `core/src/stark/air.ts:72` / `NettingStark.sol:218-224`: the slot value is `v = 16·a + 4·debtorSlot + creditorSlot`.
  It holds slot indices, never addresses.
- `NettingStark.sol:310`: the only use of `pub.members` in the AIR is `valid[m] = members[m] != 0`. Otherwise members
  enter only the Fiat–Shamir seed (`:337-351`), which binds the proof to *whatever* list the prover chose.
- `NettingVerifier.sol:86-94, 152-153`: `members` is a free calldata argument of `prove`/`proveStaged`. Its only
  checks: distinct, zero net on empty slots, and the plan of `(members, nets)` equals the statement. The statement
  (`SetoffCodec.sol:21-29`) holds no member list. `Record` (`:26-31, 160`) and `NettingProven` (`:43`) store neither
  members nor nets.
- `ops/src/stark-check.ts:34-36`: the member-side check compares only `C` with `nettingCommitment(opening, …)`, whose
  slots come from `memberSlots(opening)` (opening order, `netting-proof.ts:25-29`). It never compares the on-chain
  `members` with those slots. The §3.12 composition check ("its commitment equals the journal's C") has the same gap.

**Why it matters.** `evidence/stark-onchain.md:123-126` and `PROTOCOL.md` §3.13 claim that the plan on chain is the
netting of the obligations committed by `C`, and that members confirm `C`. But `C` fixes only *slot indices*. Which
address a slot index means is chosen at proving time, and nothing a member checks covers that choice. A member running
`stark:check` sees ✓ for a statement whose plan is the netting of the real obligations **with the addresses permuted
or replaced**.

**Exploit sketch** (run with the real prover, `/tmp/starkaudit/relabel-poc.ts`):
- Honest epoch: members `[A, B]` (opening order), one obligation "A owes B 100". So `C = sponge(salt, [16·100+0·4+1, 0…])`.
- The operator proves with `members = [B, A]` and `nets = [−100, +100]`, using the same slots and salt.
  Output: `C equals member recomputation: true`, `verify → { ok: true }`.
- The statement plan "B pays A 100" then passes `_checkPlan`, the operator's netproof signature and the STARK:
  `proven(H(statement))` is true, and every member's `stark:check` prints ✓.
- Substitution works the same way: `members = [A, X]` with X operator-controlled gives "A pays X 100", again with the
  members' `C` check passing.

In the court, `lock`/`claim` also need the named debtor's co-signature on the statement, so this is not direct theft
from an attentive debtor. It does defeat the purpose of the netting proof, which is an on-chain, member-checkable
guarantee that the plan is the real netting. A debtor or watchtower that relies on "netting proven + `C` checks out"
can be misled. The off-chain RISC Zero receipt would catch it (the guest checks the plan itself), but no receipt is
published.

**Fix (pick one, the first is best):**
1. Bind the ordered member list into `C`. Add a boundary on the initial state: at row 0 require
   `s0 = packed(slot 0) + D` with `D = keccak256(abi.encodePacked(members[0..3])) mod p` (a public input the verifier
   computes; in `_checkOod` and `boundaryConstraints`, change `_sub(c[31], _packed(c,0))` to
   `_sub(c[31], addmod(_packed(c,0), D, P))`). Define `C` as `sponge(salt, …)` from the state `(D, 0, salt)` in
   `saltedSponge`/`nettingCommitment`, in the RISC Zero guest (§3.12 flag 2, with opening-order addresses) and in
   `tools/stark_verify.py`. The member check of `C` then covers the addresses.
2. Or, without an AIR change: store `membersHash = keccak256(abi.encode(members, nets))` in `Record` and emit it in
   `NettingProven`. Make `stark:check` (and the §3.12 composition check) require `members == memberSlots(opening)`
   padded with zeros. Have the concurrent member co-signature sign `members` explicitly (see "must preserve").
3. Either way, fix the order canonically (opening order, as now, or ascending address) and add a negative test: the
   vector's proof re-proved with `members` permuted must be refused by the end-to-end check, not just by the seed.

---

## M-1 (Medium): capacity cliff; epochs over 16 obligations or 4 trading members are unprovable, so v6 cannot enforce them

**Where.** `air.ts:16-17` (`MEMBERS = 4`, `SLOTS = 16`); `netting-proof.ts:27,32` (`proveEpoch` throws);
`ClearingCourt.sol:482-483` (`lock`/`claim` revert `NettingNotProven`). No cap exists in the sequencer or in validation
(`grep` of `ops/src`, `core/src`: the only references to `SLOTS`/`MEMBERS` are in the prover). §3.12 even specifies
`C = 0` "when the epoch exceeds 16 obligations or 4 parties".

**Why / exploit.** Court v6 makes the on-chain proof a hard precondition of every `lock` and `claim`, but the AIR has
fixed capacity. Any trading member can sign obligations as debtor. One who wants to block enforcement in an epoch, for
example to protect a colluding debtor or to grief creditors, signs `17 − n` dust obligations (1 uqor each) to anyone.
The epoch's valid obligations exceed 16, `proveEpoch` throws, the daemon "logs the failure and goes on"
(evidence §"Court v6"), and no payment of that epoch can ever be locked or claimed. The same happens organically when
a 5th trading member joins an opening, or at the 17th real obligation.

**Fix.** Make capacity a protocol validity rule, not a prover failure. The sequencer stops accepting obligations into
an epoch at 16 valid ones and rolls the rest over to the next epoch. The opening refuses a 5th trading member. Members
and watchtowers treat a statement with `count > 16` or > 4 parties as invalid. If larger epochs must stay enforceable,
prove several 16-slot proofs that chain sponge states (expose the intermediate capacity as a hidden carry, or prove
partial nets and sum them on chain), or raise `SLOTS`/`MEMBERS`. Whatever the concurrent parameter change does, it
must not lower these limits without the cap above.

---

## M-2 (Medium): the operator alone can make a statement provable; key rotation bricks v6

**Where.** `NettingVerifier.sol:36, 58, 154-156` (`operatorKeyHash` immutable; `KeyChanged` on any rotation; only the
operator's `netproof` signature accepted). `ClearingCourt.sol:81, 192-193` (verifier immutable).

**Why.** Before v6, a creditor holding the operator-signed statement and the debtor's co-signature could claim. Now
the operator must also sign `netproof` and pay about 156M gas per epoch. An operator colluding with a debtor can sign
the statement, then withhold the netproof (or the proof), and the creditor has no recourse. Members hold the salt and
could generate the STARK themselves, but cannot produce the signature. Any operator key rotation, including a
legitimate one after a compromise, permanently disables `NettingVerifier`, and with it every v6 `lock`/`claim`, because
both contracts are immutable.

**Fix.** Put `C` in the statement bytes (a `commitment` field in `encodeStatement`/`parseStatement`). Then the
operator's statement signature and every debtor's co-signature already bind `C`, `NettingVerifier` needs no separate
operator signature, and anyone (a creditor, a watchtower) can submit the proof. If a separate signature is kept,
accept a quorum of member co-signatures over the netproof message as an alternative, and provide a re-pin path for the
operator key (time-locked, or authorised by the old key).

---

## L-1 (Low): the stated security levels

**Where.** `NettingStark.sol:10-13`; `stark.ts:35-36`; `evidence/stark-onchain.md:158-161`; `PROTOCOL.md` §3.13 "Security".

- **Conjectured 130 bits.** 36·3 + 22 = 130 is the FRI query term only. Merkle binding and FS state rest on
  Keccak-256 collision resistance (≈ 2^128 classically). State it as `min(130, 128) = 128` bits classical.
- **Proven 76 bits.** This uses log2(1/√ρ) = 1.5 bits per query exactly at the Johnson radius. The BCIKS20 bound needs
  δ = 1 − √ρ(1 + 1/2m). For m = 3 that is 1.28 bits/query (≈ 68 bits); for m = 10, 1.43 (≈ 73.5); for m ≈ 100, about
  1.49 (≈ 75.7). The commit-phase error stays below 2^−170 at n = 2^15, |F| ≈ 2^251. Queries are drawn with
  replacement in 15 bits: with 36 draws, P(some duplicate) ≈ 2%, and P(two draws differ only in bit 14, so they fold to
  the same FRI leaf) ≈ 4%. Say "≈ 75 bits (BCIKS20, m ≈ 100)" and show the formula.
- **QROM** (≈ 65 / 38): reasonable as "roughly halves". The Merkle binding against quantum collision search (BHT,
  2^85) is above both, so it does not bind. Cite the FS-in-QROM bound used (e.g. Chiesa–Manohar–Spooner, O(t²·ε))
  rather than "Grover".
- If the concurrent change raises queries or grinding, recompute all three figures and cap them by the hash bound.
- **Capacity of the binding:** see I-2; the commitment side is ≈ 128 bits (Poseidon's design level), not 130.

## L-2 (Low): the court does not check its verifier's configuration

**Where.** `ClearingCourt.sol:190-193` only requires `nettingVerifier_ != 0`.

**Why.** A verifier deployed with another operator, chain/rollup string or image would make the gate either useless
(a different operator key can mark statements proven) or bricked. The court and the verifier pin the operator key
independently (`ClearingCourt._pinnedKey` vs `NettingVerifier.operatorKeyHash`).

**Fix.** In the constructor, require `nettingVerifier_.operator() == operator_`,
`keccak256(bytes(nettingVerifier_.chainId())) == chainIdHash` and the same for `rollupId`. Optionally pin
`imageId()`. Add both getters to `INettingVerifier`.

## L-3 (Low): `ProofProbe` semantics

**Where.** `ProofProbe.sol:50-67`.

- `try … catch (bytes memory data)` also catches out-of-gas in the callee (63/64 rule). A caller who sends too little
  gas gets `ProveRefused(selector 0)`. The evidence script only accepts the `InvalidProof` selector (`0x09bde339`), and
  `InvalidProof` is reached only when `NettingStark.verify` *returns* false, which OOG cannot cause. So the evidence is
  sound today, but the contract's NatSpec ("records WHY NettingVerifier refused") overstates. Emit `gasleft()` before
  the call, or require a minimum (e.g. 20M).
- A probe with a valid proof calls the real `proveStaged`, so it **marks the statement proven** (with `submitter` =
  the probe). That is fine, but document it: the probe is a second proving entry point, not a dry run.

## L-4 (Low): staged-proof storage

**Where.** `NettingVerifier.sol:102-123, 126-136`.

- No reset or delete. One wrong chunk under `(uploader, id)` makes that id unusable for ever (`StagedFull` once
  full). The daemon uses `id = H(statement)`, so a botched upload forces a new id. Add `unstage(id)` (delete; the
  caller's own slot only), or key by `(uploader, id, nonce)`.
- "The proof stays readable on chain (`stagedProof(relayer, H(statement))`)": any address can stage anything under the
  same `id`. Readers must take the uploader from the `ProofArchived` event, not assume the relayer. Better: store the
  uploader (or `keccak256(proof)`) in `Record`.
- Replay across statements is harmless: the seed binds `H(statement)`.
- Gas: 5,991 fresh SSTOREs ≈ 138M gas per epoch (17.6 QOR). Writing the chunks as contract code (SSTORE2, ≈ 200
  gas/byte ≈ 38M) and reading them with `EXTCODECOPY` would also cut the 12.6M SLOAD cost of `proveStaged`. This
  matters if the concurrent change grows the proof: `proveStaged` is at 18M against a 30M tx cap.

---

## I-1: the mask `R` shares coefficient γ⁰ with column 0's z-quotient

`NettingStark.sol:425, 436` / `stark.ts:228`: `f = Σ γ^2k (T_k−T_k(z))/(x−z) + γ^(2k+1)(…)/(x−zω) + γ^80 (H−H(z))/(x−z) + R`,
with `g[0] = 1`. In the correlated-agreement view, the γ⁰ "function" is `R + q_{0,z}`, so neither is individually
tested. It stays sound: column 0 is pinned by its γ¹ (zω) term, and `R` is committed before `z`, so
`R + e/(x−z)` can be close to RS[4096] for only a list-bounded set of `z` (probability ≈ poly(n)/p). The written
argument (evidence "Security", ZK point 3) does not cover it. Either weight `R` by its own power (γ^81) or include this
step in the soundness argument. **Must preserve:** `R` is committed before `z` (at the latest before γ) and has degree
exactly the FRI bound.

## I-2: commitment binding is a Poseidon CICO problem

`air.ts:150-152` / `NettingStark.sol:319-324`: `s2` at row 0 (the salt) is unconstrained, as it must be for hiding. So
a cheating prover may pick any salt. Opening `C` to a different obligation list means solving
"two input lanes small/fixed, one free, one output lane = C" for Hades. That is CICO-1, and Starknet's parameters
target 128 bits for it. A collision between two operator-chosen lists is the 251-bit birthday bound (≈ 2^125). Both
are fine, but state them as the binding level of `C`. Do not shrink the field or the output lane (only `s0` is output).

## I-3: no degree adjustment; trace terms tested at 4096

All 81 DEEP terms are folded into one FRI with bound 4096, so committed trace columns are only shown to be degree
≤ 4096, not < 2048. This is sound: the witness is whatever the committed polynomials take on ⟨ω_1024⟩. The OOD
identity at random `z` forces `Σ α^k C_k/Z_k` to be a polynomial (each quotient, by the α-randomisation), with error
≈ 9·10³/p. Max composition degree: quadratic constraints 2·2047 − 1023 = 3071 for transitions, 4094 − 1 = 4093 for the
last-row boundary (it contains `balanceStep`), both < 4096. Docs saying "trace degree < 2048" describe the honest
prover only. A separate bound per column group, or a degree-adjusted batch, would raise proximity soundness for the
trace columns at no proof-size cost.

## I-4: public-input normalisation

`NettingStark.sol:99-101, 330, 337-351`. `count` and `nets` are reduced mod p in the AIR but hashed raw in the seed. So
in `verifyStark` (view), `count + P` and `nets[i] ± P` give distinct, equally provable statements, and
`_fe(type(int256).min)` reverts (checked negation). `prove` is safe: `count` is `uint32`, and `|nets| ≤ 2^64` by
`_checkMembers`. Add `count < P` and `|nets| < 2^128` checks in `verify` itself, and soften the comment at `:362`
(`_inv(0)` can also revert via `BadProof(1)`, though only for a `z` or query point that FS makes infeasible).

## I-5: queries, Merkle and seed hygiene

- Query indices: `s & (LDE − 1)` per draw, duplicates allowed (see L-1). This is acceptable; dedupe or count only
  distinct positions in the claim.
- Leaf and node hashes are both `keccak256(64 bytes)` for the (H,R) and FRI trees. Every path has a fixed depth
  (`LOG_LDE` or `14 − l`) and every leaf's position comes from FS, so position binding still reduces to Keccak
  collision resistance. No attack, but a 1-byte leaf prefix costs nothing.
- The seed tag `SETOFF/v1/stark-netting` carries no parameter or AIR digest. A layout change happens to change
  `PROOF_WORDS`, but a change that keeps the length (e.g. other grinding bits, a different `MAX_AMOUNT`) would not.
  **Must preserve:** bump the tag, or hash `(WIDTH, LOG_LDE, FRI_LAYERS, QUERIES, GRINDING_BITS, ROUNDS, AMOUNT_BITS,
  MAX_AMOUNT)` into the seed, for the new parameters.

## I-6: ZK argument wording

`evidence/stark-onchain.md:170-175`: "any set S of at most 1024 points outside the trace domain" should read "with
s^1024 ≠ 1" (outside the *real-row* subgroup ⟨ω_1024⟩; the random odd rows are in the trace domain). With that, the
argument is correct. Revealed points per column: `x_i`, `ω_1024·x_i` (through `H(x_i)`), `z`, `ωz`: 2·36 + 2 = 74 ≤ 1024.
`f+R` is uniform in RS[4096] and independent of `f`. `R(x_i)` is determined by it. Unsalted Merkle leaves are fine in
the ROM: each unopened leaf keeps ≥ 950·251 bits of min-entropy per column given the view. **Must preserve:**
2·QUERIES + 2 (+2 per extra OOD point) ≤ the number of random rows (1024 now); random rows drawn from a CSPRNG and
reduced from ≥ 2^(251+128) (`randomBytes(48) % P` today); `R` uniform of full FRI degree.

---

## Checked and correct

- **Fiat–Shamir** (`NettingStark.sol:363-411`, `stark.ts:152-259`, `merkle.ts:64-112`): the seed absorbs tag ‖ H(stmt)
  ‖ C ‖ count ‖ nets[4] ‖ members[4] (fixed 32-byte words after a fixed tag, so unambiguous) before α. Order: trace
  root → α, (H,R) root → z (with z^1024 ≠ 1), 81 OOD words → γ, each FRI root → β_l, remainder → PoW
  (`keccak(s‖u64 BE nonce)`, top 22 bits zero, nonce < 2^64, `s ← h`) → 36 query draws. Every prover message is
  absorbed before the challenge it influences. Challenges are `s & (2^251−1)`, always canonical. Every field-element
  word is checked `< P` (OOD `:307, :376`, remainder `:386`, trace row `:424`, H/R `:430`, FRI pair `:447`),
  `commitment < P` (`:365`), and the length is exact (`:364`). Roots and siblings are free 256-bit words, bound by
  Merkle. `_absorbWords`/`_hashWords` address memory correctly and restore the overwritten word.
- **AIR completeness** (`air.ts:97-160` = `NettingStark.sol:242-333`, order identical: 2×29 slot + 20 shared + 7/1/5
  boundary, with α powers continued across groups). Booleans on d/c; sd ∈ {0,1}; sc = sd; Σ d·c = 0 (debtor ≠
  creditor); Σ(1−valid)(d+c) = 0 (membership; booleans so no wrap). 50-bit decompositions: start at r=0, accumulate on
  r<49, check at r=49 of `a − sd` and `sd·10^15 − a`. That gives 1 ≤ a ≤ 10^15 when active and a = 0 when inactive.
  Slot values are constant inside each block (`inner`); the copy from 1022 to 1023 covers the unconstrained last row.
  Balances and count accumulate inv128·(…) over the 1024 rows, start at 0, and the last-row boundary includes row
  1023's step; |Σ| ≤ 1.6·10^16 ≪ p, so equality mod p is integer equality. Poseidon: q = y², w = q·y every row;
  full/partial MDS selection on r < 91 (full on r < 4 or r ≥ 87, matching `isFullRound`); idle copy on 91 ≤ r < 127;
  absorption of the next block's packed values at r = 127; s0/s1 = packed at row 0; C = s0 at row 7·128 + 91 = 987
  (after all 91 rounds of block 7). Packing is injective (a < 2^50, slots < 4, and active slots ≥ 16 while inactive
  = 0), so C fixes the ordered 16-slot list. Periodic columns: Lagrange on ⟨ω_128⟩ at z^8 with a correct batch
  inversion. Nothing missing *for the stated relation*; the gaps are H-1 and M-1, which are outside the AIR.
- **DEEP/OOD:** `ROW_LAST_POINT` transition divisor, boundary divisors at ω^0, ω^987, ω^1023; `H(z)` compared;
  `f` recomputed per query from the trace row, `H(x)`, `R(x)` with `1/((x−z)(x−zω))` (one inversion).
- **FRI:** 15 → 8 log-size in 7 folds, remainder 32 coefficients on 256 points (rate 1/8, degree bound by
  construction). Fold `(lo+hi)/2 + β(lo−hi)/(2x)` with `x⁻¹ = (3⁻¹)^(2^l)·(ω⁻¹)^(2^l·leaf)`; leaf = idx mod half,
  value check on the queried half, paths of depth 14−l; remainder evaluated at `3^128·ω_LDE^(128·idx)`.
  Merkle: index bit 0 = left/right at each level, the same as `MerkleTree.path`.
- **Statement → plan** (`NettingVerifier.sol:166-222` vs `netting.ts:24-38`): same partition (net < 0 debtors,
  > 0 creditors), sort by address (uint160 order = hex order), greedy min, advance on zero, exact length match;
  `_checkMembers` gives distinct members, zero nets on empty slots and |net| ≤ u64. `count` comes from the statement
  and is proven by the AIR.
- **`AlreadyProven` ordering:** it comes after scope and parse and before the plan, signature and STARK. Cheap,
  correct, and the record is written only after every check passed. Front-running a valid submission changes only
  the `submitter` field of the event.
- **Who can stage/prove:** anyone. Staging is keyed by `msg.sender`, and proving needs the operator's netproof
  signature, so a third party can only submit a statement the operator already stood behind.

## What the concurrent change (new parameters + member co-signatures over C) must preserve

1. **The co-signature must bind the member addresses, not just C** (H-1). Sign at least
   `"SETOFF/v1/netcosign" | verifier address | chainId | H(statement) | C | members[4] (ordered) | imageId`.
   Use a prefix distinct from `SETOFF/v1/cosign` (the court's), so no existing signature can be replayed as one.
   Better still, bind members inside C (H-1 fix 1).
2. The required signer set must be deterministic from the proven data (e.g. every non-zero `members[i]`, or every
   member with a non-zero net), never chosen by the submitter. Otherwise the first submitter with a subset wins
   `AlreadyProven`. Verify all co-signatures (pinned keys, as in the court) before writing `Record`. Store
   `keccak256(members, nets)` in it.
3. Keep FS order and completeness: any new prover message (extra OOD points, extra mask commitments, more FRI roots)
   is absorbed before the next challenge, with a canonicity check on every new field word. Bump the seed tag or add a
   parameter digest (I-5). Regenerate *every* constant at `NettingStark.sol:43-53` (`ROW_COMMIT_POINT` depends on
   `BLOCKS·BLOCK` and `ROUNDS`; `REM_SHIFT`/`OMEGA_REM` depend on `FRI_LAYERS`), and keep a test that recomputes them
   from `field.ts`.
4. Keep the degree budget: max constraint degree × (trace length − 1) − zerofier ≤ FRI bound − 1; the last-row
   boundary (degree 2) is the tightest. Keep `R` at full FRI degree and committed before z. Keep
   2·QUERIES + 2 ≤ random rows (I-6). Keep `2^AMOUNT_BITS > MAX_AMOUNT`, `SLOTS·MAX_AMOUNT ≪ p`, and `16·MAX + 15`
   injective packing.
5. Gas: keep `proveStaged` (≈ 5M verify + 12.6M storage read today) under the 30M tx cap. More queries raise both
   linearly (163 words per query). Consider SSTORE2 (L-4).
6. Recompute and re-state the security figures (L-1), and add the capacity cap (M-1) if `SLOTS`/`MEMBERS` change.


---

# Resolutions (29 Nov, NettingVerifierV2 and court v7)

The findings above are kept as they were written (audited revision `7051197`). Each one, and what was done:

| ID | Resolution | Where |
|---|---|---|
| H-1 | **Fixed (fix 2, through the co-signature, not the AIR).** Every listed member signs `cosign2 = "SETOFF/v1/cosign2" \| court v7 \| H(statement) \| C \| members[4] \| imageId` (a prefix and a length, 213 bytes, distinct from the court's 68-byte `cosign`), with `members` the opening's trading members in opening order. `NettingVerifierV2` requires that signature from every non-zero `members[i]` (the same list the STARK and the plan use, so the signer set follows from the proven data), checks them all with `pqcVerify` against pinned keys before writing the record, and stores the member list and `keccak256(members, nets)`. A relabelled or substituted list is a different message: refused unless the listed members signed it. `stark:check` now compares the proof's member slots with the opening's (v1 from the calldata, v2 from the record). Not done: binding the members inside `C` (fix 1), because the RISC Zero guest computes the same `C` and its image cannot be rebuilt in this change; the composition with the receipt (§3.12) is kept. | `521d05c`, `b59e29a`, `c3d2dcc`; Foundry `test_refusesRelabelledMembersEvenWithAValidStark` (vector `stark-relabel-v2.json`: same `C`, valid STARK, refused), `test_courtV7LocksAndClaims…` (relabelled cosign2 refused by court v7); TS `audit H-1` test; Python `test_relabelled_members_keep_a_valid_stark`; on chain: epoch 29 proven with three cosign2 over the opening's order, `0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146` |
| M-1 | **Fixed (v3, court v8, from epoch 35): the AIR now covers 8 trading members and 64 obligations**, and the cap that remains is a protocol rule. `NettingVerifierV3` / `NettingStarkV3` (`AIR_V3`: 64 obligation slots in 32 blocks, 8 member slots, 8192 × 60 trace, LDE 2^17, 9 FRI layers; v2's 80 queries and 26 bits) prove an epoch of up to 64 valid obligations between up to 8 trading members; the operator opens no larger epoch and relays no 65th obligation into one, and members refuse to co-sign past it (cosign3, §3.5). For count ≤ 16 the commitment is v2's 16-slot C (two-length commitment), so the RISC Zero guest's C still composes. On chain: epoch 35, 20 obligations, proven `0xbe0143f8951040bc3e717b2be293461211fa9e6afed3ff7046edb192dfc8aa8b`. Before (court v7): the cap of 4 members and 16 obligations was enforced by the same tools (`c5f644c`). | NettingStarkV3.sol, NettingVerifierV3.sol, `core/src/stark/air.ts`; Foundry `test_verifiesAProofAtFullCapacity` (64 obligations, 8 members), `test_refusesPastCapacityAndOtherShapes`, `test_smallEpochKeepsTheV2Commitment`; core `stark-v3.test.ts`; Python `V3`; PROTOCOL §3.13; LIMITS §3 |
| M-2 | **Fixed.** `NettingVerifierV2` takes the operator's ML-DSA-87 signature over the statement bytes (the one posted in the inbox) instead of a separate `netproof` message, so anyone holding the statement and the members' co-signatures can submit; the members' cosign2 bind `C`. The `netproof` message remains only as the operator's announcement of `C` (post kind 11), which members compare with their own before co-signing. Liveness, stated: a proof needs every listed member's cosign2 (one member withholding blocks that epoch's enforcement) and the operator's statement signature. Key rotation: still refused for the operator and the members (no re-pin in this version; a new verifier and court pair would be deployed), documented in LIMITS §3. | `b59e29a`, `c5f644c`; Foundry `test_needsTheOperatorsStatementSignature`; PROTOCOL §3.13 |
| L-1 | **Fixed.** `securityOf` states the FRI terms with the BCIKS20 slack (m = 100, 1.4928 bits per query), the QROM halving (Chiesa–Manohar–Spooner), and the Keccak-256 cap (128 classical, ≈ 85 against BHT). v1: 128 (130 uncapped) / ≈ 75.7 classical, 65 / ≈ 37.8 QROM. v2 (80 queries, 26 bits): 266 / ≈ 145.4 uncapped, **128 / 128** classical, **133 → 85 capped / ≈ 72.7** QROM. | `119293a`; test `v2 parameters: the security figures…`; evidence/stark-onchain.md "Security of the v2 parameters" |
| L-2 | **Fixed.** Court v7's constructor requires `verifier.court() == this` (`VerifierNamesAnotherCourt`), and the verifier's `operator()`, `chainId()` and `rollupId()` equal its own (`VerifierConfigMismatch`); the image ID is read from the verifier. | `1cf8639`; Foundry `test_courtV7ChecksItsVerifier`; deploy tx `0x982a6d0e9957eb397b3ea6cfa68bab12ae69f5efe3060f3a502dc0237fce8026` |
| L-3 | **Fixed in ProofProbeV2.** It refuses to call the verifier with less than 20M gas left (`NotEnoughGas`) and records the gas passed on (`ProveRefused(…, gasBefore)`); its NatSpec says a probe of a valid proof proves the statement. The evidence still accepts only `InvalidProof`. | `08aceaa`; Foundry `test_probeRefusesTooLittleGas`; on chain `0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332` (28,675,425 gas passed) |
| L-4 | **Fixed.** Proofs are staged as data contracts (code `0x00 ‖ words`, 767 words each; ≈ 7k gas per word instead of ≈ 23k; read back with `EXTCODECOPY`), `unstage(id)` forgets a botched upload, the record stores the uploader and staging id (`provenDetail`). Epoch 29: 93.6M gas of staging for a proof 2.2× larger than v1's 138.4M. | `b59e29a`; Foundry `test_proveStagedFromDataContracts`, `test_unstageLetsABotchedUploadBeRedone` |
| I-1 | **Documented, not changed.** The mask `R` still shares γ⁰ with column 0's z-quotient; `R` is committed before `z`, at full FRI degree, as the audit requires, and the argument is the audit's (list-bounded set of `z`). | here |
| I-2 | **Documented.** The binding of `C` is the lower of Poseidon's CICO level (≈ 128 bits, Starknet parameters) and the birthday bound on one 251-bit field element (2^125.5), so 125.5 bits classically (≈ 83.6 under BHT), not the FRI figure; it sets the stated classical figure. | here; evidence/stark-onchain.md; docs/SECURITY.md |
| I-3 | **Documented, not changed** (sound; trace columns are tested against degree 4096). | here |
| I-4 | **Fixed for v2.** `NettingStarkV2.verify` and the TypeScript `verify` refuse `count > 16`, `commitment ≥ p` and `|net| ≥ 2^128` before hashing, so the seed encoding is unique and `int256.min` no longer reverts. | `68e9c6c`, `119293a`; Foundry `test_rejectsWrongPublicInputs` |
| I-5 | **Fixed for v2.** Seed tag `SETOFF/v2/stark-netting` followed by keccak256 of the 13 fixed parameters (WIDTH, LOG_TRACE, LOG_BLOWUP, LOG_LDE, FRI_LAYERS, remainder size, queries, grinding bits, Poseidon rounds, AMOUNT_BITS, MAX_AMOUNT, SLOTS, MEMBERS), the same in TypeScript, Solidity and Python; every hard-coded constant of `NettingStarkV2.sol` is recomputed in a test. Query draws still allow duplicates (each draw is an independent test; the figures count draws). | `119293a`, `68e9c6c`, `ffc41e8`; test `v2 parameters: … the domain constants of NettingStarkV2.sol` |
| I-6 | **Kept**: 2·80 + 2 = 162 evaluations per column ≤ 1024 random rows; random rows from `randomBytes(48) mod p`; `R` uniform of full degree. The wording fix ("with s^1024 ≠ 1") applies to the v1 text. | `core/test/stark-air.test.ts` asserts the budget |

v1 (`NettingVerifier` `0x49e3…d4b1`, court v6, epochs 19–28) is deployed and immutable, so the findings stand for it;
its bytecode still matches `contracts/src/NettingVerifier.sol` and `NettingStark.sol`, which are kept unchanged.

## v3 (NettingVerifierV3 and court v8, from epoch 35): what carries over

Every resolution above holds for v3, re-checked against the larger AIR:

- **H-1**: fix 2 again, through cosign3 (`"SETOFF/v1/cosign3" | court v8 | H(statement) | C | members[8] | imageId`, 293
  bytes, a distinct tag and length). Fix 1 (the member list inside `C`) is still not taken: it would change the `C` the
  RISC Zero guest computes, and that guest's image is pinned on chain (`imageId` in every verifier). Foundry
  `test_refusesRelabelledMembersEvenWithAValidStark` on `stark-relabel-v3.json` (64 obligations, same `C`, a valid
  STARK, refused for the members' signatures).
- **M-2, L-2, L-3, L-4**: unchanged contracts logic (statement signature, court checks its verifier, ProofProbeV3 with a
  22M floor, data-contract staging with `unstage`; v3 proofs are 17,925 words in 24 data contracts).
- **L-1**: the figures do not depend on the trace length (same rate, queries and grinding): 128 / 128 classical after
  the Keccak-256 cap, 85 / ≈ 72.7 for the quantum heuristic (classical halved). The commit-phase list-decoding error at n = 2^17 stays below 2^−166.
- **I-4, I-5**: `count ≤ 64`, `C < p`, `|net| < 2^128` refused before hashing; seed tag `SETOFF/v3/stark-netting` and v3's
  parameter digest (60 columns, log trace 13, LDE 2^17, 9 layers, 64 slots, 8 members); every hard-coded constant of
  `NettingStarkV3.sol` recomputed in `core/test/stark-v3.test.ts`.
- **I-6 and the degree budget**: 162 evaluations per column ≤ 4096 random rows; transition quotients of degree
  2·8191 − 4095 = 12,287 and the last-row boundary 16,381, both < 16,384 (the FRI bound).
- **New in v3, the two-length commitment**: for `count ≤ 16` the AIR places `C` at block 7 and also requires the count
  to be complete at the end of block 7 (so every later slot is empty: counts are 0/1 per slot, no wrap); for
  `count > 16`, at block 31. The selector is a public input the verifier derives from the proven count, never the
  prover's choice. Tested: an obligation moved past the 16th slot with the 16-slot `C` claimed breaks the AIR
  (`stark-v3.test.ts`), the small vector refuses count 17 (TS, Solidity, Python).

## v4 (NettingVerifierV4 and court v9, from epoch 37): three hardenings and 120 queries

- **I-5, duplicate queries: fixed.** The 120 query positions are distinct: a position already drawn is redrawn from
  the next transcript word, in TypeScript (`drawQueries`), Solidity (`NettingStarkV4.verify`) and Python. The figures
  count 120 distinct positions.
- **I-6, ZK argument: made formal.** Trace and (H, R) leaves are `keccak256(salt ‖ values)` with a fresh 256-bit salt
  opened only at queried positions, so the commitments hide the unopened rows by the standard argument; the proof that
  the view is simulable (lemmas on the trace's random rows, H, the FRI mask and the salted commitments, with the
  statistical distance) is written out in [`stark-onchain.md`](stark-onchain.md), section v4. 2·120 + 2 = 242
  evaluations per column ≤ 4096 random rows.
- **Domain separation across deployments (new).** The seed carries `block.chainid` and the verifier's own address
  (`address(this)` in the library), so a proof verifies at one address on one chain; Foundry
  `test_aProofIsForOneDeploymentOnly`.
- **L-1, the figures.** 120 queries, 26 bits: 386 / ≈ 205 classically, capped by Keccak-256 at 128 and by the binding
  of `C` at 125.5 (I-2: a birthday search on one 251-bit field element, below Poseidon's ≈ 128-bit design level). Against
  a quantum adversary, a heuristic (the classical terms halved, 193 / ≈ 102.5), not a derived QROM bound, capped at ≈ 85
  by BHT on Keccak-256 and at ≈ 83.6 by the binding of `C` under BHT: overall ≈ 83.6, set by the commitment, not by FRI
  ([`docs/SECURITY.md`](../docs/SECURITY.md)).

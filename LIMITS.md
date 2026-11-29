# Limits

What Setoff does not do, or does only under an assumption. Each is a design choice for this version, not a hidden
bug.

1. **The operator reads every obligation.** It relays them and holds every epoch key. Confidentiality is against the
   public and against non-members, not against the operator.
2. **Nets are public.** The payment plan and the settlement transfers are on chain (post-trade transparency). Gross
   flows, counterparties and memos are not.
3. **The netting of the obligations every member attested to is verified on chain; inclusion and the debtors'
   signatures are not.** Which verifier proved which epoch (their `NettingProven` events; `npm run judge` lists them):
   `NettingVerifierV2` epochs 29, 31, 33, 34 (court v7); `NettingVerifierV3` epochs 35, 36 (court v8: 80 queries,
   unsalted leaves); `NettingVerifierV4` from epoch 37 (court v9, `0x5cc11767…2b2b`: 120 distinct queries, salted
   Merkle leaves, the verifier's chain id and address in the seed). Confidential epoch 37, 3 trading members, 18
   obligations: `0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2`; epoch 35 (V3), 20 obligations,
   `0xbe0143f8…aa8b`. **Epoch 38 is not proven** by any verifier: its members' cosign3 name court v8, which V4 refuses,
   so no proof was sent and its payments cannot be locked in court v9. **Capacity is not usage:** the v3/v4 AIR has 8
   member and 64 obligation slots (Foundry-tested at full capacity; the operator opens no larger epoch and members
   refuse to co-sign past it), but the largest epoch proven on chain so far has 5 trading members and 36 obligations
   (epoch 40, `0xd07ad708…5c60`). **Security figures:** 128 bits classically for v2, v3 and v4 (capped by Keccak-256's collision
   resistance). Against a quantum adversary we give a heuristic, not a derived QROM bound: the classical FRI terms
   halved, then capped by BHT on Keccak-256: ≈ 85 for v4 (≈ 102.5 before the cap), ≈ 73 for v2 and v3 (≈ 85 from the
   conjectured term). The binding of `C` is a separate cap: Poseidon (Starknet parameters) at its ≈ 128-bit design
   level. For at most 16 obligations the commitment is v2's, so the RISC Zero guest's `C` still composes; the member
   list is bound by every member's cosign3, not inside `C` (that would change the pinned guest's `C`). The rest of this
   item holds for v3 and v4 with cosign3 in place of cosign2. Epochs 29–34 (court v7, `NettingVerifierV2`
   `0xa1dda7ed…b733`): a statement is netting proven only with an honest-verifier zero-knowledge STARK (80 queries, 26
   bits) that the plan is the netting of the obligations committed by `C`, **every** listed member's ML-DSA-87 cosign2
   over `C` (recomputed by that member from the obligations it opened) and the member order, checked with `pqcVerify`,
   and the operator's statement signature (confidential epoch 29:
   `0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146`). Two kinds of refusal are on chain: a
   consistently committed false statement (nets forged by 1 uqor) signed by everyone, refused by V2 at the constraint
   check (`InvalidProof`, `0xa3681998…c332`), and a one-word tamper of epoch 37's v4 proof, refused by V4 at the first
   Merkle path (`0xfb7b003e…a40f`); no consistent false statement has been sent to V4. So what the chain shows is that
   the netting of the obligations every member attested to is correct. It does **not** show that the operator relayed
   every obligation it received or listed every trading member (§5; an omitted member co-signs nothing and sees the
   mismatch from its own replay), nor the debtors' signatures on the obligations (members check them; the RISC Zero
   receipt below binds `C` to `obligationsHash` off chain, for epoch 19 only and without the debtors' signatures).
   Liveness: one member withholding its co-signature blocks that epoch's enforcement in its court. Capacity under v2:
   at most 16 obligations and 4 trading members per epoch. Rotating a member's or the operator's ML-DSA-87 key is
   refused by every deployed court and verifier (`KeyChanged`); the re-pin is recorded in MemberKeys (§16), which none
   of them reads. Earlier, under v1 (epochs 19–28):
   **The netting is verified on chain by a STARK; the link to the signed obligations is shown off chain.**
   `qledger-v1` fraud proofs cover the ledger only. Netting is checked by every member before it co-signs and by the
   watchtowers; a statement nobody co-signed has no effect in the court. Two STARKs add to that, both hash-based (no
   Groth16, no pairing, no elliptic curve). On chain so far: confidential epoch 19
   (`0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016`), demo epoch 20, demo epoch 24 and every epoch the
   daemon ran from 25 to 28; a tampered proof was refused by the STARK itself (`InvalidProof`, recorded by `ProofProbe`, `0x66e9ddf6…1b4a`), and court v6
   refuses `lock` and `claim` on an unproven statement.
   - **On chain** (`docs/PROTOCOL.md` §3.13, [`evidence/stark-onchain.md`](evidence/stark-onchain.md)): `NettingVerifier`
     on the EVM lane verifies an honest-verifier zero-knowledge STARK that the statement's plan is the netting of `count` obligations
     between distinct listed members with amounts in range, committed by a salted Poseidon commitment `C`, and checks
     the operator's ML-DSA-87 signature over (statement, `C`, RISC Zero image). Court v6 (`0x0c5cd829…8e26`, from
     epoch 25) reads `NettingVerifier.proven` in `lock` and `claim` and reverts `NettingNotProven` otherwise; courts
     v2–v5 (epochs 1–24) predate the rule. The AIR covers at most 4
     trading members and 16 obligations; its soundness is conjectured (130 bits, ethSTARK conjecture; about 76 bits proven; against a quantum adversary
     ≈ 65 / ≈ 38 as a heuristic, the classical figures halved), and the verifier is our own code, not audited.
   - **Off chain, for epoch 19 only** (§3.12, [`evidence/stark-netting.md`](evidence/stark-netting.md)): a RISC Zero
     succinct receipt ([`evidence/stark/epoch-19-nosig.json`](evidence/stark/epoch-19-nosig.json), 223 KB) that the
     same plan nets well-formed obligations folding to `obligationsHash` and that `C`, the commitment `NettingVerifier`
     proved, commits to them. That receipt was made **without** the debtors' keys, so it does not re-check their
     ML-DSA-87 signatures (the guest can, at ≈ 19× the proving time; not yet done). Other epochs have no receipt. It is
     checked by the CLI and the browser, not by the chain (verifying it raw in Solidity is estimated at
     4·10^8–8·10^8 gas, about a whole block). The receipt names guest image `f11b9e32…`, our local build, which every
     deployed verifier pins (`prover/ONCHAIN_IMAGE_ID`); `prover/IMAGE_ID` (`2c29daa6…`) is the later reproducible Docker
     build of the same guest (`prover/reproduce-image-id.sh`), which no deployed verifier pins.

   **Proven on chain:** that *some* at most 16 well-formed obligations (between distinct listed members, amounts in
   range), committed to by `C`, net to the public plan, bound to this statement, plus the operator's signature over
   `C`. **Not proven on chain:** that those are the real, debtor-signed obligations behind `obligationsHash` (the AIR
   does not compute SHA-256 or ML-DSA-87). That link is the operator's ML-DSA-87 signature over `C` (a wrong `C` is a
   signed, attributable lie) and every member's recomputation of `C`, plus, for epoch 19, the RISC Zero receipt; and
   validity rules outside
   arithmetic (signatures, `(debtor, seq)` freshness, the epoch's gross cap). Neither proof shows that the operator
   included every obligation it was given (§5), nor that the proven obligations are the bytes inside the inbox's sealed
   posts (the epoch key is not on chain): members still check both, and only
   members (who hold the epoch key, hence the salt) can recompute `C`. The daemon proved every epoch 25–28 right after the
   co-signatures (about 2 minutes and 55 QOR of relayer gas each); if a proof fails, that epoch's payments cannot be
   locked or claimed in the court, and the cycle goes on (from epoch 29 on, epochs 30, 32 and 38 have no proof: 32 has
   no statement, 30 and 38 lack co-signatures the verifier accepts). Equivocation slashing does not depend on the proof.
4. **The court trusts a quorum of watchtowers for payment attestations.** An EVM contract cannot read the rollup's
   ledger, so a claim is cancelled with ML-DSA-87 attestations from `quorum` distinct watchtowers that the payment is in
   a finalized batch. Courts v5 and v6 have three watchtower keys and a quorum of two (v3–v4: two of two): a single dishonest key cannot
   cancel a valid claim (shown on chain: `QuorumNotMet`), but two colluding ones could. (The first court, v2, trusted
   one.) **Every watchtower, like every other role in this testnet deployment, is run by us on one machine.** Court
   v6's set is `watchtower-3` (`qor1hy8yxz6e…eldr`) and `watchtower-4` (`qor1l9mfl5mq…w86h`), which have their **own
   seeds**, not derived from the shared one, and `watchtower` (shared testnet seed, `ops/src/keys.ts`): every 2-of-3
   quorum includes at least one independently seeded key. (Court v5's set was `watchtower`, `watchtower-2`, both from
   the shared seed, and `watchtower-3`; [evidence](evidence/watchtower-3.md).) Separate seeds on one machine still
   demonstrate the mechanism, not independence. Real independence means separate operators with their own seeds; a
   role takes its own seed from `~/.config/setoff/<role>.mnemonic` with no other change. Anyone can still check every
   watchtower verdict without a key (`npm run verify`). One watchtower runs off our machine: `watchtower-ci`, on
   GitHub's runners every 30 minutes with its own seed (an Actions secret), challenges a wrong batch and alerts on an
   equivocation with its own key; it has no epoch key and no seat in any court's quorum, so the attestation quorum above
   is unchanged ([evidence](evidence/watchtower-ci.md)).
5. **Censorship of obligations.** The operator could refuse to relay an obligation. The debtor and creditor both know
   it is missing and can refuse to co-sign, but the protocol cannot force its inclusion. (Direct posting by members is
   possible on a based rollup but would reveal the poster.)
6. **Margin bounds the default.** A creditor recovers at most the debtor's margin.
7. **Relayer-funded margin in the demo.** Members are coin-type-118 accounts that do not send EVM transactions, so the
   demo's margins were funded by the relayer on their behalf (`depositMargin(member)`). Withdrawals still require the
   member's ML-DSA-87 signature.
8. **Who caught the forged batch.** In fraud drill 1 an outside watcher challenged in the next block, before ours; we
   record it as it happened.
9. **One operator, a standby submitter, four watchtowers (two in courts v3–v4, three in v5 and v6), testnet parameters.** A bonded standby keeps batches moving when
   the operator is down ([`evidence/failover.md`](evidence/failover.md)), but its batches are not anchored: the RDK takes
   anchors only from the rollup creator. Challenge window 3,600 s (the mainnet default is 7
   days); dispute window 4,200 s; no operator failover.
10. **Epoch keys are kept by the operator** in a local file (`~/.config/setoff/<rollup>.epoch-keys.json`), not in an
    HSM. Since 28 Nov each key at rest is sealed to the operator's own ML-KEM-1024 key (one QoreSeal envelope per
    epoch), so the file alone opens nothing; whoever holds the operator's seed still does.
11. **Testnet only.** The EVM precompiles are active on `qorechain-diana` only.
12. **Payment timing against the dispute window.** The dispute window (4,200 s) leaves 600 s after the rollup's
    3,600 s challenge window for a debtor's batch to be submitted, the watchtowers to attest and the disproof to land.
    The operator submits batches; a debtor should pay well before `settleBy`. (Red-team M9.)
13. **One transfer per payment.** A payment is attested only when one `qledger-v1` transfer from the debtor's account
    to the creditor's covers it; a debtor who pays in pieces can lose margin to a claim. (Red-team M10.)
14. **Bond withdrawal is not tied to epochs.** The operator's bond can leave after `withdrawalDelay` while an epoch
    is open; members should not trade while `pendingBondWithdrawal` is set. (Red-team L12.)
15. **Claims on paid payments are public to open.** Statements and co-signatures are public, so anyone can open a
    claim on a paid payment, which the debtor must disprove; the claim deadline bounds when. (Red-team L16.)
16. **Key re-pinning is recorded, not yet enforced by a deployed court.** Courts v4 to v9 and NettingVerifiers V1 to V4
    pin each key on first use and refuse a rotated one (`KeyChanged`). Since 29 Nov, [`MemberKeys`](contracts/src/MemberKeys.sol)
    (docs/PROTOCOL.md §3.14) re-pins an account per court after `MsgRotatePQCKey`: the old key signs
    `SETOFF/v1/rotate | court | account | oldKeyHash | newKeyHash | effectiveEpoch` (`pqcVerify`) and the new key must be
    the account's registry key with possession proven (`pqcKeyStatus`); shown on chain with a throwaway account
    ([`evidence/key-rotation.md`](evidence/key-rotation.md)). What remains: (a) the deployed contracts are immutable and
    keep their own pins, so a member that rotates still cannot act in any deployed court (v4 to v9) until a court that reads
    `MemberKeys.keyHashFor` / `verifyAt` is deployed (`npm run judge` checks that neither the live court's code nor its
    verifier's holds MemberKeys' address); (b) a LOST old key cannot be re-pinned (no recovery path: the
    account moves to a new court); (c) the epoch floor is only as fresh as the last `noteEpoch` call (anyone may make
    it; the daemon does not yet), though a statement proven before a rotation keeps the old key regardless; (d) at most
    32 rotations per (court, account).
17. **Demo epochs are readable by anyone, on purpose.** The observer's seal seed is published so that judges can open
    the demo epochs (2–6, 8, every even epoch from 10, and 17, the court v5 equivocation drill). Confidential epochs (1,
    7, 9 and every other odd epoch from 11, opened with `OBSERVERS=`) leave it out and stay private to their members and the watchtowers
    ([`evidence/confidential-epoch.md`](evidence/confidential-epoch.md)). **Epoch 9 was opened as confidential but is not any more:**
    the first version of the operations daemon logged its obligations in `evidence/operations.jsonl` and drew amounts
    from a public seeded generator, so they could be rebuilt from the code. The log now keeps only counts and the net
    plan for confidential epochs (the line was redacted, but it remains in the git history), and amounts come from
    `crypto.randomBytes`. The current number of demo and confidential epochs, read from the chain, is in
    [`EVIDENCE.md`](EVIDENCE.md#counts).

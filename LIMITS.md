# Limits

What Setoff does not do, or does only under an assumption. Each is a design choice for this version, not a hidden
bug.

1. **The operator reads every obligation** (it computes the proof and holds every epoch key);
   <!-- n:posting.text -->since epoch 52 each debtor posts its own obligation (1063 of 1063 proven obligations posted by their own debtor, read from each sealed post's poster)<!-- /n -->, and members co-sign only a statement that includes every obligation they sent or received.
   Confidentiality is against the public and against non-members, not against the operator.
2. **Nets are public.** The payment plan and the settlement transfers are on chain (post-trade transparency). Gross
   flows, counterparties and memos are not.
3. **The netting, and since epoch 43 the debtors' approval, are verified on chain; inclusion is not.**
   Live (court v11, `NettingVerifierV6` `0x1b0d35e5…e560`, from epoch 55; [docs/V6-DESIGN.md](docs/V6-DESIGN.md)): a
   statement is netting proven only with an honest-verifier zero-knowledge STARK (V5's transcript: 120 distinct queries,
   26 bits, salted leaves, the deployment in the seed) that the plan is the netting of the 64 slots committed by `C` (two
   field elements) **and** that each member slot's obligations as debtor are exactly the ones absorbed into its public
   debt-set root `R_m`; **every** listed member's ML-DSA-87 cosign6 over `C` and all eight roots (one signature per
   member, `pqcVerify` under `MemberKeys`), each member having computed its own root from its own outbox (the
   obligations it signed); and the operator's statement signature. Court v11 (ClearingCourtV10's bytecode) refuses
   `lock` and `claim` otherwise. Epoch 55's `proveStaged`: `0xf8ddb876…9836` (25.3M gas, real `pqcVerify`); demo epoch
   56's (27 obligations): `0x0b20aacc…0040`.
   - **What V6 no longer reveals:** the proof names no debtor: no obligation slot's debtor and no per-member count is
     in the proof, its calldata or its events (no `LeafAttested`, no per-slot input). **What still leaks:** each sealed post's poster, since
     debtors post their own obligations (§5): the inbox still shows which members owe in an epoch and how many
     obligations each posted (not to whom, not how much); hiding that needs posts that do not name their debtor. Also
     public, as before: members, nets, total count, the plan, `C` and the roots (pseudorandom), who co-signed.
   - **What V6 gives up against V5:** the debtor's approval is one signature per member at epoch close (its cosign6
     over its own root), not a creation-time signature per obligation checked on chain (each obligation's own v2
     signature still exists and every member's replay checks it). The roots bind obligation values (amount, debtor,
     creditor), not identities: members compare their outbox with the inbox by the signed bytes (so by `(debtor, seq)`)
     before signing; the roots protect debtors only, a creditor still relies on checking `C` against the inbox; the
     roots of unused slots are prover-chosen. The V6 AIR was reviewed internally on 30 Nov (no critical or high
     finding), not externally.
   - **Refusals on chain (V6),** reasons in RevertProbe's `CallRefused` events: court v11's lock of epoch 55 before the
     proof (`0x269e83d4…02d5`, `NettingNotProven`); epoch 55's staged proof with two members' debt-set roots swapped and
     every member co-signing the swapped set (`0x0f8bdf72…ba9c`, `InvalidProof`: the STARK refuses a slot moved to
     another member's set).
   Court v10, `NettingVerifierV5` `0x9bf73f42…d1b9`, epochs 43–54: a statement was netting proven only with an
   honest-verifier zero-knowledge STARK (120 distinct queries, 26 bits, salted Merkle leaves, the verifier's chain id
   and address in the seed) that the plan is the netting of the obligations committed by `C` and that each obligation
   slot has the public leaf `L` and debtor it claims; **every active slot's debtor ML-DSA-87 signature over its `L`**
   (the v2 obligation's own signature, PROTOCOL §3.2), checked with `pqcVerify` by `DebtorSignatures` before the proof;
   **every** listed member's cosign3 over `C` and the member order; and the operator's statement signature. Every key is
   the one `MemberKeys` assigns the account for the epoch (§16). Court v10 refuses `lock` and `claim` otherwise. So the
   chain shows that the netting of the obligations, each signed by its debtor and attested by every member, is correct.
   Epochs 37–42 (court v9, `NettingVerifierV4`) had the same checks without the debtors' signatures.
   - **What V5 revealed beyond V4 (epochs 43–54):** each obligation slot's debtor (so how many obligations each member
     owed in the epoch; not to whom, not how much) and its leaf, which is hiding without the epoch key.
   - **Which epochs** (`NettingProven` events; `npm run judge` lists them): from epoch 29, every epoch except **30**
     (two of its three co-signatures are the pre-v2 form, which V2 refuses), **32** (no statement) and **38** (its
     cosign3 name court v8, which V4 refuses); no proof was sent for those, and their payments cannot be locked or
     claimed. Before: epochs 19, 20 and 24–28 under v1, where the link from `C` to the obligations rested on the
     operator's signature, not the members'; 21–23 not proven; 1–18 predate the proof
     ([History](docs/HISTORY.md#netting-verifiers-v1-to-v4-and-courts-v6-to-v9)).
   - **Refusals on chain, with their reasons (V5).** Court v10's refusal of epoch 43's lock before the proof, a forged
     debtor signature, the staged proof without the debtors' signatures, and member-f's rotated-out key (by the verifier
     and by the court) were sent through `RevertProbe`, whose `CallRefused` event carries the revert data:
     `NettingNotProven` (`0x66b2b5b2…4ada`), `BadDebtorSignature` (`0x90b6ca90…b8d0`, `0x3a55404f…430b`),
     `MissingDebtorSignature` (`0x880ce88c…8a51`), `BadCosignature` (`0x424f8534…32ef`).
   - **Refusals on chain (V4 and earlier).** A forged proof with every commitment consistent (all 1,320 Merkle paths open; nets moved by
     1 uqor), signed by the operator and the members: `0x4ffb21ec5d028660d6903801db90a11462b7edb6553ebb2c5fb57c61f1f920c9`.
     The chain records `InvalidProof` (ProofProbeV4's event); that it fails at the out-of-domain check is what the
     TypeScript and Python verifiers find on the same calldata. A one-word tamper of epoch 37's proof, refused at the
     first Merkle path (`0xfb7b003e…a40f`). The same consistent attack on V2: `0xa3681998…c332`. Court refusals of a
     `lock` before the proof (`0xa67f7a17…e292`, `0x9c05fbca…4345` and the earlier ones) are reverted transactions with
     **no revert data on chain**; `NettingNotProven` is what an `eth_call` replay at the block before returns
     ([command](evidence/stark-onchain.md#replaying-a-refused-lock); `npm run proof:check` replays each).
   - **Capacity is not usage.** The AIR has 8 member and 64 obligation slots (Foundry-tested at full capacity; the
     operator opens no larger epoch and members refuse to co-sign past it); on chain so far, at most <!-- n:members.max -->6<!-- /n --> trading
     members (epochs <!-- n:members.maxEpochs -->43–44, 51–125<!-- /n -->), and 36 obligations in demo epoch 40 (`0xd07ad708…5c60`). For at most 16 obligations the commitment is v2's, so the
     RISC Zero guest's `C` still composes; the member list is bound by every member's cosign3 (V6: cosign6), not inside `C`.
   - **Security (V6, live):** 128 bits classically: min(FRI ≈ 205, Keccak-256 128, the two-element Poseidon `C` and
     roots ≈ 128, the permutation's design level: a tie, not a margin); 85 bits against a quantum adversary as a
     heuristic, not a derived QROM bound: min(FRI halved ≈ 102.5, Keccak-256 under BHT ≈ 85). V5's epochs (43–54): ≈ 125.5
     and ≈ 83.6, set by the one-element `C`. The derivation, for every version, is in
     [`docs/SECURITY.md`](docs/SECURITY.md). The verifier is our code, reviewed internally
     ([audit](evidence/stark-audit.md); the V6 AIR on 30 Nov), not externally audited.
   - **Not shown on chain:** that the proven obligations are all of the epoch's. Since epoch
     <!-- n:posting.since -->52<!-- /n --> each debtor posts its own from its own account, and for V5's epochs `npm run judge` checks with no key that
     every proven slot's debtor posted a sealed obligation of that epoch before the statement (V6's proofs name no slot's debtor); which post holds which
     leaf needs the epoch key, so it is the members who check that the statement includes every obligation they sent
     or received, and refuse to co-sign otherwise (§5). Nor that the operator listed every trading member (§5; an
     omitted member co-signs nothing and sees the mismatch from its own replay); the validity rules outside
     arithmetic (`(debtor, seq)` freshness, the epoch's gross cap, scope): members check them (a debtor's signature
     covers them through `L`); nor that the proven obligations are the bytes inside the sealed posts (the epoch key is
     not on chain). Before epoch 43 the debtors' signatures were checked by members only.
   - **Off chain, for epochs 29 and 19 only** (§3.12, [`evidence/stark-netting.md`](evidence/stark-netting.md)): a
     RISC Zero succinct receipt of confidential epoch 29 ([`evidence/stark/epoch-29.json`](evidence/stark/epoch-29.json),
     223 KB) that the plan `NettingVerifierV2` proved nets 6 obligations each signed with ML-DSA-87 by its debtor's
     registered key (checked inside the guest), well formed, folding to `obligationsHash`, and that `C` commits to them;
     and an earlier receipt of epoch 19 ([`evidence/stark/epoch-19-nosig.json`](evidence/stark/epoch-19-nosig.json))
     made **without** the debtors' keys, which does not re-check their signatures. Other epochs have no receipt; both
     cover v1 obligations only (no V5 epoch); both are off-chain verified (CLI and browser), not by the chain (verifying
     them raw in Solidity is estimated at 4·10^8–8·10^8 gas). Epoch 29's names `prover/IMAGE_ID` (`2c29daa6…`), the
     reproducible Docker build (`prover/reproduce-image-id.sh`), which no deployed verifier pins; epoch 19's names
     `f11b9e32…`, the earlier local build that every deployed verifier pins (`prover/ONCHAIN_IMAGE_ID`).
   - **Liveness and keys.** One member (or, in V5, one debtor) withholding its signature blocks that epoch's
     enforcement in its court. Courts v10 to v12 (V5 to V7) accept a key rotated through MemberKeys from its effective epoch (§16);
     courts v4 to v9 and verifiers V1 to V4 refuse a rotated key (`KeyChanged`). Equivocation slashing does not depend
     on the proof. Courts v10 to v12 lock a payment whatever the debtor's margin (a claim pays at most what is there, §6).
4. **The court trusts a quorum of watchtowers for payment attestations.** An EVM contract cannot read the rollup's
   ledger, so a claim is cancelled with ML-DSA-87 attestations from `quorum` distinct watchtowers that the payment is in
   a finalized batch. Courts v6, v7, v8 and v9 each hold the same three watchtower keys with a quorum of two (read from
   each court's `watchtowers()` and `quorum()` on chain): `watchtower-3` (`qor1hy8yxz6e…eldr`) and `watchtower-4`
   (`qor1l9mfl5mq…w86h`), which have their **own seeds**, not derived from the shared one, and `watchtower` (shared
   testnet seed, `ops/src/keys.ts`). A single dishonest key cannot cancel a valid claim (shown on chain:
   `QuorumNotMet`), but two colluding ones could; every 2-of-3 quorum includes at least one independently seeded key.
   Earlier sets (v2: one; v3–v4: two of two; v5: `watchtower`, `watchtower-2`, `watchtower-3`):
   [History](docs/HISTORY.md#watchtower-sets-court-by-court). **Every watchtower, like every other role in this testnet
   deployment, is run by us on one machine**, so separate seeds demonstrate the mechanism, not independence. Real
   independence means separate operators; a role takes its own seed from `~/.config/setoff/<role>.mnemonic` with no
   other change. Anyone can still check every watchtower verdict without a key (`npm run verify`). One watchtower runs
   off our machine: `watchtower-ci`, on GitHub's runners every 30 minutes with its own seed (a GitHub Actions secret;
   a local copy also stays on our machine, where it was generated, so its key is not independent of us),
   challenges a wrong batch and alerts on an equivocation with its own key; it has no epoch key. Courts v2 to v9 give
   it no seat; **courts v10 to v12 seat it** as their fourth watchtower (with `watchtower-3`, `watchtower-4` and `watchtower`,
   quorum 2), so an attestation quorum can include a key that signs from GitHub's machines; it does not attest
   payments yet, and its seed's local copy means its key is not independent of us ([evidence](evidence/watchtower-ci.md)).
   Court v10's one disproof on chain (epoch 47, [evidence](evidence/court-v10.md)) used `watchtower-3` and
   `watchtower-4`: two of our own keys on one machine.
   The trading members have their own seeds too: member-d, -e, -f since their enrolment, member-a, -b, -c since epoch
   44 (until epoch 43 they derived from the operator's shared seed); all still run on our machine. The daemon's
   epochs trade among all six (<!-- n:members.latest -->6<!-- /n --> trading members in every epoch since
   <!-- n:members.since -->51<!-- /n -->, read from the openings).
5. **Censorship of obligations.** Since epoch <!-- n:posting.since -->52<!-- /n --> each debtor posts its own sealed obligation from its
   own account, so the operator relays none and cannot drop one unseen: every member's replay reads every sealed post
   of the epoch, and a member co-signs only the statement (and the commitment C) it recomputes from all of them. A
   statement that leaves one out gets no co-signature and is never enforceable: the operator can still stall an epoch
   (not open it, not publish a statement, publish it before a late post), not hide an omission. Before that epoch the
   operator relayed every obligation and could have refused one; its debtor and creditor would have seen it missing
   and refused to co-sign. The poster of a sealed post shows that a member owes in the epoch and how many
   obligations it posted, not to whom or how much. V5's public inputs showed the same for its epochs; V6's proof does
   not, so since epoch 55 the posters are what shows it (§3).
6. **Margin bounds the default.** A creditor recovers at most the debtor's margin.
7. **Relayer-funded margin in the demo.** Members are coin-type-118 accounts that do not send EVM transactions, so the
   demo's margins were funded by the relayer on their behalf (`depositMargin(member)`). Withdrawals still require the
   member's ML-DSA-87 signature. A lock counts against the margin until its claim window (24 h) closes and someone
   calls `release`; each daemon cycle releases the expired ones and, before locking, tops a debtor's margin up (from
   the relayer) to what is locked plus what it is about to lock (`npm run court -- cover`).
8. **Who caught the forged batch.** Every forged batch was one of our drills, and not every race was ours. The full
   record, generated from the chain by `npm run races`: <!-- n:races.summary -->not every forged batch is ours; our watchers won 8 of 14, other watchers 6; since the gas-price ordering fix ours won 7 of 9<!-- /n -->
   ([every race](evidence/fleet-races.md)).
9. **One operator, a standby submitter, five watchtowers, testnet parameters.** On our machine: `watchtower`,
   `watchtower-2`, `watchtower-3` and `watchtower-4`, of which courts v6 to v11 seat `watchtower-3`, `watchtower-4` and
   `watchtower` (§4); on GitHub's runners: `watchtower-ci`, the fourth seat of courts v10 to v12. A bonded standby keeps batches moving when the
   operator is down ([`evidence/failover.md`](evidence/failover.md)), but its batches are not anchored: the RDK takes
   anchors only from the rollup creator. Challenge window 3,600 s (the mainnet default is 7 days); dispute window
   4,200 s. Failover covers batch submission only (the standby drill above): nothing stands in for the operator's other
   duties, since only the operator anchors, opens an epoch, holds its key, signs its statement and proves its netting
   (the verifier checks the operator's signature), so while it is down no new epoch clears.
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
    claim on a paid payment, which the debtor must disprove; the claim deadline bounds when. (Red-team L16.) On court
    v10 (the bytecode court v11 runs) this ran once (epoch 47): the disproof landed 11 minutes before the claim's `unlockAt`. A disproof is still
    accepted after `unlockAt` while the claim is open, but anyone may `execute` it first; the watchtowers do not yet
    watch for claims and disprove on their own: the disproof was sent by our drill script
    ([evidence](evidence/court-v10.md)).
16. **Key rotation is enforced by courts v10 to v12 and NettingVerifiers V5 to V7 only.** They judge every signature by
    `MemberKeys.keyHashFor(court, account, epoch, provenAt)` (verifyAt for the verifiers' checks; each court is its own
    scope, and court v11 enrolled every key on first use, after member-f's rotation): member-f rotated its key on
    QoreChain and in MemberKeys from epoch 44, epoch 44 was proven with its new key, and its old key was refused by both
    ([`evidence/key-rotation.md`](evidence/key-rotation.md)). A key the registry no longer returns, needed for an
    earlier epoch's signatures, must be stored with `DebtorSignatures.rememberKey` (done for member-f's), else the court
    refuses it (`KeyChanged`). Courts v4 to v9 and NettingVerifiers V1 to V4
    pin each key on first use and refuse a rotated one (`KeyChanged`). Since 29 Nov, [`MemberKeys`](contracts/src/MemberKeys.sol)
    (docs/PROTOCOL.md §3.14) re-pins an account per court after `MsgRotatePQCKey`: the old key signs
    `SETOFF/v1/rotate | court | account | oldKeyHash | newKeyHash | effectiveEpoch` (`pqcVerify`) and the new key must be
    the account's registry key with possession proven (`pqcKeyStatus`); shown on chain with a throwaway account
    ([`evidence/key-rotation.md`](evidence/key-rotation.md)). What remains: (a) courts v4 to v9 are immutable and keep
    their own pins, so a member that rotates cannot act in them (courts v10 to v12 read MemberKeys; `npm run judge` checks that
    the live court's and its verifier's code hold MemberKeys' address); (b) a LOST old key cannot be re-pinned (no recovery path: the
    account moves to a new court); (c) the epoch floor is only as fresh as the last `noteEpoch` call (anyone may make
    it; NettingVerifiers V5 and V6 call it for every epoch they prove), though a statement proven before a rotation keeps the old key regardless; (d) at most
    32 rotations per (court, account).
17. **Demo epochs are readable by anyone, on purpose.** What makes an epoch a demo epoch is its opening: a **demo**
    epoch seals its epoch key to the observer as well as to the members and watchtowers, and the observer's seal seed
    is published, so anyone can open it; a **confidential** epoch is opened with `OBSERVERS=` (no observer) and stays
    private to its members and the watchtowers ([`evidence/confidential-epoch.md`](evidence/confidential-epoch.md)).
    Read from the chain (`npm run judge` and `npm run docs:numbers` classify every opening by whether the published key
    opens it): <!-- n:epochs.demo -->67<!-- /n --> demo epochs (<!-- n:epochs.demoRanges -->2–6, 8, 10, 12, 14, 16–18, 20, 22, 24, 26, 28, 30, 32–36, 38, 40, 42, 46–48, 50, 52, 54, 56, 58, 60, 62, 64, 66, 68, 70, 72, 74, 76, 78, 80, 82, 84, 86, 88, 90, 92, 94, 96, 98, 100, 102, 104, 106, 108, 110, 112, 114, 116, 118, 120, 122, 124<!-- /n -->) and
    <!-- n:epochs.confidential -->58<!-- /n --> confidential (<!-- n:epochs.confidentialRanges -->1, 7, 9, 11, 13, 15, 19, 21, 23, 25, 27, 29, 31, 37, 39, 41, 43–45, 49, 51, 53, 55, 57, 59, 61, 63, 65, 67, 69, 71, 73, 75, 77, 79, 81, 83, 85, 87, 89, 91, 93, 95, 97, 99, 101, 103, 105, 107, 109, 111, 113, 115, 117, 119, 121, 123, 125<!-- /n -->). The daemon opens
    the odd-numbered epochs it runs as confidential and the even ones as demo; an epoch opened by hand chose per run
    (so the lists above, not the parity, are the record: 17, the court v5 equivocation drill, 33 and 35 are odd and
    demo). **Epoch 9 is confidential on chain (the published key does not open it), but its obligations are public
    anyway:**
    the first version of the operations daemon logged its obligations in `evidence/operations.jsonl` and drew amounts
    from a public seeded generator, so they could be rebuilt from the code. The log now keeps only counts and the net
    plan for confidential epochs (the line was redacted, but it remains in the git history), and amounts come from
    `crypto.randomBytes`.
18. **Sealed posts were not padded before epoch 14.** From epoch 14 every sealed obligation's plaintext is padded with
    zeros to 5,120 bytes, so every sealed post has one size (5,223 bytes on chain) and its size says nothing about the
    memo. Epochs 1 to 13 were sealed unpadded, so their post sizes follow each memo's length: the sealed obligation
    `3EEB1806…B5C3` (epoch 1) is a 4,850-byte post, and epochs 12 and 13 range from 4,841 to
    4,898 bytes ([`evidence/confidential-epoch.md`](evidence/confidential-epoch.md#padding-one-size-for-every-sealed-obligation-from-epoch-14)).
    Those sizes stay on chain.
19. **Watcher bonds: slashable, but every bond so far is ours, and rule (b) trusts the creator's anchor.**
    [`WatchtowerBond`](contracts/src/WatchtowerBond.sol) is open to any account with a registered ML-DSA-87 key, and
    one equivocating throwaway watcher was slashed on chain ([`evidence/watchtower-bonds.md`](evidence/watchtower-bonds.md)).
    What it does not give: (a) **independent people.** The bonded watchers are watchtower-3, watchtower-4 and
    watchtower-ci, all run by our team: their seeds are on our machine, and watchtower-ci's is also a GitHub secret. A
    bond stops a key from signing two verdicts for free. It does not make our watchers different people. Anyone can
    now bond their own with `npm run join` ([WATCHTOWER.md](WATCHTOWER.md)), with a key generated on their machine.
    None has so far: the only bond made that way is `team-test-1`, our own test, declared in the deployments file.
    The chain shows that a watcher's address is not one we declare and that it bonded and attested from that
    address. It cannot show that the person behind it is not one of us. (b) **Rule (b)
    makes the creator's anchor the reference.** For setoff-1 the creator is our operator, and an anchor is signed when a
    batch is submitted, before its challenge window ends. A watcher that rightly says "wrong" to a fraudulent root the
    creator anchored can be slashed under (b), and one that says "honest" to it cannot be. A fraudulent batch is
    answered on the RDK with a fraud proof (`MsgChallengeBatch`), and the EVM cannot read that outcome. Rule (a),
    equivocation, needs no reference. (c) **Our watchers' bonds go through our relayer.** Our native watchers (coin type
    118 keys) cannot sign an EVM transaction for their own address, so the watcher's `MsgSend` pays the relayer, which
    then calls `bond`. Between the two transactions the relayer holds the funds. A watcher made by `npm run join` is
    eth-native: it opens its own EVM window (hybrid-signed, scoped to `WatchtowerBond`) and calls `bond` and `attest`
    itself, with no relayer. (d) **Not shown on chain:** unbonding, withdrawal to a native watcher's address, and a rule-(b) slash.
    These are Foundry-tested only. (e) **Relaying.** watchtower-ci's inbox attestations reach the contract when
    watchtower-3 (or anyone) relays them. Its bond is slashable from the first signature, whether or not that
    attestation was relayed. (f) Nothing reads these attestations yet: no court or verifier gates on them.
20. **A posted transfer is not a settled payment, and some epochs' payments were paid late or not at all.**
    `qledger-v1` skips a transfer it cannot apply (balance, nonce, signature) with no trace on chain: the batch keeps
    its state root. Until 29 Nov the daemon's `settledQor` in `evidence/operations.jsonl` was the sum of the net plan,
    not of what the ledger applied. From then on it counts only payments `qledger` applied, re-executing the inbox
    entry by entry (`ops/src/payments.ts`), and records each payment with its inbox position and batch, or the reason
    it was not applied. `npm run judge` and `docs:numbers` count the same way (`npm run applied -w ops` lists every
    payment). Checked this way, one earlier daemon line was wrong: epoch 11 recorded 4.9 QOR settled, but its payment
    #1 (3.98 QOR) was never posted. The `batch` field is the first batch submitted after the transfers, which is not
    always the batch that holds them (epoch 45: batch 71, the transfers are in batch 72). The epochs run by hand for
    proofs and key rotation (35, 37, 40, 43, 44) never had their payments sent. Epoch 11's missing payment and those
    epochs' payments were paid late, from the accounts each epoch's opening names, under the same statement
    ([`evidence/late-payments.md`](evidence/late-payments.md)). So were epoch 78's #3 and epoch 105's five, on 6 Dec (epoch 105 opened
    while the daemon could not read its inbox past 5,000 posts, an SDK search cap since lifted). The court drill epochs 2, 5, 6 and 17 were not paid late:
    their defaults were the drills, and their courts are retired. Every payment's end, read from the chain (the
    ledger, then each court's claims on the payment's statement and index; `npm run judge`):
    <!-- n:payments.accounted -->461 of 466 net payments accounted for: 457 on the ledger (25 of them late), 0 by the court from margin, 4 drill defaults (court drills, each claim executed from the debtor's margin: 5#0 by court v3 `0xd54033c2…fe0c`; 5#1 by court v3 `0xc3412a8d…2a02` and again court v4 `0x5b57d3e2…be77`; 6#0 by court v4 `0x50af1ff1…bc0b`; 47#1 by court v10 `0x92e2f287…00b3`); 5 of the newest epoch still waiting for the next rollup batch: 125#0, 125#1, 125#2, 125#3, 125#4<!-- /n -->. A
    replay checks an obligation against the debtor's current ML-DSA-87 key, so after member-f's rotation epoch 43's
    member-f obligations replay as badly signed; their payments are counted under the statement NettingVerifierV5
    proved (`evidence/stark/onchain-epoch-43.json`).

## Deployed bytecode of NettingVerifierV5

`npm run bytecode` matches every deployed contract against `contracts/src` except one: `NettingVerifierV5`
(`0x9bf73f42…d1b9`) was deployed from a revision of its source that was never committed. The committed source compiles
to 24,419 bytes, the chain holds 24,558, and no optimizer setting reproduces it. Its behaviour is checked instead by
re-verifying every proof it accepted (TypeScript and `tools/stark_verify.py`) and by the refusal transactions it recorded;
the check pins its on-chain code hash (`deployments/qorechain-diana.json`, `bytecodeNote`), so any change is still caught.

## On-chain STARK verification and the 16,777,216-gas transaction cap

Between epochs 110 and 111 (8 Dec, between 21:28 and 22:55 UTC) qorechain-diana started refusing any EVM transaction
that asks for more than 16,777,216 gas (2^24; the node answers `the most one transaction may ask for is 16777216`).
The block gas limit is unchanged (500M). `NettingVerifierV6.proveStaged` verifies a proof in one transaction of about
25.3M gas (epoch 110: `0xce78606f…f8c7`), so from epoch 111 the daemon's on-chain verification is refused at broadcast
and court v11 refuses those epochs' locks (`NettingNotProven`). Payments are not affected: they settle through the rollup
(epoch 112: 5 of 5 applied). Each epoch's proof is still generated, and verified off chain by the daemon, by
`tools/stark_verify.py` and in CI. Epochs 1 to 110 keep their on-chain verifications.

**Since epoch 113 (9 Dec, deployed 21:37 UTC) the proof is verified on chain again**, by `NettingVerifierV7`
(`0x6281789401255760c29d305e71a8d78b0921f56a`) for court v12 (`0xf4ed0168f124c02c282a966f2bbbd6cdd8bffa3f`,
ClearingCourtV10's bytecode): the same proof and checks as V6, split into a `begin` transaction (signatures, transcript,
out-of-domain check, query indices; limit 12M) and `queries` transactions of 60 queries each (limit 14M); the staged
words are frozen while a session is open ([V7-DESIGN](docs/V7-DESIGN.md)). Epoch 113: `begin` `0x6cbf12b2…e076`
(6,000,000 charged, the chain's minimum of half the limit), `queries(0, 60)` `0x2225768a…a5c6` (9,449,619),
`queries(60, 120)` `0xb5a6545f…6c8b` (10,139,654, `NettingProven`); a tampered copy's `queries` was refused with
`InvalidProof` (`0x1517cb63…c83a`) ([evidence](evidence/stark/onchain-epoch-113.json)). **Epochs 111 and 112 stay
verified off chain only**: their proofs' seeds bind V6's address and their members co-signed for court v11, so V7
cannot take them, and court v11 refuses their locks.

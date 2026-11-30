# Setoff protocol, v1

Setoff runs a **private clearing house** on a QoreChain `qledger-v1` optimistic rollup (based sequencing, fraud
proofs). Members record obligations to each other all epoch long in sealed posts that only the epoch's members can
open. At the end of the epoch the operator publishes the **net payment plan**; each member co-signs it; debtors pay
their net with ordinary `qledger-v1` transfers that the chain itself protects; a margin contract on the EVM lane pays
creditors if a debtor does not. An honest-verifier zero-knowledge STARK of each proven epoch's netting is verified on chain by
`NettingVerifier` on the EVM lane (§3.13), so anyone can check a confidential epoch's plan without reading its
obligations; §3.12 is its off-chain companion.

This document is normative: the TypeScript packages and the Solidity contract implement exactly these bytes.

## 1. Roles and keys

| Role | L1 account | Keys used by Setoff |
|---|---|---|
| Operator | creates the rollup, relays and orders sealed posts, publishes statements | ML-DSA-87 (registered L1 key): epoch openings, statements |
| Submitter | bonded batch submitter (`MsgBondRollupSubmitter`) | hybrid L1 signing only |
| Watchtower | a member of every epoch, without positions | ML-DSA-87: payment attestations, alerts; ML-KEM-1024 to receive epoch keys |
| Member | a clearing participant | ML-DSA-87: obligations and co-signatures; ML-KEM-1024: epoch keys; ML-DSA-44 qledger key: settlement transfers |

Every ML-DSA-87 key is the account's **registered** L1 PQC key (`MsgRegisterPQCKeyV2` with proof of possession), so
the EVM precompile `pqcKeyStatus(address)` returns it and `pqcVerify` checks signatures on chain. A `qor1…` address
and its `0x…` EVM address are the same 20 bytes.

Every ML-KEM-1024 key is registered with `MsgRegisterKEMKey`; senders read it from
`GET /qorechain/pqc/v1/kem/{address}`.

## 2. Encoding

- Integers are big-endian. `u8`, `u32`, `u64` as named.
- `addr` is a 20-byte account address.
- `str8` is `u8 length | bytes` (UTF-8).
- `H(x)` is SHA-256.
- Signatures are ML-DSA-87 (FIPS 204, empty context) over the exact message bytes, 4,627 bytes long.

## 3. Inbox posts

Every Setoff post is `"STF1" | kind u8 | body`. Anything else in the inbox is either a `qledger-v1` transaction
(executed by the ledger) or ignored. `qledger-v1` itself ignores Setoff posts, so both share one inbox and one order.

| Kind | Name | Poster | Body |
|---|---|---|---|
| 1 | `EPOCH_OPEN` | operator | `opening | sig` |
| 2 | `EPOCH_KEY` | operator | `epoch u64 | addr member | envelope` (QoreSeal `sealEpochKey` to that one member) |
| 3 | `SEALED` | the obligation's debtor (or the operator, relaying) | a QoreSeal `sealBatch` blob, context `"setoff/" + rollupId`, holding one `obligation` |
| 4 | `STATEMENT` | operator | `statement | sig` |
| 5 | `COSIGN` | member | `addr member | H(statement) | sig` |
| 6 | `PAID` | watchtower | `paid | sig` |
| 7 | `ALERT` | watchtower | `alert | sig` |
| 8 | `CARD` | member | `card | sig` (§3.11) |
| 9 | `PROOF` | operator | `proof | sig` (§3.12) |
| 10 | `COSIGN2` | member | `addr member | H(statement) | C[32] | members[80] | imageId[32] | sig` (§3.5, court v7) |
| 11 | `NETPROOF` | operator | `netproof | sig` (§3.13): the commitment C the operator announces, before co-signatures |
| 12 | `COSIGN3` | member | `addr member | H(statement) | C[32] | members[160] | imageId[32] | sig` (§3.5, courts v8 and v9) |

One post per member is used for epoch keys because a `qledger-v1` post is at most 6 KiB and an ML-KEM-1024 entry
costs 1,632 bytes per recipient.

A sealed obligation counts if its poster is its **debtor** (a trading member of the epoch, posting from its own
account) or the operator; a member's post of an obligation it does not owe, and anyone else's, is ignored. The
operator relayed every sealed obligation until debtor posting began; since then each debtor posts its own, and every
member replays all of them, so the operator cannot leave one out of the statement unseen: a member co-signs only the
statement (and, from court v7, the commitment C) it recomputes from every sealed obligation of the epoch on chain, not
from a list the operator gives. The chain shows **who posted** each sealed post and when, and its epoch (in the clear
QoreSeal header), and nothing about whom it is owed to or how much; that a member posted it says it owes in the epoch,
which NettingVerifierV5's public inputs show anyway for a proven epoch (§3.13). NettingVerifierV6 (court v11) names no debtor, but the posters still do: in court v11's epochs the inbox still shows which members owe and how many obligations each posted (not to whom, not how much); hiding that too would need posts that do not name their debtor (a relay, or dummy posts). Since 28 Nov (epoch 14 onwards) the sealed plaintext is the obligation
followed by zero bytes up to `SEALED_OBLIGATION_LEN` = 5,120 bytes, so every sealed post has the same size and the
size no longer reveals the memo; a reader refuses any non-zero byte after the signature. Posts sealed earlier have
their natural length and are still read.

### 3.1 Epoch opening

```
opening = "SETOFF/v1/open" | str8 chainId | str8 rollupId | epoch u64 | settleBy u64
          | n u8 | n * (addr member | accountId[32])
```

`accountId` is the member's `qledger-v1` account (`SHA-256("qledger/v1/account" | scheme | publicKey)`), where it
receives settlement. `settleBy` is a unix time in seconds: debtors must have paid in a finalized batch by then. The
watchtower is listed as a member with an all-zero `accountId`.

An opening that lists a member twice is void (a member must have exactly one settlement account). Only the first
opening the operator signs for an epoch counts; a later one is flagged. Before co-signing, each member checks that the
opening lists it once, with its own `accountId`.

### 3.2 Obligation (sealed)

```
obligation = "SETOFF/v1/oblig" | str8 chainId | str8 rollupId | epoch u64 | seq u64
             | addr debtor | addr creditor | amount u64 (uqor) | str8 memo | sig(debtor)
```

The debtor signs everything before `sig`. `seq` is unique per debtor and epoch. `amount` is at most 10^15 uqor, and the
valid obligations of one epoch add up to at most 2^63 − 1 uqor; an obligation past either cap is void (`overflow`), so
no statement can overflow its u64 fields. The operator orders obligations by
their inbox position; an obligation whose epoch is not the current one, whose parties are not both members, or whose
`(debtor, seq)` was already seen is void.

**v2 obligations (court v10, NettingVerifierV5).** From court v10's first epoch the debtor signs the obligation's
**leaf** instead of its bytes, so the chain can check that signature for every obligation of a proof without seeing the
obligation:

```
obligation2 = "SETOFF/v2/oblig" | str8 chainId | str8 rollupId | epoch u64 | seq u64
              | addr debtor | addr creditor | amount u64 (uqor) | str8 memo | sig(debtor)
body  = obligation2 without sig
blind = SHA-256("SETOFF/v2/leaf-blind" | epochKey | body)
x     = SHA-256("SETOFF/v2/leaf-x" | blind | body) mod p
v     = 16·amount + 4·(d mod 4) + (c mod 4) + 2^54·(2·⌊d/4⌋ + ⌊c/4⌋)   d, c the debtor's and creditor's member slots
L     = hades(v, x, 0)[0]                                                Starknet Poseidon permutation, lane 0
sig   = ML-DSA-87 over  "SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch u64 | L (32 bytes)
```

Member slots are the opening's trading members in opening order (§3.13), known when the epoch opens, and every member
holds the epoch key, so a debtor computes `L` when it signs. `L` binds every field (through `x`, a hash of the body)
and hides them without the epoch key; `blind` can be disclosed for one obligation without disclosing the key. Readers
verify a v2 obligation by recomputing `L` from the opening and the epoch key; the other validity rules are unchanged.
The RISC Zero guest of §3.12 checks v1 signatures only, so it does not cover v2 epochs.

### 3.3 Netting

For one epoch, each member's net is the sum of what it is owed minus the sum of what it owes, over the valid
obligations of that epoch posted before the statement. The **payment plan** is derived deterministically:

1. Debtors (net < 0) sorted by address ascending, creditors (net > 0) sorted by address ascending.
2. Repeatedly pay `min(debt, credit)` from the first debtor still owing to the first creditor still owed.

This gives at most `members − 1` payments for any number of obligations.

### 3.4 Statement

```
statement = "SETOFF/v1/stmt" | str8 chainId | str8 rollupId | epoch u64 | settleBy u64
            | obligationsHash[32] | count u32
            | n u8 | n * (addr debtor | addr creditor | amount u64)
```

`obligationsHash` is `H(H(o_1) | H(o_2) | … )` over the valid obligations in inbox order (`H` of the empty string
when there are none); `count` is their number. Any member can recompute both from the inbox and its epoch key.

### 3.5 Co-signature

```
cosign = "SETOFF/v1/cosign" | addr court | H(statement)
```

`court` is the EVM address of the ClearingCourt the co-signature is valid in, so the same agreement cannot be claimed
in two courts. A member co-signs only after it has recomputed the statement itself. A co-signature is the member's
agreement to pay its part of the plan. (Epochs 1 to 5 of `setoff-1` were co-signed in the earlier form
`"SETOFF/v1/cosign" | H(statement)`; readers still accept it, court v4 does not.)

**Court v7 (from epoch 29): cosign2.**

```
cosign2 = "SETOFF/v1/cosign2" | addr court | H(statement) | C[32] | members[4] (4 × 20 bytes) | imageId[32]
```

`C` is the salted Poseidon commitment of the epoch's obligations (§3.13) that **the member recomputed itself** from the
obligations it opened (it holds the epoch key, hence the salt); `members` are the opening's trading members in opening
order, zero-padded to 4 (the meaning of C's slots: without them a proof could relabel the slots, see
`evidence/stark-audit.md` H-1); `imageId` is the RISC Zero guest of §3.12. A member co-signs only if the statement is
the one it recomputes, the epoch has at most 16 obligations and 4 trading members, and the operator's announced C (kind
11), if any, equals its own; otherwise it refuses. The same signature is the member's agreement to pay its part of the
plan (court v7 checks the debtor's) and its attestation of C (NettingVerifierV2 checks every listed member's). The
tag `SETOFF/v1/cosign2` and the length (213 bytes against 68) keep it distinct from the v4 form, which court v7
refuses. Readers keep reading kinds 5 and 10.

**Courts v8 and v9 (from epoch 35; v9 from epoch 37): cosign3.**

```
cosign3 = "SETOFF/v1/cosign3" | addr court | H(statement) | C[32] | members[8] (8 × 20 bytes) | imageId[32]
```

cosign2 for the eight member slots of NettingVerifierV3 and V4: the same fields and the same rules, with `members` the opening's
trading members in opening order zero-padded to 8, and capacity 64 obligations and 8 trading members (§3.13). A member
co-signs only an epoch within that capacity. The tag and the length (293 bytes) keep it distinct from cosign2 and from
the v4 form; courts v8 and v9 refuse both (`court` is the court the epoch is enforced in). Posted as kind 12; readers read kinds 5, 10 and 12.

**Court v11 (from epoch 55): cosign6** ([V6-DESIGN.md](V6-DESIGN.md) §1.1).

```
cosign6 = "SETOFF/v6/cosign" | addr court | H(statement) | C0[32] | C1[32] | members[8] (8 × 20 bytes) | R[8][2] (16 × 32) | imageId[32]
```

836 bytes, posted as kind 14 (`addr member | H(statement) | C0 | C1 | members | roots | imageId | sig`, ≈ 5.5 KB).
`C = (C0, C1)` is the two-element commitment of §3.13 (V6) and `R_m = (R_m,1, R_m,2)` member slot m's debt-set root: the
same rate-1, capacity-2 salted Poseidon sponge over only the obligations whose debtor is m, in slot order, from the
salts σ_mj = SHA-256("SETOFF/v6/debt-salt" ‖ epochKey ‖ u8 m ‖ u8 j) mod p (j = 1, 2). A member co-signs only if, besides
cosign3's rules: it recomputes C and all eight roots from the obligations it opened, **computes its own root again from
its own outbox** (the obligations it signed as debtor, kept on its own machine, never read from the inbox), finds the
inbox's obligations charged to it byte for byte equal to those, in the same order, and its own root equal to the one
in the message. Otherwise it refuses. Every listed member signs the same message, so one signature per member covers
its own debt set; NettingVerifierV6 checks all of them and court v11's `lock` and `claim` check the debtor's (the
court reads the message back with `cosignMessageOf`). No kind 11 announcement is posted for court v11's epochs.

### 3.6 Payment attestation

```
paid = "SETOFF/v1/paid" | H(statement) | index u8 | batchIndex u64
```

Signed by the watchtower once payment `index` of the plan appears as a `qledger-v1` transfer (debtor's account to the
creditor's account, at least the amount) in finalized batch `batchIndex`. When a court binds several watchtowers, each
one checks the ledger independently and signs these same bytes; the court needs `quorum` of them (§5).

### 3.7 Alert

```
alert = "SETOFF/v1/alert" | str8 chainId | str8 rollupId | epoch u64 | code u8 | H(evidence)
```

Codes: 1 statement does not match the obligations, 2 equivocation, 3 missing epoch key, 4 ledger fraud.

### 3.8 Court authorizations

Members are native accounts (coin type 118) and cannot send EVM transactions, so the `ClearingCourt` never relies on
`msg.sender`. Moving money out of it needs an ML-DSA-87 signature by the account's registered key, submitted by any
relayer:

```
withdraw = "SETOFF/v1/withdraw" | str8 chainId | str8 rollupId | court addr | member addr
           | amountWei (32 bytes, big-endian uint256) | nonce u64
bondout  = "SETOFF/v1/bondout"  | str8 chainId | str8 rollupId | court addr | amountWei (32 bytes) | nonce u64
```

`withdraw` is signed by the member, `bondout` by the operator. `court` is the contract's 20-byte address, so a request
cannot be replayed on another deployment. `nonce` must equal the court's `withdrawNonce(member)` (resp. `bondNonce()`)
and is consumed by the request. Amounts here are in wei (18 decimals), unlike statement amounts (uqor).

### 3.9 Finality attestation (AnchorRegistry)

The `AnchorRegistry` is a public notary of the settlement anchors of **every** rollup on the network, not only
`setoff-1`. Recording an anchor proves only that the rollup's creator signed it (the contract rebuilds the v2 anchor
message and checks the creator's ML-DSA-87 signature with `pqcVerify`). Finality is attested separately: each watchtower
of the registry signs, with its registered ML-DSA-87 key,

```
final = "SETOFF/v1/final" | str8 chainId | str8 layerId | creator addr (20) | height u64 | u8 len | stateRoot
```

after reading that the RDK batch at `height` (layer height = batch index for an RDK rollup) has status `finalized` with
exactly `stateRoot`. A quorum of distinct watchtowers marks the entry final. Entries are keyed by `(layerId, creator,
height)`; two different roots signed by the same creator for one key latch the entry as conflicted for good, and a
conflicted entry is never final. The EVM cannot read which account created a rollup: a consumer checks the binding
`layerId → creator` off chain (`/qorechain/rdk/v1/rollup/<id>`) before trusting an entry.

## 4. Settlement on the ledger

Each debtor posts one `qledger-v1` transfer per payment of the plan, from its account to the creditor's account. The
rollup's batches are submitted by a bonded submitter and are checked by anyone during the challenge window. A batch
with a wrong state root or withdrawals root is challenged with `MsgChallengeBatch` and rejected by the chain.

## 5. ClearingCourt (EVM)

The `ClearingCourt` contract holds margin in QOR and settles disputes using only ML-DSA-87 signatures checked with
`pqcVerify` against keys read with `pqcKeyStatus` (registered and possession proven). It never sees an obligation.

No function depends on who sends the transaction: members are native accounts, so a relayer submits every action and
money only ever leaves to the member's or the operator's own address (the same 20 bytes as its `qor1` address).

The court binds the operator and a set of 1 to 8 watchtowers with a `quorum` (1 to the set size), fixed at
deployment: `watchtowers()`, `quorum()`, `isWatchtower(address)`. No single watchtower can cancel a claim on its own
unless the quorum is 1.

**Pinned keys (v4).** The operator's and the watchtowers' ML-DSA-87 keys are pinned at deployment
(`keyHashOf(account)` = keccak256 of the key), a member's on its first margin deposit or first use. Every later
signature is checked against the registered key only if it still equals the pinned one; otherwise the call reverts
with `KeyChanged`. Rotating a key therefore cannot void a co-signature, a claim, an attestation or a slash. The court
itself cannot re-pin; the re-pin is recorded in MemberKeys (§3.14), which court v10 and NettingVerifierV5 read (courts v4 to v9 do not).

- `depositMargin(member)`: anyone adds to `member`'s margin.
- `requestWithdrawal(member, amountWei, nonce, sig)` with the member's `withdraw` signature (§3.8), then
  `withdrawMargin(member)`: margin leaves to `member` after `withdrawalDelay`, only when no claim against it is open
  and after `lockedUntil(member)`. Margin stays claimable during the delay.
**Netting proof required (v6).** `lock` and `claim` revert `NettingNotProven` unless the `NettingVerifier` fixed at
deployment has marked the statement netting proven (§3.13).

- `lock(statement, operatorSig, debtorCosig, index)`: anyone, once the debtor has co-signed and until the claim window
  closes, sets `lockedUntil(debtor)` to `settleBy + claimWindow` (never shortening a longer lock), so the margin backing
  a payment cannot leave before the creditor can claim. Creditors or the watchtowers lock right after co-signatures.
- `bondOperator()`: anyone adds to the operator's bond, slashable for equivocation.
- `requestBondWithdrawal(amountWei, nonce, sig)` with the operator's `bondout` signature (§3.8), then `withdrawBond()`:
  the bond returns to the operator after `withdrawalDelay`; it stays slashable in full until it has left.
- `claim(statement, operatorSig, debtorCosig, index)`: anyone, in `(settleBy, settleBy + claimWindow]`, for payment
  `index`; the payout goes to that payment's creditor. The co-signature must name this court (§3.5). Opens a claim
  that can be executed after `disputeWindow`.
- `disprove(claimId, paid, signers, sigs)`: the debtor (or anyone) shows at least `quorum` attestations of that
  payment (§3.6), one `paid` message signed by distinct watchtowers of the set; the claim is cancelled. A signer outside
  the set, a repeated signer or any invalid signature reverts the whole call.
- `execute(claimId)`: moves up to the amount from the debtor's margin to the creditor's `owed` balance;
  `withdrawOwed(creditor)` (anyone) pays it to the creditor's own address. A creditor that cannot receive never keeps
  a claim open.
- `slashEquivocation(statementA, sigA, statementB, sigB)`: two different statements signed by the operator for the
  same chain, rollup and epoch: 10% of the operator's bond goes to the caller and 90% is burned (sent to
  `0x…dEaD`), so an operator gains nothing by reporting itself.

## 6. What is public, what is private

| Public | Private to the epoch's members |
|---|---|
| N sealed posts, their sizes, times and posters (since epoch 52 each debtor posts its own, so who owes in the epoch and how many obligations each posted) | who owes whom, amounts, memos |
| members of each epoch, their margin | which members traded with each other |
| the net payment plan and the settlement transfers | gross volume |
| statements, co-signatures, attestations | |

A removed member keeps the keys of the epochs it belonged to and cannot open later ones.

### 3.10 Selective disclosure

```
disclosure = { statement, operatorSig, obligation, index, leaves[] }        (JSON, hex fields)
valid  ⇔ pqcVerify(operator, statement, operatorSig)
       ∧ pqcVerify(debtor(obligation), obligation body, obligation sig)
       ∧ leaves[index] = SHA-256(obligation) ∧ |leaves| = statement.count
       ∧ SHA-256(leaves[0] | … | leaves[n-1]) = statement.obligationsHash
       ∧ obligation.(chainId, rollupId, epoch) = statement.(chainId, rollupId, epoch)
```

A checker also confirms on chain that the operator posted this statement and that the debtors co-signed it.

### 3.11 Seal cards and hybrid epoch keys

```
card = "SETOFF/v1/card" | str8 chainId | str8 rollupId | addr member | x25519[32] | SHA3-256(registered ML-KEM-1024 key)
post kind 8 = card | sig            (posted by the member itself, signed with its ML-DSA-87 key)
```

The chain's KEM registry holds only ML-KEM-1024 keys. A member that wants hybrid protection publishes a card with its
X25519 key, bound to the exact ML-KEM-1024 key it registered. The operator seals that member's epoch keys in QoreSeal's
`hybrid` mode (ML-KEM-1024 + X25519) when the member's latest valid card matches its registered key, and in `mlkem` mode
otherwise. A reader opens either; the mode is in the envelope. Cards were published for every member, watchtower and the
observer on 28 Nov; epoch keys are hybrid from the next epoch on.


### 3.12 Netting STARK (anyone checks a confidential epoch's netting)

Members check a statement by recomputing it from the sealed obligations. Since 28 Nov an outsider can check it too,
without any key, with a **STARK**: a hash-based (post-quantum) proof made by RISC Zero's zkVM, kept as a *succinct STARK
receipt*. No Groth16, PLONK or other pairing/elliptic-curve step is involved anywhere: the receipt is never wrapped,
and both verifiers refuse any receipt kind other than `Succinct`.

The guest (`prover/methods/guest`, relation in `prover/netting/src/lib.rs`) reads a **private** input

```
input = u32 len | opening | u32 len | statement | u32 n | n * (u32 len | obligation) | u32 k | k * pk[2592]
        | u32 len | salt (0 or 32 bytes)
```

(the obligations are the exact signed bytes, without padding; `pk_i` is the registered ML-DSA-87 key of the `i`-th
party, a party being a member listed in the opening with a non-zero `accountId`, in opening order) and succeeds only if:

1. the opening decodes strictly and lists no member twice;
2. each obligation decodes strictly (exact length, UTF-8 strings), has the opening's `chainId`, `rollupId` and `epoch`,
   `0 < amount ≤ 10^15`, `debtor ≠ creditor`, both parties in the opening with a settlement account, a `(debtor, seq)`
   not seen before, and keeps the running gross ≤ 2^63 − 1;
3. each obligation's ML-DSA-87 signature (FIPS 204, empty context) verifies under its debtor's key in the input;
4. the statement is **byte for byte** `encodeStatement` of the opening's scope and `settleBy`,
   `obligationsHash = H(H(o_1) | … | H(o_n))`, `count = n` and `paymentPlan(nets(o_1…o_n))` (§3.3).

It then commits the public **journal**:

```
journal = "SETOFF/v1/stark" | version u8 (2) | flags u8 | H(opening) | H(statement) | H(addr_1 | pk_1 | … | addr_k | pk_k)
          | C[32]
flags   = 1: the signatures were checked (k = number of parties); else k = 0 and the keys hash is H("")
        | 2: C is the salted Poseidon commitment of the same obligations (§3.13): Starknet Poseidon (Hades) over
             Stark252, capacity = salt, absorbing the 16 slot values 16·amount + 4·debtorSlot + creditorSlot (slots in
             opening order, zeros after the last obligation); C = 0 when no salt is given or the epoch exceeds
             16 obligations or 4 parties
```

The guest (image pinned on chain) is unchanged by NettingVerifierV3: for an epoch of at most 16 obligations and 4
parties, its `C` is also the `C` of v3's two-length commitment (§3.13), so the composition below holds for those v3
epochs too; for a larger epoch the guest gives `C = 0` and only the members' co-signatures attest `C`.

`C` is the public input of the on-chain netting STARK (§3.13), which proves on the EVM lane that the statement's plan is
the netting of the obligations committed by `C`. This journal proves, off chain, that `C` commits to the debtor-signed
obligations folding to `obligationsHash`: together the two proofs cover the whole statement without the epoch key. The
operator uses the salt `SHA-256("SETOFF/v1/stark-salt" | epochKey) mod p`, which every member can recompute; the guest
does not need to know where the salt comes from.

A verifier (`npm run stark -- verify <epoch>` in `ops/`, or the *Proofs* page of the web app, which runs the same
RISC Zero verifier compiled to WASM) accepts the epoch when:

- the receipt is a valid succinct STARK receipt, with this journal, for the image its bundle names, which must be
  `prover/IMAGE_ID` (`2c29daa6…`, the reproducible Docker build, pinned by no deployed verifier) or the earlier local
  build of the same guest that the deployed verifiers pin (`prover/ONCHAIN_IMAGE_ID`, `f11b9e32…`);
- `H(statement)` is the hash of a statement the operator posted and signed (ML-DSA-87) on the rollup's inbox;
- `H(opening)` is the hash of that epoch's operator-signed opening;
- the signature flag is set and the keys hash equals the one computed from the parties' keys in the chain's PQC
  registry;
- when the on-chain netting STARK verified this statement, its commitment equals the journal's `C`.

What the proof adds: *there exist n obligations, each signed by its debtor's registered key, well formed under the
epoch's opening, whose leaf hashes fold to the statement's `obligationsHash`, and whose deterministic net plan is the
statement's plan.* What it does not prove: that the operator relayed **every** obligation it received (censorship,
LIMITS §5), that the proven obligations are the ones in the sealed posts of the inbox (the epoch key is not committed
on chain, so the proof cannot open the posts), or that they were posted before the statement.

**Proof commitment (post kind 9).** Once a receipt exists, the operator may post

```
proof = "SETOFF/v1/proof" | str8 chainId | str8 rollupId | epoch u64 | H(statement) | imageId[32] | H(journal) | H(receipt)
post kind 9 = proof | sig            (operator, ML-DSA-87)
```

so the chain fixes which receipt proves which statement, and when. The chain does **not** verify the STARK: QoreChain
does not verify STARKs natively, and no Solidity verifier for these receipts exists on the EVM lane (see
`evidence/stark-netting.md` for the estimate). Readers that predate kind 9 ignore it.
### 3.13 Netting proof (honest-verifier zero-knowledge STARK, verified on chain)

**Since court v11 (epoch 55): NettingVerifierV6, no debtor in the proof; one signature per member over its debt set.**
[`NettingVerifierV6`](../contracts/src/NettingVerifierV6.sol) keeps V5's checks (capacity 8 members and 64 obligations,
120 distinct queries, 26 bits, salted leaves, the deployment in the seed, the operator's statement signature, scope and
plan, keys from MemberKeys) on [`NettingStarkV6`](../contracts/src/NettingStarkV6.sol) and `AIR_V6`
([`air-v6.ts`](../core/src/stark/air-v6.ts)): one obligation slot per 128-row block (8,192 rows, 72 columns, 108
transition and 49 boundary constraints), the commitment `C` a rate-1, capacity-2 sponge (two field elements), and per
member slot a debt-set state into which each block's permutation, started from the state its one-hot debtor selects,
absorbs the slot's value. Public inputs: H(statement), C0, C1, count, nets[8], members[8] and the 16 root elements; **no
per-slot input**, so neither who owes in which slot nor how many obligations each member owes is in the proof, its
calldata or its events (the sealed posts' posters still show who posted and how many, §3). Seed: `SETOFF/v6/stark-netting ‖ paramDigest ‖ chainid ‖ verifier ‖ H ‖ C0 ‖ C1 ‖ count ‖ nets ‖
members ‖ roots`; proof 31,030 words (10 FRI layers). `proveStaged(statement, members, nets, uint256[2] C, opSig,
memberSigs[8], uint256[16] roots, id)` checks every listed member's cosign6 (§3.5) with `pqcVerify` through
`DebtorSignatures.verifyAt` (MemberKeys, as V5) and records C1 and the roots (`commitmentOf`, `rootsOf`). There is no
`attestLeaves`: the debtors' approval is their cosign6 over their own root at epoch close, not a signature per
obligation on chain (the obligations' own v2 signatures over `L` still exist and every member's replay checks them).
Court v11 is ClearingCourtV10's bytecode deployed against this verifier. Security: 128 classically, 85 as the quantum
heuristic ([SECURITY.md](SECURITY.md#nettingverifierv6-the-live-verifier-term-by-term)). Soundness argument and limits
(roots bind values, not identities; they protect debtors only): [V6-DESIGN.md](V6-DESIGN.md) §2.

**Court v10 (epochs 43–54): NettingVerifierV5, every obligation's debtor signature checked on chain.**
[`NettingVerifierV5`](../contracts/src/NettingVerifierV5.sol) is NettingVerifierV4 (capacity 8 members and 64
obligations, 120 distinct queries, salted leaves, the deployment in the seed, every member's cosign3, the operator's
statement signature, scope and plan) on [`NettingStarkV5`](../contracts/src/NettingStarkV5.sol), with two additions.

1. **The leaves are proven and public.** `AIR_V5` ([`air.ts`](../core/src/stark/air.ts)) adds to each obligation slot
   one Poseidon permutation `hades(v, x, 0)` of its packed value `v` (the value `C` absorbs) and a private `x`: 18
   columns (78 in all), 28 transition and 4 first-row constraints, and on the 32 rows `b·128 + 91` (a coset of order
   32) the constraints `active·(ls0 − L)` and `Σ (m + 1)·d_m − debtor` against the Lagrange interpolants of the public
   `leaves[64]` and `debtors[64]` (slot's debtor member slot + 1; 0 and leaf 0 for an inactive slot). The seed is
   `"SETOFF/v5/stark-netting" ‖ paramDigest ‖ chainid ‖ verifier ‖ H(statement) ‖ C ‖ count ‖ nets[8] ‖ members[8] ‖
   leaves[64] ‖ debtors[64]`. Proof: 29,241 words (201 + 120 × 242). Security, derived for V5's own parameters in
   [`SECURITY.md`](SECURITY.md#nettingverifierv5-term-by-term): FRI 386 / ≈ 205.1, capped at 125.5
   classically and ≈ 83.6 under the quantum heuristic by the binding of `C` and of each `L` (one Stark252 element each).
2. **Every debtor signature is checked before the proof.** For each active slot the debtor's ML-DSA-87 signature over
   `"SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch u64 | L` (the v2 obligation's own signature, §3.2) is
   checked with `pqcVerify` by [`DebtorSignatures`](../contracts/src/DebtorSignatures.sol)`.attestLeaves` (anyone
   relays them, ten per transaction under the RPC's request size) and recorded as `(epoch, debtor, L) → key hash`.
   `proveStaged` then requires, for every active slot, that record for exactly the slot's proven debtor and leaf under
   the debtor's current key for the epoch (`MissingDebtorSignature`, `DebtorKeyRotated`), every active leaf distinct
   (`DuplicateLeaf`: one signed obligation cannot fill two slots) and `count` active slots, before the STARK.
3. **Keys come from MemberKeys (§3.14).** Every signature V5 checks (operator, members, debtors) is judged by
   DebtorSignatures against `MemberKeys.keyHashFor(court v10, account, epoch, 0)` and verified through
   `MemberKeys.verifyAt`; an account MemberKeys does not know is enrolled there on first use. A proven epoch raises
   court v10's epoch floor in MemberKeys (`noteEpoch`), so no rotation can take effect at or before it.

**What the chain then proves:** the netting of the obligations that every member attested to, **each obligation signed
by its debtor with ML-DSA-87** under the key MemberKeys assigns it for the epoch, is correct. What the chain learns
beyond V4: each slot's leaf (hiding) and its debtor, i.e. how many obligations each member owes in the epoch (not to
whom, not how much). Not proven on chain: inclusion (that the proven obligations are all of the epoch's). Each debtor posts its own
sealed obligation (§3) and members co-sign only a statement that includes every one posted; `npm run judge` checks
with no key that each proven slot's debtor posted a sealed obligation of that epoch.

**Court v10** ([`ClearingCourtV10.sol`](../contracts/src/ClearingCourtV10.sol)) is the ClearingCourt rules with every
signature (statement, cosign3, withdrawals, bond-out, payment attestations, equivocation) judged against
`MemberKeys.keyHashFor(court, account, epoch, provenAt)` instead of a pin kept forever: a statement's signatures are
judged for its epoch and, once proven, for the time it was proven; requests without an epoch use the latest key; a
key the registry no longer returns is read from DebtorSignatures' key store. Its watchtowers are court v9's three plus
`watchtower-ci` (GitHub's runners, its own seed), quorum 2. Its refusals are recorded through
[`RevertProbe`](../contracts/src/RevertProbe.sol), whose `CallRefused` event carries the revert data.

**Court v9 (epochs 37–42): NettingVerifierV4.** [`NettingVerifierV4`](../contracts/src/NettingVerifierV4.sol) is
NettingVerifierV3 (below: capacity 8 members and 64 obligations, cosign3, every rule) on
[`NettingStarkV4`](../contracts/src/NettingStarkV4.sol): (a) every trace leaf is `keccak256(salt ‖ row)` and every
(H, R) leaf `keccak256(salt ‖ H ‖ R)`, the 256-bit salt opened with the values at queried positions only; (b) 120 query
positions, distinct (a repeat is redrawn from the next transcript word); (c) seed =
`"SETOFF/v4/stark-netting" ‖ paramDigest ‖ chainid ‖ address(verifier) ‖ H(statement) ‖ C ‖ count ‖ nets[8] ‖
members[8]`, so a proof verifies at one deployment only. Proof: 27,045 words (165 + 120 × 224; per query the trace
salt, the row, its path, the (H, R) salt, H, R, its path, the FRI layers). Security: FRI terms 386 / ≈ 205 classically, capped at 128 by
Keccak-256's collision resistance and at **125.5** by the birthday bound on `C` (one Stark252 element, p ≈ 2^251).
Against a quantum adversary, a heuristic rather than a derived QROM bound:
min(FRI halved ≈ 102.5, Keccak-256 under BHT ≈ 85, the binding of `C` under BHT ≈ 83.6) = **≈ 83.6**; the
derivation is in [`SECURITY.md`](SECURITY.md). Zero
knowledge: honest-verifier, statistical in the random-oracle model, with salted commitments (the argument is in
`evidence/stark-onchain.md`); 242 evaluations per column ≤ 4096 random rows. Court v9 is the same `ClearingCourt`
source; cosign3 names it.

**Court v8 (epochs 35–36): NettingVerifierV3, capacity 8 trading members and 64 obligations** (Foundry-tested at full
capacity; the epochs proven on chain so far, under V3 and V4, have up to 5 trading members and 36 obligations: epoch 40).
[`NettingVerifierV3`](../contracts/src/NettingVerifierV3.sol) is NettingVerifierV2 (below) on a larger AIR, with every
v2 rule kept: every listed member's co-signature (cosign3, §3.5, over C and the eight ordered member slots) checked with
`pqcVerify` against pinned keys, the operator's signature over the statement bytes, scope, count and plan, then the
STARK, before the record (C, the member list, `H(members, nets)`, where the proof is staged) is written. **Court v8** is
the same `ClearingCourt` source as v7 deployed with this verifier; its `lock` and `claim` check the debtor's cosign3
from the verifier's record.

- **AIR** (`AIR_V3` in [`core/src/stark/air.ts`](../core/src/stark/air.ts), [`NettingStarkV3`](../contracts/src/NettingStarkV3.sol)):
  64 obligation slots in 32 blocks of 128 rows (4096 constrained rows interleaved with 4096 random rows, an 8192-row
  trace of 60 columns), each slot an amount, one-hot debtor and creditor over 8 member slots and the two 50-bit range
  decompositions; 8 running balances, the count, and one Poseidon permutation per block. 114 transition and 23
  boundary constraints, degree 2. Slot value
  `v = 16·amount + 4·(debtor mod 4) + (creditor mod 4) + 2^54·(2·⌊debtor/4⌋ + ⌊creditor/4⌋)`, which is v1/v2's
  `16·amount + 4·debtor + creditor` for the first four member slots.
- **Two-length commitment.** For `count ≤ 16`, `C` is the sponge state after the first 16 slots, exactly v1/v2's C
  (and the RISC Zero guest's, §3.12, whose image is pinned on chain): the AIR then also requires the count to be
  complete at the end of block 7, so the 48 slots after the 16th are empty. For `count > 16`, `C` is the state after
  all 64 slots: `C = sponge(salt, v_1 … v_n, 0 … 0)` over 64 values. The verifier derives which from the proven count;
  members compute the same rule (`nettingCommitment`). The member list stays bound by the co-signatures, not inside
  `C`: putting it in `C` would change the C the pinned guest computes (audit H-1, fix 1 not taken).
- **Proof system**: as v2 (80 queries, 26 bits of proof of work, blowup 8, remainder of degree < 32), on an LDE of
  131,072 points with 9 FRI layers; seed tag `SETOFF/v3/stark-netting` followed by the digest of v3's fixed parameters
  (60 columns, log trace 13, LDE 2^17, 9 layers, 64 slots, 8 members). Proofs are 17,925 words (573,600 bytes), staged
  as 24 data contracts in 12 transactions. Security: the same figures as v2 (they depend on the rate, queries and
  grinding, not the trace length): 125.5 / 125.5 bits classically after the Keccak-256 and `C` caps; against a quantum
  adversary, as a heuristic, 83.6 / ≈ 72.7 ([`SECURITY.md`](SECURITY.md)). Zero knowledge: 2·80 + 2 = 162 evaluations per column ≤ 4096 random rows.
- **Capacity.** At most 64 valid obligations and 8 trading members per epoch: the operator opens no larger epoch and
  relays no 65th obligation into one; members refuse to co-sign past it. The 8-member bound also keeps `proveStaged`'s
  calldata (8 co-signatures of 4,627 bytes) under the public RPC's request size.

**Court v7 (epochs 29–34): NettingVerifierV2.** [`NettingVerifierV2`](../contracts/src/NettingVerifierV2.sol) marks a
statement netting proven only when

1. every member listed in the proof (its non-zero `members`) signed `cosign2` (§3.5) over this court, `H(statement)`,
   `C`, the ordered member list and the image ID, checked with `pqcVerify` against the member's ML-DSA-87 key (pinned on
   first use; a rotated key is refused); a missing, forged, other-C, other-image, other-court, relabelled or v4-form
   co-signature reverts (`MissingMemberSignature`, `BadMemberSignature`), as does a signature in an unused slot;
2. the operator signed the statement bytes (ML-DSA-87, key pinned at deployment): the signature already posted in the
   inbox, so anyone holding the co-signatures can submit; no separate operator message gates the proof (audit M-2);
3. the statement's chain, rollup, `count` and plan are as in v1 (plan = §3.3 plan of `(members, nets)`);
4. the STARK verifies with the v2 parameters: 80 queries, 26 bits of proof of work, seed tag
   `SETOFF/v2/stark-netting` followed by a digest of all fixed parameters, public inputs range-checked.

All signatures are checked before the record is written; the record keeps `C`, the member list, `H(members, nets)` and
where the proof is staged. Proofs (13,163 words, 421,216 bytes) are staged as data contracts (code `0x00 ‖ words`, 767
words each, two per transaction) and read back with `EXTCODECOPY`; `unstage` forgets a botched upload. **Court v7**
([`ClearingCourt.sol`](../contracts/src/ClearingCourt.sol)) is v6 with this verifier fixed at deployment; its
constructor requires the verifier to name it, with the same operator, chain and rollup; `lock` and `claim` check the
debtor's co-signature against `cosignMessageOf(H(statement))`, the cosign2 of the proven record.

**What the chain then proves:** the netting of the obligations that every member attested to with ML-DSA-87 is
correct. Not proven: that the operator relayed every obligation it received or listed every trading member (inclusion,
LIMITS §5: an omitted member co-signs nothing and sees from its own replay that the statement is not its epoch's), and
each obligation's debtor signature (members check those; the RISC Zero receipt of §3.12 covers C, `obligationsHash` and
the plan). Liveness: a proof needs every listed member's co-signature, so one member that withholds it blocks the
enforcement of that epoch in court v7 (visible on the inbox: its kind-10 post is missing), and the operator must have
signed the statement.

**Capacity of v2 (court v7; v3's is 64 and 8, above).** At most 16 valid obligations and 4 trading members per epoch (the AIR's slots): the operator opens no
epoch with more than 4 trading members and relays no 17th obligation into an epoch (the debtor signs it for the next
one); members refuse to co-sign an epoch over capacity. An epoch the proof cannot cover could otherwise never be
enforced by court v6 or v7 (audit M-1).

**v2 security** (`securityOf` in `core/src/stark/stark.ts`): FRI terms 80·3 + 26 = **266 bits conjectured** and
80·1.4928 + 26 ≈ **145 bits Johnson-bound** (BCIKS20 up to the Johnson radius with m = 100: 1.4928 bits per query at
rate 1/8) classically; against a quantum adversary we halve them (Fiat–Shamir loses at most a square in the QROM,
Chiesa–Manohar–Spooner; a heuristic, not a bound derived for this protocol): **133 bits conjectured, ≈ 72.7 bits from
the Johnson-bound term**. Both rest on Keccak-256, whose collision resistance caps them: 128 bits classically, about 85
bits against BHT quantum collision search; the binding of `C` (one 251-bit field element: 2^125.5 classically, ≈ 2^83.6
under BHT) caps them further, so 125.5 / 125.5 classically and a quantum heuristic of 83.6 / 72.7
([`SECURITY.md`](SECURITY.md)).
Zero knowledge: 2·80 + 2 = 162 evaluations per column ≤ 1024 random rows.

The rest of this section describes v1 (court v6, epochs 25–28), unchanged on chain.

A statement can be marked **netting proven** on the EVM lane by `NettingVerifier` ([`contracts/src/NettingVerifier.sol`](../contracts/src/NettingVerifier.sol)),
which verifies a hash-based STARK in Solidity: no elliptic curve, no pairing, no trusted setup, only Keccak-256.

**Commitment.** For an epoch with trading members `m_0 … m_{k−1}` (opening order, at most 4) and valid obligations
`o_1 … o_n` (inbox order, at most 16):

```
salt  = SHA-256("SETOFF/v1/stark-salt" | epochKey) mod p          p = 2^251 + 17·2^192 + 1
v_i   = 16·amount_i + 4·slot(debtor_i) + slot(creditor_i)          v_i = 0 for i > n (16 slots)
C     = Poseidon sponge, state (0, 0, salt), absorbing (v_1, v_2), …, (v_15, v_16); C = state[0]
netproof = "SETOFF/v1/netproof" | H(statement) | C[32] | imageId[32]   signed by the operator (ML-DSA-87);
           imageId = prover/ONCHAIN_IMAGE_ID, the RISC Zero guest of §3.12 the verifiers pin
```

Poseidon is Starknet's (Hades, width 3, x³, 8 full + 83 partial rounds, round constant `i` = SHA-256("Hades" ‖ i)).
Every holder of the epoch key derives the salt and recomputes `C` from the obligations it opened
(`nettingCommitment` in [`core/src/stark/netting-proof.ts`](../core/src/stark/netting-proof.ts)); without the key, `C`
reveals nothing.

**What the proof shows.** Public inputs: `H(statement)`, `C`, `count`, the members' 20-byte addresses (zero for an unused
slot) and their nets. The AIR ([`core/src/stark/air.ts`](../core/src/stark/air.ts)) holds iff there are 16 slots, exactly
`count` of them active, each active slot an obligation `(debtor, creditor, amount)` with `debtor ≠ creditor`, both
listed members, `1 ≤ amount ≤ 10^15`, inactive slots empty, whose per-member sums (received − paid) equal the nets and
whose salted Poseidon commitment is `C`.

**What `NettingVerifier.prove` adds.** It parses the statement, requires its chain and rollup, takes `count` from it,
recomputes the deterministic plan (§3.3) from the members and nets and requires it to equal the statement's payments,
checks with `pqcVerify` the operator's `netproof` signature against the key pinned at deployment (with the image ID
also pinned there), then verifies the STARK, and records `proven(H(statement)) = (C, epoch, count, time)`. A proof
(5,991 words, 191,712 bytes) is uploaded in chunks first (`stage`), since the public RPC takes about 64 KB per
transaction; the staged proof stays readable on chain (`stagedProof`).

**The court requires it (v6).** ClearingCourt v6 takes the `NettingVerifier` address as an immutable constructor
argument (`nettingVerifier()`), and its `lock` and `claim` revert `NettingNotProven(H(statement))` unless
`proven(H(statement))` is true, checked before any signature. A proof is for exact statement bytes: proving one
statement of an epoch opens no other. `slashEquivocation`, `disprove`, `execute` and withdrawals do not depend on the
proof (an unproven equivocation still slashes). Every v5 rule is kept. The operations daemon tries to prove each epoch on
chain right after the co-signatures and before the locks; a cycle whose proof fails goes on and its locks are refused
(under v1 every epoch 25–28 was proven; later, epochs 30, 32 and 38 were not: 32 has no statement, 30 and 38 lack
co-signatures the verifier accepts).
`NettingGate` ([`contracts/src/NettingGate.sol`](../contracts/src/NettingGate.sol)), which forwarded `lock`/`claim` to
court v5 only for proven statements, is retired: it stays in front of v5 for the epoch-19 evidence.

**Proof system.** DEEP-ALI + FRI ([`core/src/stark/stark.ts`](../core/src/stark/stark.ts), mirrored line by line by
[`NettingStark.sol`](../contracts/src/NettingStark.sol)): 40 columns, 1024 constrained rows interleaved with 1024
uniformly random rows (2048-row trace), composition and DEEP polynomial of degree < 4096, a random mask polynomial `R`
of degree < 4096 added to the FRI input, blowup 8 (LDE of 32768 points on the coset 3·⟨ω⟩), 7 FRI layers folding by 2,
remainder of degree < 32, 36 queries, 22 bits of proof of work. Fiat–Shamir: `s = keccak256(seed)`, absorb
`s = keccak256(s ‖ x)`, draw `s = keccak256(s)` (challenge `s mod 2^251`), in the order trace root → α, (H, R) root → z,
out-of-domain values → γ, each FRI root → β_i, remainder, nonce, queries.

**Security.** Conjectured 36·log2(8) + 22 = **130 bits** (the ethSTARK conjecture on FRI); the field adds nothing
(out-of-domain and batching errors stay below 2^−200). Proven (Johnson-bound) soundness at these parameters is lower,
about 36·1.5 + 22 = 76 bits; more queries raise it linearly. Keccak-256 is the only assumption, but against a quantum
adversary in the quantum random-oracle model, Grover search gives a square-root speed-up on Fiat–Shamir itself
(re-drawing the queries and the grinding), so we take the bounds as roughly halved: **≈ 65 bits conjectured, ≈ 38 bits from the Johnson-bound term**, a heuristic
rather than a derived QROM bound. Raising the queries (and the grinding) raises both linearly.

**Zero knowledge.** The verifier learns trace values at the 36 query points, their row-successors (through H) and z,
ωz, i.e. at most 74 evaluations of each column; each column has 1024 uniformly random rows, so those evaluations are
uniform. `f + R` with `R` uniform of degree < 4096 makes every FRI value uniform. The proof therefore reveals nothing
about the obligations beyond the public nets and count (argued, not machine-checked).

**What is not proven.** That `C` commits to the obligations whose SHA-256 hashes make `obligationsHash` (proving
SHA-256 and ML-DSA-87 inside this AIR is out of scope). That link is the RISC Zero receipt of §3.12, off chain, whose
journal carries the same `C`; the operator's signature binds `C`, the statement and that guest's image ID together,
and every member checks `C` against the obligations it opened (`npm run stark:check`); a mismatch is the operator's
signed false claim. Validity rules outside arithmetic (signatures, `(debtor, seq)` freshness, scope, the epoch's gross cap) are
checked by members and watchtowers as before (§3.2).

### 3.14 Key rotation (MemberKeys re-pinning)

Courts v4 to v9 and NettingVerifiers V1 to V4 pin each account's ML-DSA-87 key (keccak256 of the 2,592-byte key) on
first use and refuse any other registered key with `KeyChanged`, so that rotating a key cannot void a co-signature, a
claim or a slash. The price was that a member, a watchtower or the operator that rotates its key on QoreChain can no
longer act in that court. [`MemberKeys`](../contracts/src/MemberKeys.sol) is the re-pinning record a court
or verifier reads instead of pinning itself: owner-less, one per chain, scoped per `(court, account)`. **Courts v10 and
v11 and NettingVerifiers V5 and V6 read it** (§3.13): every signature they check is judged against `keyHashFor(court,
account, epoch, provenAt)` (each court its own scope: court v11 enrolled each key on first use, after member-f's
rotation, so its scope starts from the current keys), so a rotation is accepted from its effective epoch and the old key refused from then on
(`evidence/key-rotation.md`: member-f, epoch 44). Courts v4 to v9 and verifiers V1 to V4 keep their own pins and still
refuse a rotated key.

1. **Rotate on QoreChain.** The account sends `MsgRotatePQCKey` (hybrid-signed with its old key; both the old and the
   new key sign the chain's `qorechain-pqc-rotate-v1|chainId|algo|account|oldKey|newKey`). `pqcKeyStatus` (0x0a02) now
   returns the new key with `possessionProven`. Only the account can do this: it needs its classical key, its old
   ML-DSA-87 key and the new one.
2. **Re-pin in MemberKeys.** The OLD key signs

   ```
   "SETOFF/v1/rotate" | court (20) | account (20) | oldKeyHash (32) | newKeyHash (32) | effectiveEpoch u64   (128 bytes)
   ```

   and anyone relays `rotate(court, account, oldKey, effectiveEpoch, oldSig)`. MemberKeys checks: `keccak256(oldKey)`
   is the current pin (the court's own `keyHashOf` pin, or the key enrolled with `enroll`, or the last rotation's);
   `pqcKeyStatus(account)` returns a registered ML-DSA-87 key with possession proven whose hash is `newKeyHash` and is
   not the old one; `pqcVerify` (0x0a01) accepts `oldSig` over the message above; `effectiveEpoch` is above the
   previous rotation's and above `epochFloor(court)`; and the new key was never pinned for this `(court, account)`
   (no A→B→A replay). Builder: `rotateMessage` / `signRotation` in [`core/src/messages.ts`](../core/src/messages.ts);
   relay: `npm run rotate -- submit …`.
3. **Read.** `keyHashFor(court, account, epoch, provenAt)` is the key a signature for `epoch` is judged against: the
   last rotation with `effectiveEpoch ≤ epoch` recorded strictly before `provenAt` (0 = judged now), else the base pin.
   `verifyAt(…, pubkey, sig, message)` checks the key against it and the signature with `pqcVerify`.

**What a rotation cannot do.** It cannot void what the old key signed: signatures of epochs before `effectiveEpoch`
stay judged against the old key, `noteEpoch(court, statementHash)` (anyone, from the court's netting verifier's
`proven` record) raises the floor below which no rotation can take effect, and a statement proven before the rotation
was recorded keeps the old key even for a later epoch. It cannot be forced by a stolen classical key (step 1 needs the
ML-DSA-87 key) nor by a stolen old ML-DSA-87 key alone (step 1 needs the classical key, and step 2 needs the registry
to hold a key the thief chose, i.e. step 1). It does not recover a LOST old key: without the old key's signature the
account cannot re-pin (LIMITS.md §16).

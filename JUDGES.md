# Setoff: the judge's page

**In plain words.** Payment companies that owe each other money record each debt as an encrypted note that only the
companies in that clearing round can read. Once per round only the net amounts are paid, on a public ledger, and a
contract on QoreChain checks a proof that those payments are exactly what the notes the companies signed add up to,
without seeing a single note. Every signature is post-quantum, and every encryption uses ML-KEM-1024 (combined with
classical X25519 since epoch 19).

**The terms, defined once.**

- **Obligation**: one debt note (who owes whom, how much, why), signed by the debtor. **Epoch**: one clearing round.
  **Member**: a company in it. **Operator**: the party that relays the notes and computes the payments; it can read
  every note (LIMITS §1).
- **Sealed**: encrypted with ML-KEM-1024 (a post-quantum key-encapsulation scheme) under an epoch key, itself sealed to
  each member's key registered on chain.
- **Statement**: the operator's signed list of an epoch's net payments. **`C`**: one number, a salted Poseidon hash,
  that commits to the epoch's obligations. **Co-signature**: each member's ML-DSA-87 (post-quantum) signature over `C`
  and the member list, given only after it recomputed `C` from the notes it opened.
- **STARK**: a hash-based proof (no trusted setup, no elliptic curve; it reveals nothing about the notes) that the
  statement's payments are the netting of the obligations behind `C`. **`NettingVerifierV4`** checks it, with every
  co-signature, on QoreChain's EVM. **Court v9** (`ClearingCourt`, holding each member's margin) locks or claims a
  payment only for a statement `NettingVerifierV4` proved.
- **`setoff-1`**: the rollup where payments settle. Each batch carries the operator's ML-DSA-87 signature (an
  **anchor**), and a **watchtower** can overturn a wrong batch with a fraud proof.

## One command (no key, under a minute)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge
```

It checks the six requirements from the chain (exit 0 when all pass): it verifies **every** anchor's ML-DSA-87
signature with `AnchorVerifier.verifyAnchor` and reads `pqc_verified` from each anchor's own transaction, lists every
withdrawal paid on L1, reads who submitted each unanchored batch, and lists each netting verifier's proven epochs.

## The current version: court v9 and `NettingVerifierV4`, in six transactions

EVM: `cast receipt <hash> --rpc-url https://evm-testnet.qore.host`; native: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`.

| # | Transaction | What it proves |
|---|---|---|
| 1 | `0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2` | Confidential epoch 37 (3 trading members, 18 obligations) proven by `NettingVerifierV4`: the STARK (120 distinct queries, salted leaves, bound to this verifier's address), the operator's signature over the statement and all three members' co-signatures over `C`, each checked with `pqcVerify` (21.4M gas) |
| 2 | `0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292` | Court v9 reverts epoch 37's `lock` before that proof (block 10,971,023); the receipt has no revert data, and replaying the call with `eth_call` at the block before returns `NettingNotProven` ([command](evidence/stark-onchain.md#replaying-a-refused-lock); `npm run proof:check` replays it); the same lock after the proof succeeds (`0x6dbd6b1b…94ba`) |
| 3 | `0x4ffb21ec5d028660d6903801db90a11462b7edb6553ebb2c5fb57c61f1f920c9` | A forged proof with every commitment consistent (all 1,320 Merkle paths open), signed by the operator and the members, refused by `NettingVerifierV4`. **On chain:** ProofProbeV4's `ProveRefused` event carries the selector `0x09bde339`, `InvalidProof()`. **Off chain, not recorded by the chain:** the TypeScript and Python verifiers, run on the same calldata, find that it fails at the out-of-domain check |
| 4 | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` | A fraud drill: our own `rogue` account (`qor1y7w5…d6wc`, a second bonded submitter we run only for drills) submitted forged batch 8, and our watchtower's fraud challenge was upheld in the next block (`rdk_fraud_upheld`, 500 QOR reward, the rogue's bond slashed). That our sentinel judged the batch while it was still in the mempool, 591 ms after seeing it, is from our sentinel's log ([drill 3, log](evidence/fraud-drill-3.md#sentinel-log)), not from the chain |
| 5 | `3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3` | A sealed obligation (epoch 1): unreadable without the epoch key, which is sealed to each member's registered ML-KEM-1024 key. It is a 4,850-byte post: sealed posts were not padded before epoch 14, so their size follows the memo; from epoch 14 every sealed post has one size, 5,223 bytes (LIMITS §18) |
| 6 | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` | Batch 0 with the operator's ML-DSA-87 anchor; its settlement receipt passes 6/6 checks, a tampered copy fails |

**Which epochs are proven** (`NettingProven` events; `npm run judge` prints them): <!-- n:netting.proven -->18<!-- /n --> so far, epochs
<!-- n:netting.ranges -->19–20, 24–29, 31, 33–37, 39–42<!-- /n -->. Not proven: <!-- n:netting.notProven -->1–18, 21–23, 30, 32, 38<!-- /n --> (why, epoch by
epoch: [History](docs/HISTORY.md#epochs-not-proven-and-why)). Largest on chain: demo epoch 40, 5 trading members and
36 obligations (`0xd07ad708dc4ad222681280555c3cc24d9d3a69733ba6b7c7b57ea9a2b4d25c60`, five co-signatures), then its
four payments locked.

## On chain and off chain

- **On chain:** the netting of the obligations every member attested to (STARK + every member's ML-DSA-87
  co-signature); the court's refusal of unproven statements; anchors (`pqcVerify` in Solidity); fraud proofs;
  withdrawals.
- **Off chain:** the debtors' signature on each obligation and decrypting it (members check both); that the operator
  relayed every obligation; confidential statement checks (members and the court's watchtowers, which hold the epoch key).

## Honest limits

- **Capacity is not usage.** The proof covers up to 8 trading members and 64 obligations (Foundry-tested); on chain so
  far: at most 5 and 36 (demo epoch 40).
- **Security figures.** V4: ≈ 125 bits classically (125.5: the birthday bound on the Poseidon commitment `C`, one
  251-bit field element; Keccak-256 alone gives 128); ≈ 83.6 bits against a quantum adversary, a heuristic (min of the
  FRI terms halved, Keccak-256 and `C` under BHT quantum collision search), not a proven bound
  ([derivation](docs/SECURITY.md)). Our code, reviewed internally ([audit](evidence/stark-audit.md)), not externally audited.
- **One operator, our machine.** The operator reads every obligation; every role runs on our machine except
  `watchtower-ci`, which runs on GitHub's runners with its own seed and no court seat. That seed is a GitHub Actions
  secret, and a local copy also stays on our machine, where it was generated: its infrastructure is independent of us,
  its key is not ([evidence](evidence/watchtower-ci.md)).
- **Key rotation is not enforced.** `MemberKeys` is deployed and demoed ([evidence](evidence/key-rotation.md)), but no
  court reads it yet: court v9 refuses a rotated key (`KeyChanged`).
- **The RISC Zero receipt is partial.** Epoch 19's receipt was proved without the debtors' signatures and names the
  guest image the verifiers pin (`prover/ONCHAIN_IMAGE_ID`), not the later Docker build in `prover/IMAGE_ID`.

Earlier versions (courts v1 to v8, verifiers v1 to V3, the older co-signature formats): [History](docs/HISTORY.md).
Details: [README](README.md) · [EVIDENCE](EVIDENCE.md) · [LIMITS](LIMITS.md) · [THREAT_MODEL](THREAT_MODEL.md) ·
[all claims re-checked](PROOF.md).

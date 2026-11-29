# Setoff: the judge's page

**In plain words.** Payment companies that owe each other record each debt as an encrypted note (an **obligation**)
that only the companies of that clearing round (an **epoch**) can read. Only the net amounts are paid, and a contract
on QoreChain's EVM checks a STARK (hash-based, no trusted setup, revealing nothing about the notes) that those payments
are the netting of the notes, **and checks, note by note, the debtor's ML-DSA-87 signature on it**, without seeing it.
Every signature the protocol checks is post-quantum (ML-DSA-87; native transactions carry a hybrid secp256k1 + ML-DSA signature, and the EVM relayer that only carries data signs classically); every encryption uses ML-KEM-1024 (with X25519 since epoch 19).
Terms: `C` is one salted Poseidon hash committing to the epoch's obligations; each obligation also has a **leaf** `L`
(a salted Poseidon hash of it) that its debtor signs; the **statement** is the operator's signed list of net payments.

## One command (no key, about a minute)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge
```

It checks the six requirements from the chain (exit 0 when all pass), verifies every anchor's ML-DSA-87 signature
with `AnchorVerifier.verifyAnchor`, lists each verifier's proven epochs, counts the debtor signatures checked on chain
per V5 epoch, decodes the court's recorded refusal, and reads key rotations from `MemberKeys`.

## The current version: court v10 and `NettingVerifierV5` (from epoch 43)

EVM: `cast receipt <hash> --rpc-url https://evm-testnet.qore.host`; native: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`.

| # | Transaction | What it proves |
|---|---|---|
| 1 | `0x56de493f991242a3f41b6fd4b8165678b7babd59d52ba69cb872e6e7c7426964` | **Confidential** epoch 43, **6 trading members, 30 obligations**, proven by `NettingVerifierV5`: the STARK (its public inputs include every obligation's leaf and debtor), the operator's statement signature and all six members' co-signatures over `C` (24.7M gas). Before it, **all 30 debtors' signatures over their obligations' leaves were checked with `pqcVerify`** in three `DebtorSignatures.attestLeaves` transactions (`0x1e2a7c45…abfa`, `0xbc8e9439…3537`, `0x695bb0e3…d836`); the proof is refused without them |
| 2 | `0x66b2b5b2d349f75681db91076b4393f560d684e4723b1dc8bfcef1f173df4ada` | Court v10 refuses epoch 43's `lock` before the proof, **reason on chain**: `RevertProbe`'s `CallRefused` event carries `NettingNotProven(0x86e7fb8b…2905)`; after the proof its five locks succeed (`0x471660fb…c708` …) |
| 3 | `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` | A forged debtor signature (member-b's key over member-a's leaf) refused: `BadDebtorSignature`; and the same staged proof without the debtors' signatures refused: `MissingDebtorSignature(0, …)` (`0x880ce88c…8a51`); both reasons in `CallRefused` events |
| 4 | `0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8` | **Key rotation enforced.** member-f rotated its ML-DSA-87 key on QoreChain (`401DC717…52B5`) and in `MemberKeys` for court v10 from epoch 44; epoch 44 (confidential, 6 members, 24 obligations) is proven with its new key (`0x0454c197…8f2d`), its old key is refused by the verifier (`0x3a55404f…430b`, `BadDebtorSignature`) and by the court (`0x424f8534…32ef`, `BadCosignature`), and the court locks its payment co-signed with the new key (`0x8bac6d94…72d4`) |
| 5 | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` | A fraud drill (our own `rogue` submitter's forged batch 8): our watchtower's challenge upheld in the next block (`rdk_fraud_upheld`, 500 QOR reward) |
| 6 | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` | Batch 0 with the operator's ML-DSA-87 anchor; its settlement receipt passes 6/6 checks, a tampered copy fails |

`python3 tools/stark_verify.py 43` (an independent Python verifier) rebuilds each V5 proof from its staging calldata and
re-checks the STARK and every ML-DSA-87 signature (operator, 6 members, 30 debtors) under `MemberKeys`' keys.
**Which epochs are proven** (`NettingProven`; `npm run judge` lists them): <!-- n:netting.proven -->21<!-- /n --> so far, epochs
<!-- n:netting.ranges -->19–20, 24–29, 31, 33–37, 39–45<!-- /n -->. Not proven: <!-- n:netting.notProven -->1–18, 21–23, 30, 32, 38<!-- /n -->
([why](docs/HISTORY.md#epochs-not-proven-and-why)). Court v9 / `NettingVerifierV4` (epochs 37–42) and earlier: [History](docs/HISTORY.md).

## On chain and off chain

- **On chain:** the netting of the obligations, each obligation's debtor ML-DSA-87 signature, every member's
  co-signature, keys judged by `MemberKeys` (rotation enforced); the court's refusals with their reasons; anchors
  (`pqcVerify` in Solidity); fraud proofs; withdrawals.
- **Off chain:** decrypting the obligations; that the operator relayed every obligation (inclusion); confidential
  statement checks by members and the court's watchtowers (they hold the epoch key).

## Honest limits

- **What V5 reveals:** each obligation's debtor (how many obligations each member owes in an epoch, not to whom or how
  much). **Capacity:** 8 members and 64 obligations (Foundry-tested); on chain so far at most 6 and 36.
- **Security figures** are V4's ([derivation](docs/SECURITY.md)): ≈ 125 bits classically, ≈ 83.6 against a quantum
  adversary as a heuristic, not a proven bound. Our code, reviewed internally, not externally audited.
- **One operator, our machine.** Members a–f now each have their own seed (a–c since epoch 44; until epoch 43 they
  derived from the operator's), but every role still runs on our machine except `watchtower-ci` (GitHub's runners, own
  seed; a local copy of its seed also stays here), which since court v10 holds one of the court's four watchtower seats.
- **Not enforced at lock:** court v10 locks a payment even if the debtor's margin is empty (the claim then pays what is
  there). The RISC Zero receipt (epoch 19) predates v2 obligations and covers no V5 epoch.

Details: [README](README.md) · [EVIDENCE](EVIDENCE.md) · [LIMITS](LIMITS.md) · [THREAT_MODEL](THREAT_MODEL.md) · [all claims re-checked](PROOF.md).

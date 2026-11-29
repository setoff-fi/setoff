# Setoff: the judge's page

Payment companies record what they owe each other as encrypted **obligations** that only the members of a clearing
round (an **epoch**) can read, and pay only the net. On QoreChain's EVM, `NettingVerifierV5` checks a STARK
(hash-based, no trusted setup, revealing nothing about the obligations) that the payments are their netting, and checks
each obligation's debtor ML-DSA-87 signature without seeing the obligation. **Coverage:**
<!-- n:netting.coverage -->23 of 48<!-- /n --> epochs proven on chain so far (not proven, with reasons:
[History](docs/HISTORY.md#epochs-not-proven-and-why)).

```
 sealed obligation (under an epoch key sealed to each member with ML-KEM-1024 + X25519)
        │  debtor signs its leaf L (a salted Poseidon hash of the obligation) with ML-DSA-87
        ▼
 every member recomputes C (one Poseidon commitment to all obligations) and co-signs C with ML-DSA-87
        │  operator signs the statement (the net payments) and proves the STARK
        ▼
 NettingVerifierV5 (EVM): STARK + operator + every member + every debtor signature, pqcVerify, keys from MemberKeys
        │  NettingProven
        ▼
 court v10 locks each payment against the debtor's margin (refused before the proof)
        ▼
 settlement on setoff-1: qledger transfers in a batch anchored with the operator's ML-DSA-87 signature
```

## One command (no key, about a minute)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge
```

It checks the six requirements from the chain (exit 0 when all pass): it lists **every** withdrawal paid on L1 and every
IBC exit, checks settlement receipts against the root the `AnchorRegistry` recorded on chain, lists the proven epochs and
reads `MemberKeys`.

## The live path: court v10 `0x0e057831…2a6f`, `NettingVerifierV5` `0x9bf73f42…d1b9`

EVM: `cast receipt <hash> --rpc-url https://evm-testnet.qore.host`; native: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`.

| # | Transaction | What it proves |
|---|---|---|
| 1 | `0x0454c197ffa4d1dd0205c9dcffc674af1b2546f46dcba81ac19af5f0e0028f2d` | **Confidential epoch 44, 6 trading members, each on its own seed, 24 obligations**: STARK, operator, six co-signatures over `C`, and the 24 debtor signatures attested before it (`0x60e3cd8a…05cc`, `0x337ad0f6…ca3f`, `0x41c7e064…0bcb`), 24.6M gas |
| 2 | `0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8` | **Key rotation enforced**: member-f's key rotated on QoreChain (`401DC717…52B5`) and in `MemberKeys` from epoch 44; its old key refused by the verifier (`0x3a55404f…430b`, `BadDebtorSignature`) and the court (`0x424f8534…32ef`, `BadCosignature`); its new key's lock accepted (`0x8bac6d94…72d4`) |
| 3 | `0x56de493f991242a3f41b6fd4b8165678b7babd59d52ba69cb872e6e7c7426964` | Confidential epoch 43, **30 debtor signatures** checked with `pqcVerify` (`0x1e2a7c45…abfa`, `0xbc8e9439…3537`, `0x695bb0e3…d836`) and six co-signatures. Disclosed: in epoch 43, member-a, b and c still derived from the operator's seed; from epoch 44 they have their own |
| 4 | `0x66b2b5b2d349f75681db91076b4393f560d684e4723b1dc8bfcef1f173df4ada` | Court v10 refuses epoch 43's `lock` before the proof; the reason is on chain (`RevertProbe`'s `CallRefused`: `NettingNotProven`) |
| 5 | `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` | A forged debtor signature refused (`BadDebtorSignature`); the proof without the debtors' signatures refused (`0x880ce88c…8a51`, `MissingDebtorSignature`) |
| 6 | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` | Fraud drill (our own `rogue` submitter's forged batch 8): our watchtower's challenge upheld in the next block, 500 QOR reward |
| 7 | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` · `0x10c10e56…a129` | Batch 0 anchored with ML-DSA-87; its settlement receipt passes 6/6 and its root is the one the `AnchorRegistry` recorded (`0x6c8fc7cc…e6b1`), attested final by both watchtowers; a tampered copy fails |
| 8 | `8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34` · `FD7E260C…A9DE` | Batch 74's three withdrawals, each executed by its member (member-d, member-e, own seeds) with a two-hash Merkle path (`E0BB9A8C…4016`, `851CC8F5…766C`); 1 QOR of them sent to Osmosis testnet over IBC `channel-1`. 53 paid so far ([all](evidence/withdrawal.md)) |

`python3 tools/stark_verify.py 44`, a second, separate implementation (Python, by the same team), rebuilds a V5 proof
from its staging calldata and re-checks the STARK and every ML-DSA-87 signature under `MemberKeys`' keys.

## Honest limits

- **V5 reveals** each obligation's debtor (how many obligations each member owes, not to whom or how much). Capacity
  8 members and 64 obligations (Foundry-tested); on chain so far at most 6 and 36.
- **Security** ≈ 125 bits classically, ≈ 83.6 quantum as a heuristic ([derivation](docs/SECURITY.md#nettingverifierv5-the-live-verifier-term-by-term)); reviewed internally, not externally audited.
- **One team runs every role** on our machine, except `watchtower-ci` on GitHub's runners (own seed; a copy stays
  here). The EVM relayer signs with secp256k1: it carries transactions and holds the QOR in transit (margins it funds,
  watcher bonds before the `bond` call); only ML-DSA-87 signatures release margin or bond.
- Court v10 locks a payment even if the debtor's margin is empty (a claim pays what is there).

[README](README.md) · [EVIDENCE](EVIDENCE.md) · [LIMITS](LIMITS.md) · [THREAT_MODEL](THREAT_MODEL.md) · [PROOF](PROOF.md) · courts v1–v9: [History](docs/HISTORY.md)

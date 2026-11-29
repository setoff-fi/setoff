# Setoff: the judge's page

Payment providers seal what they owe each other with ML-KEM-1024 and settle only the net on `setoff-1`, a QoreChain
rollup; a STARK verified on QoreChain's EVM proves that the net is the netting of the obligations every member signed for.

## One command (no key, under a minute)

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge
```

It checks the six requirements from the chain (exit 0 when all pass), verifies **every** anchor's ML-DSA-87 signature with
`AnchorVerifier.verifyAnchor`, reads who submitted each unanchored batch, and lists each netting verifier's proven epochs.

## Six transactions (EVM: `cast receipt <hash> --rpc-url https://evm-testnet.qore.host`; native: `https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`)

| # | Transaction | What it proves |
|---|---|---|
| 1 | `0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2` | Confidential epoch 37 (3 trading members, 18 obligations) proven by `NettingVerifierV4` for court v9: the STARK (120 distinct queries, salted leaves, bound to this verifier's address), the operator's statement signature and all three members' cosign3 over `C`, each checked with `pqcVerify` (21.4M gas) |
| 2 | `0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292` | Court v9 reverts epoch 37's `lock` before that proof; the receipt has no revert data, and replaying the call with `eth_call` at the block before returns `NettingNotProven` ([command](evidence/stark-onchain.md#replaying-a-refused-lock); `npm run proof:check` replays it); the same lock after the proof succeeds (`0x6dbd6b1b…94ba`) |
| 3 | `0x4ffb21ec5d028660d6903801db90a11462b7edb6553ebb2c5fb57c61f1f920c9` | A forged V4 proof with every commitment consistent (all 1,320 Merkle paths open), signed by the operator and the members, refused by `NettingVerifierV4`: the chain records `InvalidProof` (ProofProbeV4's event); that it fails at the out-of-domain check is the finding of the TypeScript and Python verifiers on the same calldata |
| 4 | `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` | Our watchtower's fraud challenge of a forged batch, judged from the mempool, upheld (`rdk_fraud_upheld`, 500 QOR reward) |
| 5 | `3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3` | A sealed obligation: unreadable without the epoch key, which is sealed to each member's registered ML-KEM-1024 key |
| 6 | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` | Batch 0 with the operator's ML-DSA-87 anchor; its settlement receipt passes 6/6 checks, a tampered copy fails |

**Which epochs are proven** (`NettingProven` events; `npm run judge` prints them): <!-- n:netting.proven -->18<!-- /n --> so far, epochs <!-- n:netting.ranges -->19–20, 24–29, 31, 33–37, 39–42<!-- /n -->; from epoch 29 every member's co-signature is checked on chain. **Not proven** (<!-- n:netting.notProven -->1–18, 21–23, 30, 32, 38<!-- /n -->): 1–18 (before the first verifier),
21–23 (not proven under court v5), 30 (two co-signatures in the older form V2 refuses), 32 (no statement) and 38 (its
cosign3 name court v8, which V4 refuses). Largest on chain: demo epoch 40, 5 trading members and 36 obligations
(`0xd07ad708dc4ad222681280555c3cc24d9d3a69733ba6b7c7b57ea9a2b4d25c60`, five cosign3), then its four payments locked.
Earlier verifiers and courts: [History](docs/HISTORY.md).

## On chain and off chain

- **On chain:** the netting of the obligations every member attested to (STARK + every member's ML-DSA-87 cosign3);
  the court's refusal of unproven statements; anchors (`pqcVerify` in Solidity); fraud proofs; withdrawals.
- **Off chain:** the debtors' signature on each obligation and decrypting it (members check both); that the operator
  relayed every obligation; confidential statement checks (members and the court's watchtowers, which hold the epoch key).

## Honest limits

- **Capacity is not usage.** The AIR takes 8 trading members and 64 obligations (Foundry-tested); on chain so far:
  at most 5 and 36 (demo epoch 40).
- **Security figures.** V4: ≈ 125 bits classically (125.5: the birthday bound on the Poseidon commitment `C`, one
  251-bit field element; Keccak-256 alone gives 128); ≈ 83.6 bits against a quantum adversary, a heuristic (min of the
  FRI terms halved, Keccak-256 and `C` under BHT quantum collision search), not a proven bound
  ([derivation](docs/SECURITY.md)). Our code, reviewed internally ([audit](evidence/stark-audit.md)), not externally audited.
- **One operator, our machine.** The operator reads every obligation; every role runs on our machine except
  `watchtower-ci` (GitHub runners, own seed, no court seat).
- **Key rotation is not enforced.** `MemberKeys` is deployed and demoed ([evidence](evidence/key-rotation.md)), but no
  court reads it yet: court v9 refuses a rotated key (`KeyChanged`).
- **The RISC Zero receipt is partial.** Epoch 19's receipt was proved without the debtors' signatures and names the
  guest image the verifiers pin (`prover/ONCHAIN_IMAGE_ID`), not the later Docker build in `prover/IMAGE_ID`.

Details: [README](README.md) · [EVIDENCE](EVIDENCE.md) · [LIMITS](LIMITS.md) · [THREAT_MODEL](THREAT_MODEL.md) ·
[all claims re-checked](PROOF.md).

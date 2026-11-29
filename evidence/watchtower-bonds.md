# WatchtowerBond: watchers whose stake can be slashed

[`WatchtowerBond`](../contracts/src/WatchtowerBond.sol) at `0xb87c13c923ec887e7c1138c832669533f437551a` on
qorechain-diana (deploy `0xa7904c10998b62640dbd714d58c7b6cf617265f1675ccf7feefc9c0c55bd1de7`, block 10,979,860,
2,325,822 gas). It has no owner. Any account with a registered ML-DSA-87 key can bond QOR in it and post verdicts on rollup
batches, whatever its team. Anyone can slash a bond with evidence that the contract checks itself.

## What a watcher signs

```
"SETOFF/v1/attest" ‖ u8 len ‖ chain_id ‖ u8 len ‖ rollup_id ‖ BE64(batch_index) ‖ u8 len ‖ state_root ‖ u8 verdict
```

`verdict` 1 means honest (the published state root is the one re-execution gives) and 2 means wrong. `npm run attest -- message <batch> <root> <honest|wrong>`
prints these bytes. `core/src/messages.ts` (`attestMessage`) builds them, and the Foundry and TypeScript tests share one
vector.

## The rules

| | What the contract checks |
|---|---|
| Bond | `bond(watcher)` is payable and anyone may fund it. The first bond reads the watcher's key from `pqcKeyStatus` (0x0a02): it must be registered, ML-DSA-87, 2,592 bytes, with **proof of possession**. The contract pins `keccak256(key)`. The minimum bond is 5 QOR. |
| Attest | `attest(rollup, batch, root, verdict, watcher, sig)`: the watcher must be bonded and not slashed, and the signature must pass `pqcVerify` (0x0a01) under its registry key, which must still be the pinned key. One attestation per (watcher, rollup, batch). Anyone may relay it. |
| Slash (a), equivocation | `slashEquivocation`: two attestations for one (rollup, batch) that differ in root or verdict, with **both** signatures checked by `pqcVerify` against the pinned key. The key comes from calldata (it must hash to the pin) or from the registry, so rotating the key on QoreChain after signing does not escape the slash. |
| Slash (b), anchor conflict | `slashAnchorConflict`: an attestation "honest" for a root other than the rollup creator's ML-DSA-87 anchor at that height, or "wrong" for that root. The anchor is read from the AnchorVerifier (creator key pinned) and the AnchorRegistry (creator = the operator, the account the RDK names as setoff-1's creator). Both must have it unconflicted and agree; otherwise the batch cannot be judged (`AnchorConflicted` / `NoAnchor`). |
| Payout | The reporter (`msg.sender`) gets 10% of the whole stake (bonded and unbonding). The other 90% goes to `0x…dEaD`, so a watcher gains nothing by reporting itself. A slashed watcher can never bond again. |
| Unbonding | `requestUnbond` needs the watcher's ML-DSA-87 signature of `"SETOFF/v1/unbond" ‖ u8 len ‖ chain_id ‖ contract ‖ watcher ‖ u256 amount ‖ BE64(nonce)`. The amount stays slashable for 3 days (259,200 s). `withdraw` then pays it to the watcher's own address, and anyone may trigger it. |

Foundry: [`contracts/test/WatchtowerBond.t.sol`](../contracts/test/WatchtowerBond.t.sol), 25 tests. They cover an honest
attestation, equivocation on the root and on the verdict, a conflicting anchor ("honest" to another root, "wrong" to the
anchored root), a bad signature (on attest, on either half of the evidence, on unbonding), no proof of possession, an
unregistered key, unbonding (the delay, payout to the watcher, stake still slashable while unbonding, nonces, replay), a
rotated key, a conflicted anchor, a disagreeing second anchor source, and an inactive precompile failing closed. Core:
[`core/test/attest.test.ts`](../core/test/attest.test.ts).

## Our watchtowers' bonds (29 Nov 2026)

Each watchtower first sent the amount **from its own balance** to the relayer, in a native `MsgSend` whose memo names
the contract and the watcher. The relayer then called `bond(watcher)` with that value. The relayer pays gas and passes
the value on. Only the watcher's key can attest or unbond.

| Watcher | Bond | MsgSend from the watcher | `bond` |
|---|---|---|---|
| watchtower-3 `qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr` (`0xb90e43…ab50`) | 50 QOR | `740062C46CCC098A284F2B090B91B4C0D00B8DC776E68974DE64DEB3C70CB513` | `0x7c0165c116ae23e4725a2bd0b8ecc564a8f349ecd8c5f88164a844f0f1784821` |
| watchtower-4 `qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h` (`0xf9769f…9c90`) | 50 QOR | `F07C89D8E8A9B656638D002D2D79C42FC16BA47441CCA7D4F9D21E0DEB6905DF` | `0x8e7d8dd2b87a76157149d9d53dde721986601ff750be536e5b490415e65394cf` |
| watchtower-ci `qor1604alu0kh9xe37yvay4cvmcx8q6xc0q4lhh6z5` (`0xd3ebdf…3c15`) | 40 QOR | `06DEE94EDF1DDF2912869CED792B64175200548963FBBD1E491C54AE00DB5DB4` | `0x0f6ce34806ccd7bfdde2bfb14aff2e7cde6652d23f9b7a264f14881a55f4fac1` |

## Attestations posted on chain

Every daemon cycle (30 minutes), watchtower-3 and watchtower-4 re-execute setoff-1 from the public inbox and sign their
verdict on the two newest batches they have not attested yet. The relayer posts each one with `attest`
(`ops/src/watchtower.ts` step 4, `ops/src/attest.ts`). watchtower-ci runs on GitHub's runners and holds no EVM key. Each
run, it signs the same verdict from its own re-execution and posts it in the inbox as a kind-13 post. watchtower-3 then
relays it to the contract, and any account could do the same, because the contract checks the signature. The first ones:

| Batch | Root | watchtower-3 | watchtower-4 | watchtower-ci (inbox post, then `attest`) |
|---|---|---|---|---|
| 73 | `0xbd0da9ff…cabc` honest | `0x3138cbb5…6631` | `0x97581716…6518` | `CB69261E…E8E3A1`, `0x326b4252…758f` |
| 74 | `0x040f1607…e66e` honest | `0x232836aa…baf8` | `0x560ac1f3…d1a3` | `66843590…92F826`, `0x121b4a3c…cd89` |
| 75 | `0x780b528d…e82f` honest | `0x5675e123…7fa9` | `0x2d087a0c…8269` | |
| 76 | `0xdc92a8dd…9a63` honest | `0x23ca0b1c…57f5` | `0x0d8f1067…5c61` | |

The next daemon cycle, with no hand involved, attested batches 79 and 78 for both: watchtower-3 `0x944f784e…b900` and
`0xba9157af…ac07`, watchtower-4 `0x2f8920b2…b153` and `0x41a7f34e…cb84`. Batch 77 was never attested, because each
round takes only the two newest batches.

watchtower-ci's posts came from workflow run 46286587592 (on demand, 29 Nov 16:54 UTC). Since then the scheduled runs
(minutes 7 and 37) post its next ones. Each `attest` used 750,000 gas. `npm run attest -- status` reads the bonds and
counts from the chain.

## A slash on chain: a throwaway watcher that equivocates

`npm run attest -- demo` uses a throwaway account, `qor1k0vxuzewj0dge307tke62mq375q5t22qmq6y3x`
(`0xb3d86e0b2e93da8cc5fe5db3a56c11f50145a940`). Its fresh seed is in `~/.config/setoff/watcher-test.mnemonic` (mode
600), was never printed, and no Setoff role derives from it. Record: [`watchtower-bonds.json`](watchtower-bonds.json).

| Step | Transaction | Result |
|---|---|---|
| Register its ML-DSA-87 key with proof of possession (key hash `0x8405fc41…805a`) | native, on first use | `pqcKeyStatus`: registered, possession proven |
| Fund the bond from its own balance | `25D2D5FBA8DB3B7407ADF3A106AD7B047DE2DA66B377B4659E5609F910B0A623` | 6 QOR to the relayer |
| `bond` 6 QOR | `0xd71f63469a567f7f4e708842a0c4d682623d95b16815bd2083ee0ccf3b76eaf0` | bonded |
| `attest` batch 75, honest, root `0x780b528d…e82f` (its own re-execution) | `0xb77d59468d665de01dc6e6ab8796504821af4ccaf93c0bcd0e5cc7f97b24d6fc` | recorded |
| It signs a second attestation of batch 75: honest, root `0x780b528d…e8d0` (last byte flipped) | off chain | |
| **Refused:** the same evidence, with the second signature made by another key (the relayer's ML-DSA-87 key) | `0x33d3f81d691b6d353c2cbaced86e4ca24573550c1038136beccffbe9c9434247` | reverted, `BadSignature` (eth_call replay before sending) |
| **Slashed:** both signatures the watcher's, checked by `pqcVerify` | `0xfc200dc3bd240c86afb8f5af360e3db37cbcfb76b5155aecbd061aca4bb686d5` | `Slashed`: 6 QOR, 0.6 to the reporter (the relayer `0xf0bB…5080`), 5.4 to `0x…dEaD` (the burn address's balance rose 5.4 QOR across the slash) |
| After | eth_call | `slashed` true, bond 0. The same evidence: `NothingToSlash`. A new bond: `WatcherSlashed`. |

The two slash transactions used 1,250,000 gas each.

## What this does not show

- **Unbonding and withdrawal on chain.** They are only tested in Foundry. No bond has been withdrawn, so a payout from
  the contract to a native watcher's address has not been observed.
- **Rule (b) on chain.** The anchor-conflict slash is Foundry-tested only: none of our watchers has signed a verdict
  that contradicts an anchor.
- **Independence of the people.** watchtower-3, watchtower-4 and watchtower-ci are ours: their seeds are on our team
  machine (watchtower-ci's also as a GitHub secret). The contract is open to anyone, but every bond in it so far is ours.
  See LIMITS §19.

# AnchorRegistry: the post-quantum anchors of every rollup on qorechain-diana (28 Nov 2026)

[`AnchorRegistry`](../contracts/src/AnchorRegistry.sol) at `0x77c0b7128fe92b450cb0a87e98560749f549589d` (deploy tx
`0xd495152a9077a72156e7db635028412c8fbbed8583e0397a1699540df419e5fa`) is an owner-less, public notary. Anyone may record
the anchor of **any** rollup: the contract rebuilds the v2 anchor sign bytes, reads the creator's ML-DSA-87 key with
`pqcKeyStatus` and checks the signature with `pqcVerify`. A second validly signed root for the same rollup, creator and
height latches the entry as **conflicted** forever. An entry becomes **final** when a quorum of watchtowers (Setoff's two,
quorum 2) signs that the RDK batch finalized with that root.

`npm run registry -- record` recorded the latest three anchors of every active rollup on the chain:

**41 anchors from 16 rollups recorded after an on-chain `pqcVerify`; 35 of them (14 rollups) attested final by both watchtowers.** Every record so far was sent by our relayer; recording is open to anyone (`npm run registry -- stats` re-reads it). These are the counts of that run; the current
ones are in [`EVIDENCE.md`](../EVIDENCE.md#counts).

| Rollup | Anchors recorded | Example transaction |
|---|---|---|
| `setoff-1` | 3 | `0x96418130733f32be0ec68674b626f0932075f74e47d01ae0cf0bd0e1b3f85a0c` |
| `wicketgate-pay` | 3 | `0x7a66ca96257a62d62c36e45e73ede153e6883b5204a4bd69a4af4eb1d6704bc9` |
| `vigil-pay-1` | 3 | `0x2ce000d9dd31934e4b4dd425bff5225ab859e5366da500b68dffffb377b4332e` |
| `vigil-1` | 3 | `0x2c87140fb2d4642bddc44474fd9d453d2ef355b6d2c7c85680adda72f7f03c63` |
| `sealed-scouts-1` | 1+ | `0xd42795e839f85980d35b6c0b230c1f845ca4dc63696f5d4864b1f8b8edeb2e10` |
| `skyproof-1` | 3 | `0xe8b2b77023aab8c93963ac32eca3237c56e7faad1d05abdbaf3b681c07dac428` |
| `tree-rings` | 3 | `0xe542c3e0ff8cfd754a0706ecfd8409528893ec24c596d8fc83125db4f8c90d85` |
| `veil-pay-1` | 3 | `0x6333ec2cb59a4de3da7f5ec4e6d678df48efbfe90ed9e95d3c62f151190bc2a3` |
| `veilbooks-rail` | 2 | `0x0c50b1f0e00eaa8881df92aee06471a4db9d5bdd71c1c1f6ab75ad363ec8045e` |
| … and the other active rollups | | see `npm run registry -- record` output |

Finality attestations (both watchtowers, ML-DSA-87, checked on chain), for example `wicketgate-pay` #40
`0xf57c019ed0f146d3c2e98d6c4a059bcd908ce1b32a004693176cb83385f3f975` and `vigil-pay-1` #48
`0x4517c96c6b9de0d5d4ac0a02b1cfe9dbf531f9969ca1df871672ac2284136c58`.

Any contract on the EVM lane can now ask `isFinal(layerId, creator, height)` for any rollup on the network instead of
trusting an off-chain receipt. The rollup → creator binding is not readable on the EVM, so consumers check the creator
against `/qorechain/rdk/v1/rollup/<id>`; entries are keyed by creator, so a forger can only record under its own key.

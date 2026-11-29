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

## setoff-1: the notary kept current

Until 29 Nov the registry held three `setoff-1` anchors (#12–#14, none final): `record` takes each rollup's latest three
and was run by hand. Now every daemon cycle runs `npm run registry -- setoff`, which records `setoff-1`'s newest anchors
not yet recorded (pqcVerify in the contract) and has both watchtowers attest final each recorded one whose RDK batch
finalized with that root. Batch 0 (whose receipt the judge checks) and batches 2 and 27 (withdrawals PROOF.md cites) were
backfilled.

| Anchor | Recorded | Attested final (2 of 2 watchtowers) |
|---|---|---|
| #0 | `0x6c8fc7cc5e8597b85761564de34672ec6e8450bb9753247b74ab9b89b019e6b1` | `0x10c10e56978b9e24d0b6d751c22117d47f5cb005f623df81f7aee61a8f3ca129` |
| #2 | `0x2e0103372ebddbce8250472cf850df40e49575c1fbc1c40bc669e28d72157b59` | `0xee4b462cd08f672877514eac88fbab53d0547f2ff101d74ddb57005bb4ac52ab` |
| #27 | `0x53ff47db0284255982c663e8bdef46f68c9ed866cec7d16eb0ce6967bfa4bf2a` | `0xb5c73a8a4792ec77f3e1714ddf0e5bcc6df959836286f7180ad74dbcf27ef8d2` |
| #71 | `0x52373ffb36e6135f9d716ad431ac716a3ba2ea2f7ff6f90771f5eebbc3d39067` | |
| #72 | `0xf1905798953c8cf177fe9d2b11fc00cd284f2a0dfd35d198ec1ffaab37b3ca24` | `0xb374124b509e0d7a67006b02c448cebf0382822f8b2e27c93cc6d23850aeee45` |
| #73 | `0x334820969a7a64428e1bb2d968753e6e7a33182d5d6792d4199ade6be70ed6be` | `0xf7c421fc4c403ce9289c07bd835b69ff3339590e4ed350f1a244f95a42114ce9` |
| #74 (three withdrawals) | `0x11c05728a100e7a5fce820910db37ce8f3fdfa6c8f1ef74a3f2e42c367622859` | `0x45f3928b7827d97ec2d6fdeca5fc984bb41ffa471265f760e7f247ade8810870` |
| #80–#83 | `0x2a73a157…bbdf`, `0x28b39909…e164`, `0xe7782de0…1edf`, `0xd3334ab1…05fb` | after their challenge window |

**Receipts read the registered root.** `npm run judge` (requirement 3) rebuilds batch 0's settlement receipt, verifies it
against chain state, then reads `anchorOf("setoff-1", creator, 0)` from the registry: the registered root must equal the
receipt's (and the tampered copy's must not); it does the same for the newest finalized batch the registry holds (run of
29 Nov 18:10 UTC: #74, final). `npm run verify` checks every finalized batch's receipt against its registry entry where
one exists and lists those not registered.

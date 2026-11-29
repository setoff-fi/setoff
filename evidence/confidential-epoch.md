# Demo epochs and confidential epochs

The observer's QoreSeal seed is published on purpose (`deployments/qorechain-diana.json`) so that anyone can open the
**demo epochs** (2–6) and check the private layer themselves. That makes those epochs readable by everyone, which is the
point of a demo, not of a clearing house.

**Confidential epochs** leave the observer out: `OBSERVERS= npm run epoch -- open`. Their key is sealed only to the
trading members and the two watchtowers. Epoch 1 (before the observer existed) and epoch 7 are confidential; with the
published observer key, `npm run verify` reports them as not readable.

## Epoch 7 (28 Nov 2026), confidential

| Step | Transaction |
|---|---|
| `EPOCH_OPEN 7`: members a, b, c; watchtowers; **no observer** | `CD0046771FA20B78B1A09074655FC816E4D80D9B52F74814C62FAD83D595CBFE` |
| Epoch key → member-a, member-b, member-c, watchtower, watchtower-2 (five ML-KEM-1024 envelopes, nothing else) | `D85F88C3…C750`, `5DFEA3DB…164A`, `EE49196C…4312`, `67D6B54E…3F1F`, `FFE11605…FAEE8` |
| Two sealed obligations | `3EFCBE375150F16D020E9217BDC12AA3E5624F6015FF1DDBD2CC13DA19F5CD8A`, `C9D6C59B3A0D3E0983FFE21A38A2229B962983E489169FC449BD4B4F0CFEA61F` |
| Three co-signatures for court v4 | `3B202697…9540`, `3D2AFD69…7BC1`, `0793C3BA…0801` |
| member-a's net transfers; batch 12 | `AD37CCD5E8186A97D28BD36D661924B8FA5B47D645BCE2B2A2BC66B75F551C30`, `5F6AF6A9082E7629905B2566806AD6A06B6517F6A822638880B268EFAED8C9C2` |

## Padding: one size for every sealed obligation (from epoch 14)

Before epoch 14 a sealed obligation's size followed its memo length (epochs 1 to 13 were sealed unpadded, and those
sizes stay on chain: epoch 1's sealed obligation `3EEB1806…B5C3` is 4,850 bytes); from epoch 14 the plaintext is padded
to 5,120 bytes, so every sealed post has the same size (5,223 bytes). Read back from the inbox:

```
epoch 12: sealed post sizes 4850, 4848, 4849, 4841, 4847
epoch 13: sealed post sizes 4893, 4887, 4883, 4882, 4898
epoch 14: sealed post sizes 5223                      (all five)
```

## Hybrid epoch keys: ML-KEM-1024 + X25519 (from epoch 19)

On 28 Nov 21:04 UTC every recipient (members, the three watchtowers, the observer) posted a seal card: its X25519 key,
bound to its registered ML-KEM-1024 key by SHA3-256 and signed with its ML-DSA-87 key (`docs/PROTOCOL.md` §3.11; cards
`18019AB7…06F0`, `C6086D1C…7269`, `5AAEBD0F…88F1`, `1CB27DB3…026F`, `314DA60E…9206`, `B0B240E4…977A`, `36C3C60E…68B6`).
From then on the operator seals each recipient's epoch key in QoreSeal's hybrid mode. Read back from the inbox:

```
epoch 18: mlkem  1,766 B per epoch-key post (x7)
epoch 19: hybrid 1,798 B per epoch-key post (x6, a confidential epoch: no observer)
```

The 32 extra bytes are the X25519 ephemeral key in each envelope: the epoch key stays safe if either ML-KEM-1024 or
X25519 holds.

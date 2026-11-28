# ClearingCourt on qorechain-diana (EVM chain 9800)

`0xa0d0254976df3a71cd7b169b0719b157826b6366`, deployed 28 Nov 2026 in tx
`0xe4439fc42a5633660c62527d2f78bcac095bdda932177f7b4ac36c01d67183d7` (block 10,916,509). Dispute window and
withdrawal delay: 4,200 s, longer than the rollup's 3,600 s challenge window, so a debtor who paid always has a
finalized batch and the watchtower's attestation before a claim can be executed.

A first deployment (`0x00aeb54b291ff49d92b920b798f7513521a8d847`) used a 600 s dispute window. That is shorter than
the challenge window: a paid debtor could have lost margin before its payment was final. It was never funded and is
retired.

The relayer `0xf0bB13b306Db54a66c6289a5B6C3189848875080` submits every court transaction from an EVM window scoped to
the court (`MsgOpenEVMWindow` with `allowed_targets = [court]`, tx `EA499DE6BFC72A4ACB6E579F450A20C67494A7F585977E6C45744FFD67626D57`).
It cannot authorize anything: margin moves only with the member's ML-DSA-87 signature, and claims only with the
operator's statement and the debtor's ML-DSA-87 co-signature.

| Step | Transaction |
|---|---|
| Operator bond 300 QOR | `0xaa6a6416ff64a46ea34a76cbc2923f49a534fe1592d7fc15e798946eac56b763` |
| Margin 40 QOR for member-a | `0x9e9944029e0559f45fcb7058128cf69a3c68b33dc373482b6c587cb8c4899d24` |
| Margin 40 QOR for member-b | `0xf3cefbcea7e8a24de242e39944c729204fc1498dbf3b4dc2d39dcb04076176ae` |
| Margin 40 QOR for member-c | `0xbc49e2c3b3ef5651d48ed7092911f76f04078a1f470609d60bd7c0f52ddd1478` |
| Equivocation slash (epoch 2) | `0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3` |
| member-c claims member-b's unpaid 5 QOR (epoch 2, payment #0): operator's statement + member-b's co-signature, both ML-DSA-87, checked with `pqcVerify` | `0xffc5a5b01ec59760273f6ef2827b623d5d58cc8961a7180f9944b370ff05074f` |
| member-a requests a 15 QOR margin withdrawal, signed with its ML-DSA-87 key and carried by the relayer | `0x115929b7c2c01b344ee26f033159fa08b3d69076a137d03e1d2f01f62546e2f8` |

Rejected by the court (simulated with `eth_call`, no transaction): a withdrawal of member-a's margin signed with
member-c's ML-DSA-87 key → `BadMemberSignature`; member-a's own request replayed with nonce 0 → `BadNonce`.

## Payment attestations and a disproved claim

| Step | Transaction |
|---|---|
| Watchtower `PAID` (ML-DSA-87) for epoch 1 payment #0, batch 0 | `A8F6F177D1231D7F83141973327DF1F0DC622A0988E0AE8EAC33B4577B2961B6` |
| Watchtower `PAID` for epoch 1 payment #1, batch 0 | `7C206971B5D640F2FE86724197D5BEE606A5C87C9BC2528A489530AF0E7CB016` |
| Watchtower `PAID` for epoch 2 payment #1 (member-a's 7.5 QOR), batch 3 | `415BA61203A96FF8CD182F9305B1E94E263490815D57B4653CEACE49985D25AD` |
| A claim against member-a for epoch 2 payment #1, which it **did** pay | `0x15cf6e1c665c5ff652bc7fbb1e3d9a10a5fccfbde9bb4c8cd5f507b6694da69c` |
| `disprove` with the watchtower's attestation (checked with `pqcVerify`): the claim is cancelled, member-a's margin untouched | `0x71c20380da0325eaa33ccba75e24e7ea012cf8357c6dc4a923713f3c9f346b29` |

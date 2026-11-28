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

# Q-Day twin: a stolen classical key against a classical contract, and against Setoff (28 Nov 2026)

`npm run qday` in `ops/` (raw output in [`qday-twin.json`](qday-twin.json)).

On Q-Day, a large quantum computer running Shor's algorithm turns any secp256k1 **public** key into its private key.
Every account that has signed once has published its public key. We simulate that step classically: the demo
member's key is deliberately drawn below 2^40, so a baby-step giant-step search recovers it from the public key on a
laptop. A real 256-bit key is out of reach of that search, and within reach of Shor's algorithm; everything after the
recovery is exactly what a quantum attacker would do.

## 1. A classical contract is drained

[`ClassicalTwinCourt`](../contracts/demo/ClassicalTwinCourt.sol) is a **demo-only** twin of the ClearingCourt's margin
withdrawal, authorised by `ecrecover` instead of ML-DSA-87. It is not part of Setoff.

| Step | Transaction |
|---|---|
| Twin deployed at `0x7ba919F04EF73aC1541Fcc83DF6E7D5084f437cB` | `0x665b0f2da4aabf30064e1e71790111f3f5e93b1837c03f584369a765c109b76b` |
| 5 QOR of margin for the demo member `0x640CbAB49871e23fa47b06CD140D0be0a0DFB88C` | `0xcb0399d3d612ce1da65fb24380ba16c7c59bd257c47ec9643996b6354f718eb6` |
| The member withdraws 1 QOR to itself: a normal, signed action that publishes its public key | `0xb2ce5b92635de9344aac24e196ab5e7fba0c1bd7aecabd48e37f6e50461091f2` |
| The attacker recovers the public key from that transaction, then the private key (**36.1 s**, 2^40 search) | — |
| The attacker signs a withdrawal of the remaining **4 QOR to its own address** `0x254cfe4f68a03111a9eed7925e49de9fa3e0a0cf`; the contract accepts it | `0xe053e12d1c1fae41a19a5aa2f14ab84099ef958f8130b5c7f5c7d144bada1022` |

## 2. The same attack on Setoff fails

The attacker now holds member-a's secp256k1 key (in the demo we simply use it, as Shor's algorithm would give it).

| Attempt | Result |
|---|---|
| ClearingCourt v4 `0xCed7212d62f89582f2C13C8cc0c0C8c0EB19a5Ab`: a 40 QOR margin withdrawal for member-a, signed with member-a's secp256k1 key (simulated with `eth_call`) | refused: `BadSignatureLength()` from [`Pqc.sol`](../contracts/src/Pqc.sol). The court only accepts a 4,627-byte ML-DSA-87 signature, checked by `pqcVerify` against member-a's pinned key |
| Native lane: a `MsgSend` from member-a signed with secp256k1 only | refused by the chain, **code 20 (pqc)**: "account qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts has a registered PQC key and must include the hybrid signature extension (hybrid mode: required)" |

Every Setoff action that moves value or binds a member (obligations, co-signatures, statements, attestations, margin,
bond, the operator's anchors) is signed with ML-DSA-87; the qledger-v1 settlement transfers with ML-DSA-44. A stolen
member's or operator's classical key moves nothing out of the court or on the native lane. One classical key does hold
QOR: the EVM relayer's secp256k1 key (`0xf0bB13b3…5080`). It carries the court's transactions, funded the demo's
margins (LIMITS §7), and holds a watcher's bond QOR between the watcher's `MsgSend` and the `bond` call (LIMITS §19).
Stolen, it could keep its own balance and funds in transit, and withhold or reorder transactions; it cannot withdraw
margin or a bond, which only an ML-DSA-87 signature releases (T10).

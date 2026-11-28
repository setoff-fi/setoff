# watchtower-3: a watchtower with its own seed

Every other Setoff role derives from one shared testnet seed. `watchtower-3` (`qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr`)
derives from **its own** seed (`~/.config/setoff/watchtower-3.mnemonic`, generated separately, mode 600), so none of its
keys (ML-DSA-87 account key, ML-KEM-1024 seal key, qledger key) can be derived from the shared seed. It is still run by
us, on the same machine. It was not in the quorum set of courts v3–v4; it is one of the three watchtowers of court v5
(quorum 2), whose set is fixed at deployment; see LIMITS §4.

| Step | Transaction |
|---|---|
| Funded with 120 QOR | `7F46185C5E55682B94CC5166BCD4BEE0E8C11FC7C6B419B8D84BB2A681C4D810` |
| ML-DSA-87 key registered with proof of possession (`algorithm_id` 1, `possession_proven` true) | on first connection |
| ML-KEM-1024 key registered in the KEM registry | `24B3A06FE4E5784C9CF5B65BB8CD5F041C8B9E1E890609C9E105AC812471F01B` |
| **First round, on its own key: the operator's two statements for epoch 2 found in the public inbox, signed equivocation alert posted** | `9F216D98E14EBDA4AAABE8DBB4C276F1408D009AB125BC4B71CB6D282E455B6F` |
| Epoch 10 opened with watchtower-3 as a member; its epoch key sealed to its **registered** ML-KEM-1024 key | `BA1223E59BEEFF5F36FA9FD6AB4F42710541F9DC8BA36A1404ADFA22FD3FCF1A` (opening) |

Replayed as watchtower-3:

```
epoch 9:  readable false                                   (it was not a member yet)
epoch 10: readable true, 8 valid obligations, statement recomputed from them: matches
```

## Incident during setup (fixed)

The first setup run signed watchtower-3's KEM registration with the **operator's** account: `connectRole` derived the
signer at the role's index in the shared seed, and a role with its own seed uses index 0, which in the shared seed is the
operator. Transaction `E31C3CB0790B2BD63390ADACCD860A32C61D15A5E114965A674096CA0A94CCB9` therefore replaced the
operator's registered ML-KEM-1024 key with watchtower-3's for about two minutes. No funds moved and nothing read the
operator's KEM key in that time (the operator never receives sealed epoch keys; members and watchtowers do). Fixed:

- `connectRole` now derives the signer from the role's own seed and **refuses to sign** if the signer's address is not
  the role's address (`ops/src/chain.ts`);
- the operator's own key re-registered: `1CE31D49B46D0B8626728C1A2FB75FB11617A389943FA88C57D937E641CBF2F2`;
- watchtower-3's key registered from its own account: `24B3A06F…F01B` (above).

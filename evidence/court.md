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
| the relayer submits member-c's claim on member-b's unpaid 5 QOR (epoch 2, payment #0; anyone may submit, the contract pays member-c): operator's statement + member-b's co-signature, both ML-DSA-87, checked with `pqcVerify` | `0xffc5a5b01ec59760273f6ef2827b623d5d58cc8961a7180f9944b370ff05074f` |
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

## ClearingCourt v3: two watchtowers, quorum 2

`0x1b7aad7641a6417006fb50d74eddaf2978726bc1` (tx `0x6b40aaf2b4014b89718364b7700ce682aede54bcd19320f424458ce1f23e5c6e`).
A claim is disproved only with PAID attestations from two distinct watchtowers (`watchtower` and `watchtower-2`), each
checked with `pqcVerify`. v2 stays as the record of epochs 1–2.

| Step | Transaction |
|---|---|
| Operator bond 300 QOR | `0x409232bd3a7ae3c338115d47f099bb75ce69fb3c0ba4cb4df9e33e4d972c28c7` |
| Margins 40 QOR for member-a, -b, -c | `0x9d1b04a312b1ad33b9bf6a25ba7083258d58695fbd782f75b10d2bd71785c57d`, `0x44cedeedc526cd1ba9ae957a86ccce00937b4320286b37b3a3307fdc7641c2ff`, `0x82d605376c57261bf92d9bf6ace3a4ba01f98274045e7b197e715c8feef9f48e` |
| Epoch 5: claim against member-a, who paid its 7 QOR | `0x50bf1f1a06e2c057c2d40194b3e01835e3c724e9692d3db36f362a646b7a27b5` |
| Epoch 5: claim against member-c, who did not pay its 2 QOR | `0x9fb4972edb06ed159e2c6ec306981f55951f624ad85468bddbf994cea313257d` |

## ClearingCourt v4 (after the red-team round)

`0xCed7212d62f89582f2C13C8cc0c0C8c0EB19a5Ab`, deployed with `forge create` (tx
`0x8e0d5e569973882563e75234fb2c3a47c0889d9852a261be9f608259421f49f1`). The constructor reads and pins the operator's and
both watchtowers' ML-DSA-87 keys with `pqcKeyStatus`; a member's key is pinned at its first deposit. Co-signatures name
the court; a claim is accepted only within 24 h after `settleBy`; margin can be locked until then; an equivocation slash
pays the reporter 10% and burns 90%; creditors are paid by pull.

| Step | Transaction |
|---|---|
| Relayer window scoped to v4, v3, v2 and the AnchorVerifier | `09013B14B7D0C4E99D0563B325511E6007342CE84525FA2F815DC29CC2487FD0` |
| Operator bond 300 QOR | `0xda1115b3230ff0fd23ee639f673b976c43376e25b9cddd920be694ae3fb9db9e` |
| member-a margin 40 QOR (key pinned) | `0x153b47a01e71f25daabadd379b21f09ea4ba1b28e5f92e9f5484683a314c2deb` |
| member-b margin 40 QOR (key pinned) | `0x5600cfb65f1d93fe3b024db0d8d2bb107ba0b966fe5a9fd3a57ab94407002a24` |
| member-c margin 40 QOR (key pinned) | `0x24e14db003b8a2f77388b0838a73a7828b11dce154af27c1ee571aa506da5f43` |

## Court v4: the equivocation slash burns 90%

Epoch 2's two operator statements are public in the inbox and the operator's key is pinned in v4, so the same evidence
slashes the operator's bond in v4 too: an operator caught signing two statements for one epoch can be slashed in any
court that holds its bond.

| Step | Transaction |
|---|---|
| `slashEquivocation` on v4 with epoch 2's two statements (ML-DSA-87, checked with `pqcVerify` against the pinned key): 300 QOR bond → 30 QOR to the reporter, 270 QOR to `0x…dEaD` | `0xeec5c85fe912ad3e7596127f961c15d1db7e40e23f229529e6b3fe13d8e384c4` |

## Epoch 5 on court v3: a transfer that never executed is not a payment

member-a posted a 7 QOR qledger transfer for epoch 5 that its ledger account could not fund; the ledger skipped it.
Both watchtowers, which count only transfers that executed (red-team fix C1), refused to attest it, so no disproof
exists and the creditor's claim stands; it is executed from member-a's margin after the dispute window:
`execute` on v3 → `0xc3412a8d73e2d7e976db7fa2e83081ffb8c5bb1bb6b340e63897372b38362a02` (member-a's margin 40 → 33 QOR, 7 QOR to the creditor, no claim left open). watchtower-2
alone then signed a false PAID for member-c's unpaid payment: the court refused it with `QuorumNotMet`.

## Court v4: the full cycle (epoch 6, and epoch 5's leftover claim)

Epoch 6 had two net payments: member-b paid its 6 QOR (inbox 106, batch 11), member-c did not pay its 3.5 QOR.
The creditor claimed both; the paid one was disproved by both watchtowers, the unpaid one was executed.

| Step | Transaction |
|---|---|
| Claim on payment #1 (member-b, 6 QOR) | `0x03581aeea0afd3ca5b33834e3cac2884fc6ad6590d05fa8d22a7679478ec46cb` |
| Claim on payment #0 (member-c, 3.5 QOR) | `0x9dc7f3b41858e2e3a89bc3e6843f58f440ea2243340ab54c1fba1657ca2999b9` |
| watchtower posts PAID for payment #1 once batch 11 is final (inbox post) | `DFE9E64B39B796621078AE42184E9EC9130AE0DD9F14726382EFD0FA273D8120` |
| watchtower-2 posts PAID for payment #1 (inbox post) | `94EA9D3B064E45A22BCDD8701403789C7941EE8420A8F3DD47C8280F98A931E2` |
| **Disproof with 2 of 2 attestations**, each checked with `pqcVerify`: the claim on the paid debtor is cancelled | `0x181db7306b1974698960b532febbdf5d356f201cb72ab107ee5f54553d8df256` |
| watchtower-2 alone signs PAID for member-c's unpaid payment: **reverted `QuorumNotMet`** | (simulated and refused, nothing on chain) |
| Execute after the dispute window: 3.5 QOR from member-c's margin to the creditor (credited as `owed`) | `0x50af1ff17f5288954899e66ea19e530a02cf40f8f9b00b9260b0162058f4bc0b` |
| The creditor collects (`withdrawOwed`, pull payment) | `0x4376c4996d0f6bf7c2bb9c7eacae58b83600d303557159b353cef615f19972cf` |
| Epoch 5's claim against member-a (unfunded transfer), executed on v4: margin 40 → 33 QOR | `0x5b57d3e29e22e86833da261722f50a18120b128a6c61d12c739c78ddd992be77` |

## Court v3's bond recovered before anyone else took it

Court v3 pays the whole bond to whoever reports an equivocation, and its statements do not name the court, so epoch 2's
public statements could slash v3's 300 QOR bond for anyone. We reported it ourselves first:
`slashEquivocation` on v3 → `0x81253a358f11af465bb2f13ff0ad696ce128953e434b2cdbd54ea918b10c2c58` (300 QOR back to our
relayer, bond 0). The v4 slash (`0xeec5c85f…`) is the same epoch-2 evidence replayed, not a new equivocation: an
operator key that has signed two statements for one epoch can be slashed in any court that holds its bond and accepts
that epoch. Court v5 binds statements to epochs it opened after its deployment.

## Court v5: old evidence cannot be replayed, an epoch slashes once, a lock freezes only its payment

An internal review on 28 Nov found that v4's bond could be slashed by anyone, forever, with epoch 2's public statements, and
that `lock` froze a member's whole margin. Court v5 (`contracts/src/ClearingCourt.sol`, tests `test/V5.t.sol`):

- `firstEpoch` (13): statements of earlier epochs, signed before the court existed, can neither be claimed nor slash its
  bond (`EpochBeforeCourt`);
- `equivocationSlashed[epoch]`: one epoch's evidence slashes once (`AlreadySlashed`), even after a new bond;
- `lock` freezes only the payment's amount (`lockedAmountOf`), released with `release` once the claim window closes or
  the claim is settled; the rest of the margin can leave;
- three watchtowers with a quorum of two, including `watchtower-3`, which has its own seed: one watchtower offline no
  longer blocks a disproof.

| Step | Transaction |
|---|---|
| Court v5 deployed at `0x9f4ab698bc49af261aec930a070ab687a6d5d535` (firstEpoch 13, watchtowers 2-of-3) | `0x23011ff9484992c6e28a8fa710b6a96b17d9eef8347825779a3c6ee8afab91d2` |
| Operator bond, 300 QOR | `0x5ec3def798824b2772d6a8a0e6e54f8cd7865dfd856e7cd9ffdc957c86a78118` |
| Margins, 40 QOR each (member-a, b, c) | `0xc1a924eb…5fa`, `0x7982a9d7…ce0`, `0xdc16b799…df4` |
| **Epoch 2's statements replayed against v5 (`eth_call` of the v4 slash calldata): reverted `EpochBeforeCourt(2, 13)`** | simulated, nothing on chain |
| Deployed bytecode equals the source (`npm run bytecode`) | — |

## Court v5: a fresh equivocation slashed, and the same evidence refused after a new bond

Epoch 17 (after v5's `firstEpoch` 13), as a drill: the operator signs a plan that overstates payment #0 by 5 QOR, then
the honest plan. The members recompute the plan from the sealed obligations and co-sign only the honest one; the
watchtower posts two signed alerts; the court takes the bond; a new bond cannot be slashed again with the same
statements.

| Step | Transaction |
|---|---|
| Epoch 17 opened; two obligations sealed (5,223-byte padded posts) | `53E1613C6CBD193232B1A912144D621B015103B24A5B1C615804BD8AF7866F06` |
| The false statement (payment #0 + 5 QOR), signed by the operator | `91D4979AE7D4C354FE8DB981E02A5740D3C06C7A16C68D26571323ACED22651C` |
| The honest statement, signed by the operator | `1C21E23669D1FFBCDAC65CD10C78049E408FE281A787CA9EA1E9B35A406DE712` |
| member-a, member-b, member-c co-sign the **honest** statement (`ec5cd40a…`), naming court v5 | `1E77B2EC…033D`, `4F3F4BA2…6F37`, `ABDF9F32…C709` |
| Watchtower ALERT: equivocation in epoch 17 | `75EB07B675698B78566B3C97D11A085F0ED3111CD71692D7B63AF2F62CC052FB` |
| Watchtower ALERT: the first statement does not match the obligations | `9186A4CCC960930BFC3B658D7EED7A2EB116F2EA2F78D21A11EF161831F5AEA6` |
| **`slashEquivocation` on v5: `EquivocationSlashed(epoch 17, 300 QOR)`, 30 QOR to the reporter, 270 QOR burned** | `0xb56ccb2e034d38d311516b26c060c0549646fecac8e9e324d25cdadf442befa6` |
| A new 300 QOR bond | `0x9d2770a5d7023854debc283f7ff05a618ea75811aa8e7c12eddc09c3cc39f1c8` |
| The same two statements again: **reverted `AlreadySlashed(17)`** | simulated, nothing on chain |

## Court v6: lock and claim require the netting proof

Court v6 (`contracts/src/ClearingCourt.sol`, tests `test/V6.t.sol` and `test/NettingVerifier.t.sol`) reads
`NettingVerifier.proven(sha256(statement))` in `lock` and `claim` and reverts `NettingNotProven` when it is false, before
any signature check; the verifier is an immutable constructor argument. v5's rules are unchanged (`firstEpoch`,
`AlreadySlashed`, per-payment locks, pinned keys); slashing, disproving and executing do not need the proof. Its
watchtower set is `watchtower-3` and `watchtower-4`, which have their own seeds, and `watchtower`, with a quorum of 2,
so every quorum includes an independently seeded key. Court v5 is history (`clearingCourtV5`), `NettingGate` is retired.

| Step | Transaction |
|---|---|
| Court v6 deployed at `0x0c5cd829c6d65dbcf01bce0a826f085a10928e26` (firstEpoch 25, nettingVerifier `0x49e3f5bd…d4b1`, 3,769,203 gas) | `0x423d4859b2d48a8c53f2a81bb9cb77bcfa5cc295511552a43584627e7a0f4cc7` |
| Operator bond, 300 QOR | `0x2fde55106171568606650ea53e14082c057320f69609bb7022a6d58ca7684ae8` |
| Margins, 40 QOR each (member-a, b, c) | `0xda08bc84…cefd`, `0x88aa884f…dd28`, `0x274613d0…9930` |
| Epoch 25 netting proven by the daemon (`proveStaged`) | `0x8bde4195a3ef3abced0fab02c8850a416633f19e915d1e57db29e33da10da7ae` |
| **`lock` of epoch 25 payment 0 on v6, statement proven: `MarginLocked`** (558,231 gas) | `0x7720f0abf80cc1dcd031fc6e0e869e70c6bd31bdebda6ec068c6618168cebfa3` |
| Deployed bytecode equals the source (`npm run bytecode`) | — |

**Epoch 26: one statement refused by v6 before its proof, accepted after** (demo epoch, 8 obligations, statement
`0x2fd1a30d…fe6f`, run by the daemon). The refusal's reason is established by an `eth_call` returning
`NettingNotProven` immediately before the transaction is sent (a reverted receipt keeps no revert data).

| Step | Transaction |
|---|---|
| **v6 `lock`, payment 0, before the proof: reverted, no revert data on chain (`NettingNotProven` by `eth_call` replay, [how](stark-onchain.md#replaying-a-refused-lock); claim C67)** (block 10961234) | `0xf9b764c131f3158594b2a6df51764306c7cdd0bb593a938fb90277378fe8a954` |
| `proveStaged` by the daemon: netting proven | `0xccdd73032291f1561c058985b0d20f65fd13a187e3e5a63023a07e52155c1251` |
| **v6 `lock`, payment 0, after the proof: `MarginLocked`** (claim C69) | `0x87a7a58c62f9790c01e99e1ad4abe5f290de841a3fec9c12c06f6a253549bf63` |

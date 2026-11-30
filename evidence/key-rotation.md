# Post-quantum key rotation on qorechain-diana (29 Nov 2026)

## Enforced by court v10 and NettingVerifierV5: member-f, from epoch 44

Court v10 (`0x0e057831…2a6f`) and NettingVerifierV5 (`0x9bf73f42…d1b9`, through `DebtorSignatures`) judge every
signature against `MemberKeys.keyHashFor(court v10, account, epoch, provenAt)`, not a pin kept forever
(docs/PROTOCOL.md §3.14). `member-f` is a trading member with its own seed (`~/.config/setoff/member-f.mnemonic`, mode
600, never printed; enrolled with `ops/src/enroll.ts`: 25 QOR `08D16D5B…C607`, ML-KEM-1024 key `039003AF…FB6A`, seal
card `FAFFEB3D…8DF6`, 20 QOR margin in court v10 `0x06398a47…9bd2`, which pinned its first key K1 there). It traded in
confidential epoch 43 under K1, then (`npm run rotate -- member member-f 44`):

| # | Step | Transaction | Result |
|---|---|---|---|
| 1 | `MsgRotatePQCKey` K1 → K2 on QoreChain (hybrid-signed with K1; both keys sign the chain's rotation bytes) | `401DC7179C80838C4636214368FE6C3D6AEECAA354299084CD5DB6E7EBA652B5` | `pqcKeyStatus` returns K2 (`0x846de245…2b6d`), possession proven |
| 2 | `MemberKeys.rotate(court v10, member-f, K1, 44, K1's signature)`; epoch 43 was already proven, so MemberKeys' floor for court v10 was 43 | `0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8` | `KeyRotated`, K2 from epoch 44 |
| 3 | `DebtorSignatures.rememberKey(K1)`: epoch 43's signatures stay checkable after the registry stopped returning K1 | `0x580e75da9369eb6e34ef423a3bc06a18d97b16ec0c936751940dbcd603b05654` | K1 (`0x71b8ea7b…e151`) stored by hash |
| 4 | confidential epoch 44 (6 trading members, 24 obligations): member-f's obligations and cosign3 signed with K2 | | |
| 5 | **refused**: member-f's epoch-44 leaf signed with K1, through RevertProbe | `0x3a55404f0ed636d1d8b505a8a842b2225abc32550220e7253f1e4a6429ad430b` | **`BadDebtorSignature`** (MemberKeys assigns K2 for epoch 44) |
| 6 | **accepted**: epoch 44 proven with member-f's 8 debtor signatures and its cosign3 under K2 | `0x0454c197ffa4d1dd0205c9dcffc674af1b2546f46dcba81ac19af5f0e0028f2d` | `NettingProven`, count 24 |
| 7 | **refused**: court v10 `lock` of member-f's payment 2 with a cosign3 signed by K1, through RevertProbe | `0x424f853478f333afe7e32b39f0cb8738a6c3f2527dd2c0f96509f9a5b41632ef` | **`BadCosignature`** |
| 8 | **accepted**: the same lock with member-f's posted cosign3 (K2) | `0x8bac6d948ff4859709b31dcc556163ba4ac68e7ba017e9203f05806abb3172d4` | `MarginLocked` |

Reads afterwards: `keyHashAt(court v10, member-f, 43)` = K1, `keyHashAt(…, 44)` = K2. `python3 tools/stark_verify.py 44`
re-verifies epoch 44's debtor signatures under K2 from `MemberKeys`. Records:
[`key-rotation-v10.json`](key-rotation-v10.json), [`stark/onchain-epoch-44.json`](stark/onchain-epoch-44.json).
What it does not show: a rotation of the operator or of a watchtower in court v10 (the same code path, Foundry-tested
in `contracts/test/NettingVerifierV5.t.sol`), nor recovery of a lost key (LIMITS §16).

## The first demo (court v8, a throwaway account): MemberKeys before any court read it


Courts v4 to v9 pin every account's ML-DSA-87 key on first use and refuse a rotated one with `KeyChanged`, so a member
or an operator that rotates its QoreChain key was locked out of its court. [`MemberKeys`](../contracts/src/MemberKeys.sol)
(docs/PROTOCOL.md §3.14) re-pins an account per court:

1. the account rotates its key on QoreChain (`MsgRotatePQCKey`, both keys sign the chain's rotation bytes);
2. the **old** key signs `"SETOFF/v1/rotate" | court | account | oldKeyHash | newKeyHash | effectiveEpoch` (128 bytes),
   checked with `pqcVerify` (0x0a01); the **new** key must be what `pqcKeyStatus` (0x0a02) returns for the account
   (registered, ML-DSA-87, possession proven).

This run used a **throwaway account** with its own fresh seed (`~/.config/setoff/rotation-test.mnemonic`, never
printed). It is not a Setoff role: no operator, member or watchtower key was touched, and court v8 has no pin for it
(`keyHashOf` = 0). Re-read:
`npm run rotate -- status qor1hm223kvedgdj8qr7wa9lz2d8jgtukkcztwerzr 0x5110226596f0365961902737a0cd34f43e4176d5`. Raw record: [`key-rotation.json`](key-rotation.json).

| | |
|---|---|
| MemberKeys | `0x7ea028a55693ac66d87549e6540c77c246226759`, deployed in `0x011683f5c0aed3da57a0b2a5da1895181639885242c69dc63b925b0f67b46010` (block 10,971,121) |
| Court (scope of the re-pin) | court v8 `0x5110226596f0365961902737a0cd34f43e4176d5` (`clearingCourt` in this deployment's file when the demo ran; court v9 `0x2090ef4f…bc4f` replaced it the same afternoon, and a re-pin for it is a separate `(court, account)` record) |
| Test account | `qor1hm223kvedgdj8qr7wa9lz2d8jgtukkcztwerzr` (`0xbed4a8d9996a1b23807e774bf129a79217cb5b02`) |
| K1 (old key, canonical address-bound derivation) | keccak256 `0x57c06dcc023a785405fd3efded5685b63af555bb12fcf189ece5ce572263b4aa` |
| K2 (new key) | keccak256 `0xd821b5d8d5af47d17e428bef32d75f77c50b1405a719b1daf82730b1494d8879` |

## Transactions

| # | Step | Transaction | Result |
|---|---|---|---|
| 1 | fund the test account (3 QOR, from the funding account) | `C5AB1F31099572DCB8DB2ED45BE06E5010D5AA617CE4AE9EAEE1AC9D7A40F3AA` | ok |
| 2 | register K1 on QoreChain (`MsgRegisterPQCKey` with proof of possession) | (via `ensurePqcRegistered`) | `pqcKeyStatus` returns K1 |
| 3 | `enroll(court, account)`: MemberKeys pins K1 from `pqcKeyStatus` (the court has no pin for this account) | `0x8e123301b636f354af7884184abb1f0b88eb49fdbcd25cbcd1c12751fea713c6` (block 10,971,136) | success |
| 4 | `noteEpoch(court, 0x73cacbfe…d9e6)`: epoch 35, proven on court v8's NettingVerifierV3, becomes the court's epoch floor | `0x630895930d0a80a83b9d0b4ef713ae9bfea1d839140d9c2d4a763ab3ea3d5356` (block 10,971,139) | success, `epochFloor` = 35 |
| 5 | `MsgRotatePQCKey` K1 → K2 on QoreChain (hybrid-signed with K1; K1 and K2 both sign `qorechain-pqc-rotate-v1|…`) | `D0D85CCD9EE703E101D20CDD535CB3F9CEECF0ED64E21B6134601455F728EFE4` (height 10,971,142) | `pqcKeyStatus` returns K2, possession proven |
| 6 | **refused**: `rotate(…)` with the rotation message signed by **K2** instead of the pinned K1 | `0xf9e427f1573a52816ddd1220f33c412b371de08fcda97f38eeeea0d01b014cc0` (block 10,971,148) | **reverted**, `BadOldKeySignature` |
| 7 | **accepted**: `rotate(…)` signed by K1, K2 effective from epoch 37 | `0x2cb38da50fef154e7938ec878d2af8e3634ecc0d4d717c20647e6f645e66ce76` (block 10,971,151) | success, `KeyRotated` |
| 8 | **refused**: the accepted message replayed | `0xf8620d8dff9d49610f4b2bc9ff7c7768875d6d752e8be55ac17b8038e5d8068a` (block 10,971,153) | **reverted**, `OldKeyMismatch` (K1 is no longer the pin) |

The revert reasons were read with an `eth_call` of the same call
at the latest block just before each refused transaction was sent (the script refuses to continue if the reason differs), then the transaction was sent with a fixed gas limit so
that the refusal is on chain. The signed message of step 7 (hex) is in `key-rotation.json`; it equals both
`MemberKeys.rotateMessage` on chain and core's `rotateMessage`.

## What MemberKeys answers afterwards (eth_call)

| Read | Result |
|---|---|
| `keyHashAt(court, account, 36)` | K1 (`0x57c06dcc…b4aa`): epochs before 37 stay judged against the old key |
| `keyHashAt(court, account, 37)` | K2 (`0xd821b5d8…8879`) |
| `currentKeyHash(court, account)` | K2 |
| `verifyAt(…, epoch 37, K2, K2's signature)` | `true` |
| `verifyAt(…, epoch 37, K1, K1's signature)` | `false` |
| `verifyAt(…, epoch 36, K1, K1's signature)` | `true` |
| `verifyAt(…, epoch 36, K2, K2's signature)` | `false` |

## What this does not show

- When this demo ran no court read MemberKeys: courts v4 to v9 and NettingVerifiers V1 to V4 keep their own pins and
  refuse a rotated key (`KeyChanged`). Courts v10 and v11 read it (above).
- The test account is not a member of setoff-1: no claim or lock of it exists to judge against either key.
- `gasUsed` is reported by the chain as the gas limit's half for every transaction (1,500,000 of 3,000,000 for
  `rotate`), so it is not a measurement of MemberKeys' cost; the Foundry gas report measures it with mocked precompiles.

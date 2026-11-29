# Post-quantum key rotation on qorechain-diana (29 Nov 2026)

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

- No deployed court reads MemberKeys yet: courts v4 to v9 and NettingVerifiers V1 to V4 keep their own pins and refuse
  a rotated key (`KeyChanged`); `npm run judge` checks that neither the live court's code nor its verifier's holds
  MemberKeys' address. The rotation is recorded and
  verifiable; enforcing it in a court needs a court that calls `keyHashFor` / `verifyAt` (LIMITS.md §16).
- The test account is not a member of setoff-1: no claim or lock of it exists to judge against either key.
- `gasUsed` is reported by the chain as the gas limit's half for every transaction (1,500,000 of 3,000,000 for
  `rotate`), so it is not a measurement of MemberKeys' cost; the Foundry gas report measures it with mocked precompiles.

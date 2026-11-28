# AnchorVerifier: settlement anchors checked in Solidity (28 Nov 2026)

The third verifier of Setoff's settlement receipts, next to `verifySettlementReceipt` (CLI, `npm run verify`) and the
browser (web app, Batches page). [`AnchorVerifier`](../contracts/src/AnchorVerifier.sol) rebuilds the v2 anchor sign bytes from
the docs' layout, reads the rollup creator's ML-DSA-87 key with `pqcKeyStatus` (registered, possession proven) and
checks the anchor's signature with `pqcVerify` before storing the state root. A test vector built from the live anchor
of batch 0 by the RDK's `anchorSignBytesV2` is rebuilt byte for byte in Solidity.

Deployed at `0xfeb1da6d66e5298eb188034341a0d051b4e19988` (tx `0x7ca04a15bf2e83bea9aca5c6fd401000ce791b494d2db51b462c7d58e1f7bafe`). `npm run anchors` recorded every anchor of setoff-1:

| Anchor (batch) | State root | Transaction | Gas |
|---|---|---|---|
| 0 | `0x3b748a22b9f6…` | `0x7ba16888fc38cd5948782b59f1cf74510fa5da0fec7d55987e0a842930c791ac` | 318,390 |
| 1 | `0x77cbc7dd7ccf…` | `0x3e585a7edd843fe72e0d783e7b64aa9024a4381e5f4280787d5af5ef388f2137` | 301,386 |
| 2 | `0x2936cc00e177…` | `0xcec8db9e34b6e2a216cedab6a9152491c332434eef05d019e594569795296474` | 301,086 |
| 3 | `0x738a5a470d19…` | `0xd81d1e61b8189bcdd0814eb488f2902a1e04b83d0fe89460a0999db6f2a10209` | 301,506 |
| 4 | `0x890c354cf5e6…` | `0x067a27edc35ecf92262e6d7e8cfbd2f2d452b2b477781bc25ddf6b6a8801190a` | 301,386 |
| 5 | `0x09cb1448b5d2…` | `0x4649ffaf27ffbdecec10b38bfa114c5bbf9934aa86a8095066f504474bb33d39` | 301,542 |
| 6 | `0xc1cf17378021…` | `0x3ff15a1fa3a240d3412f4d443acd44f45e8df06a73e4905c4739a202cca96fff` | 301,326 |
| 7 | `0x4398e9afcf93…` | `0x975ead09e5ebfb6e9120f8a3885e1b2d5ed6be7822ad1f9ea8ed19af61661232` | 301,362 |
| 8 | `0xf5ec63934fd7…` | `0x1df7f25cae249d3ea0a84d54a7a01d880d9fb9847a9a916ba3c87c71c2900367` | 301,374 |
| 9 | `0xf5ec63934fd7…` | `0xde0da757b4f6423c42181ff2df764072bebf2d596b7cb47739cb5be4d0b7c73c` | 301,278 |

Batch 9 carries only Setoff posts (epoch 5's opening, keys, sealed obligations, statement, co-signatures), which do
not change the ledger, so its state root equals batch 8's.

`npm run anchor:check` also runs the verifier against the real precompiles inside an `eth_call` (no deployment) and
shows a tampered state root failing.


## Second deployment: a conflict latch

The first verifier recorded the first valid anchor for a height and refused any later one, so if the creator ever signed
two state roots for one batch, whichever reached the contract first would stand. The second verifier treats a second
valid creator signature over a different root as proof of that: the height is latched as conflicted for good,
`AnchorConflict` is emitted and `stateRootAt` reverts, so no contract can act on either root (tests
`test_twoSignedRootsForOneHeightLatchTheHeight`, `test_aConflictNeedsTheCreatorsSignature`). `AnchorRegistry` already
worked this way.

| Step | Transaction |
|---|---|
| Deployed at `0x0fcb82042b2faa232cfe66c269dd62844cb44ded` (relayer window unscoped for one deploy, then scoped again) | `0x47fe2ec557d9c0340e2128be6586175fad4102f398ec83ef6201ef11fdfba88f` |
| All 15 anchors of setoff-1 recorded again, each after `pqcKeyStatus` + `pqcVerify` (e.g. anchor 14) | `0x94285fa75db61b7f01c7efa3081a1d33a265defbf84b4137e37741a9ace8144d` |
| Deployed bytecode equals `contracts/src/AnchorVerifier.sol` (`npm run bytecode -w ops`) | — |

## Third deployment: the creator's key pinned

The verifier now pins `keccak256` of the creator's registered ML-DSA-87 key at deployment, as the ClearingCourt does: if
the creator rotates its key, `verifyAnchor` and `recordAnchor` revert `KeyChanged` instead of trusting the new key
(test `test_creatorKeyIsPinnedAtDeployment`). A recorded root is signed by the creator, not proven final; contracts that
need finality read `AnchorRegistry.isFinal`.

| Step | Transaction |
|---|---|
| Deployed at `0xfb59232790d3ed23117c59e61d3d10c8bce35984`, `creatorKeyHash` = `0xf354b76d…0cdb` | `0x27cea846a4a4060c6476d74392cb517a6586ebbd94092fea0c704c764342ca74` |
| Every anchor of setoff-1 recorded again after `pqcVerify` against the pinned key (31 at the time) | `npm run anchors` |
| Deployed bytecode equals the source (`npm run bytecode`) | — |


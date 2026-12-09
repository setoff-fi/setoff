# Setoff contracts

`ClearingCourt` holds the members' margin and the operator's bond for one Setoff rollup, and settles disputes using
only ML-DSA-87 signatures (docs/PROTOCOL.md §5). It never sees an obligation: it reads the public net payment plan
of a statement, the operator's signature over it, the debtor's co-signature and a quorum of watchtowers' payment attestations.

| File | What it does |
|---|---|
| `src/Pqc.sol` | Calls QoreChain's precompiles `pqcKeyStatus` (`0x…0a02`) and `pqcVerify` (`0x…0a01`). A key counts only when it is registered, ML-DSA-87 (algorithm 1), 2,592 bytes long and proven by proof of possession. An inactive precompile returns success with empty data, so every call checks the return length and fails closed. |
| `src/SetoffCodec.sol` | Parses and builds statements (§3.4), co-signature messages (§3.5) and payment attestations (§3.6), byte for byte. |
| `src/ClearingCourt.sol` | Margin with a withdrawal delay, the operator bond, claims, disproofs, execution and equivocation slashing (courts v4 to v9: keys pinned on first use). |
| `src/ClearingCourtV10.sol` | The live court's code (`clearingCourt` in `deployments/`): the same flows, `lock`/`claim` only for statements its netting verifier proved, every signature judged by `MemberKeys.keyHashFor`. Deployed as court v10 on `NettingVerifierV5`, as court v11 (epochs 55–112) on `NettingVerifierV6`, and as court v12, live since epoch 113, on `NettingVerifierV7`. |
| `v7/src/NettingVerifierV7.sol`, `v7/src/NettingStarkV7.sol` | The live netting verifier (court v12, docs/V7-DESIGN.md): V6's checks on the same proof, split into `begin` (signatures, transcript, out-of-domain check, query indices) and `queries(id, from, to)` transactions, each under the chain's 16,777,216-gas cap; built in its own Foundry profile (`FOUNDRY_PROFILE=v7 forge build`, tests: `FOUNDRY_PROFILE=v7test forge test`) so the default build keeps the deployed contracts' source set. |
| `src/NettingVerifierV6.sol`, `src/NettingStarkV6.sol` | Court v11's netting verifier (epochs 55–110, docs/V6-DESIGN.md): the STARK (120 distinct queries, 26 bits, salted leaves) proves every obligation is absorbed into its debtor's salted debt-set root and no other, without naming the debtor; the chain checks the operator's statement signature and every member's cosign6 over `C` and all eight roots (docs/SECURITY.md). |
| `src/NettingVerifierV5.sol`, `src/NettingStarkV5.sol` | Court v10's verifier: the same STARK parameters, with every obligation's leaf and debtor public and each member's cosign3 over `C`. Earlier versions: `NettingVerifier*.sol`, `NettingStark*.sol`. |
| `src/DebtorSignatures.sol` | Where both verifiers judge every ML-DSA-87 signature (`verifyAt`: `pqcVerify` under the key `MemberKeys` assigns for the epoch): the operator's statement signature, V5's cosign3 and V6's cosign6; plus V5's per-leaf debtor signatures (`attestLeaves`, unused by V6). |
| `src/MemberKeys.sol` | Owner-less ML-DSA-87 key re-pinning per (court, account) after a rotation (docs/PROTOCOL.md §3.14); read by courts v10 to v12, V5 to V7. |
| `src/AnchorVerifier.sol`, `src/AnchorRegistry.sol` | `setoff-1`'s anchors, and any rollup's, recorded after `pqcVerify`, with a conflict latch. |
| `src/WatchtowerBond.sol` | Open, slashable watcher bonds: attestations checked with `pqcVerify`, slashed for equivocation or for contradicting an anchor. |
| `src/RevertProbe.sol`, `src/ProofProbe*.sol` | Record a refused call's revert data on chain as an event (a reverted transaction keeps none). |
| `script/Deploy.s.sol` | Deployment from environment variables. |

## Flows

Members are native (coin type 118) accounts and cannot send EVM transactions, so nothing depends on `msg.sender`: a
relayer submits every call, the authorization is an ML-DSA-87 signature, and money leaves only to the member's or
operator's own address.

1. Anyone funds `depositMargin(member)` and `bondOperator()`.
2. Right after the co-signatures, anyone can call `lock(statement, operatorSig, debtorCosig, index)` so the
   debtor's margin cannot leave before the claim window closes. In `(settleBy, settleBy + claimWindow]`, anyone submits
   for an unpaid payment `claim(statement, operatorSig, debtorCosig, index)`; the payout goes to that payment's
   creditor. The court checks the chain id and rollup id, the operator's signature over the statement and the debtor's
   signature over `"SETOFF/v1/cosign" | court | sha256(statement)`, against keys pinned on first use in courts v4 to v9 (a key
   rotated afterwards is refused with `KeyChanged`) and against `MemberKeys.keyHashFor` in courts v10 and v11 (a rotation
   through MemberKeys is accepted from its effective epoch). Courts v10 and v11 also require their verifier's `proven`
   (`NettingVerifierV5`, `NettingVerifierV6`).
3. During `disputeWindow`, anyone can cancel the claim with `disprove(claimId, paid, signers, sigs)`: at least `quorum`
   distinct watchtowers of the set fixed at deployment (1 to 8) each attest that the payment appeared in a finalized
   `qledger-v1` batch, by signing the same `paid` bytes. An outside signer, a repeated signer or any bad signature
   reverts.
4. After the window, `execute(claimId)` credits the creditor from the debtor's margin, up to the amount (uqor ×
   10¹² wei); `withdrawOwed(creditor)` pays it out (pull payment, so a creditor that rejects transfers blocks nothing).
5. `requestWithdrawal(member, amountWei, nonce, sig)`, signed by the member over `SETOFF/v1/withdraw`
   (docs/PROTOCOL.md §3.8), then `withdrawMargin(member)` after `withdrawalDelay`, refused while a claim against the
   member is open or its margin is locked. Margin stays claimable during the delay. The operator's bond leaves the same way with
   `requestBondWithdrawal(amountWei, nonce, sig)` over `SETOFF/v1/bondout` and `withdrawBond()`.
6. `slashEquivocation(a, sigA, b, sigB)`: two different statements signed by the operator for the same chain, rollup
   and epoch slash the whole bond: 10% to the caller, 90% burned (`0x…dEaD`), so self-reporting does not pay.

## Build and test

```bash
cd contracts
git clone --depth 1 https://github.com/foundry-rs/forge-std lib/forge-std   # once; lib/ is not committed
forge build
forge test
```

The tests replace the two precompiles with mocks through `vm.etch`: a key registry the test fills, and a verifier
that accepts a "signature" whose first 32 bytes are `keccak256(pubkey, message)`. They cover byte vectors and fuzzed
round trips of the codec, claims and disputes, margin and withdrawal locks, equivocation, fail-closed behaviour when
a precompile is inactive or a key is unusable, and invariants (the court's balance always equals total margin plus
bond).

## Deploy

```bash
CHAIN_ID_STR=qorechain-diana ROLLUP_ID=setoff-1 \
OPERATOR=0x… WATCHTOWERS=0x…,0x… QUORUM=2 DISPUTE_WINDOW=4200 WITHDRAWAL_DELAY=4200 \
forge script script/Deploy.s.sol --rpc-url diana --broadcast
```

The sender needs a registered ML-DSA-87 key and an open EVM window on QoreChain that allows contract creation (a
window scoped to `allowed_targets` refuses it).

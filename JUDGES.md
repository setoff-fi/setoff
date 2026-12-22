# Setoff: the judge's page

**No outsider sees the obligations. Anyone can verify the netting.** Payment companies record what they owe each other
as encrypted obligations on the QoreChain testnet and pay only the net; a STARK checked on chain shows the net is right.

## What's live now

From epoch 113 (all on QoreChain's EVM, from [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json)):

| Contract | Address | Role |
|---|---|---|
| Court v12 | `0xf4ed0168f124c02c282a966f2bbbd6cdd8bffa3f` | locks a net payment only once its netting is proven |
| `NettingVerifierV7` | `0x6281789401255760c29d305e71a8d78b0921f56a` | checks the STARK and every ML-DSA-87 co-signature, over several transactions each under the chain's 16,777,216-gas cap ([V7-DESIGN](docs/V7-DESIGN.md)) |
| `MemberKeys` | `0x7ea028a55693ac66d87549e6540c77c246226759` | says which ML-DSA-87 key signs for a member in an epoch |
| `WatchtowerBond` | `0xb87c13c923ec887e7c1138c832669533f437551a` | holds open, slashable watcher bonds |
| `AnchorRegistry` | `0x77c0b7128fe92b450cb0a87e98560749f549589d` | records any rollup's ML-DSA-87 anchors |

The rollup itself is `setoff-1` (qledger-v1, native). Court v11 and `NettingVerifierV6` (the same proof in one
transaction) proved epochs 55–110; epochs 111 and 112 are verified off chain only ([LIMITS](LIMITS.md#on-chain-stark-verification-and-the-16777216-gas-transaction-cap)).
Everything older: [docs/HISTORY.md](docs/HISTORY.md).

## Start here

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge   # no key, about two minutes
```

It checks the six requirements against the chain and prints PASS or FAIL for each. With nothing installed, the
[README's `curl` lines](README.md#check-it-in-5-minutes) read the key transactions from the public RPC.

Netting proven on chain: <!-- n:netting.coverage -->92 of 125<!-- /n --> epochs. Epochs 1–18 predate the first on-chain verifier; 21–23, 30, 32, 38 ran under older courts without a proof the verifier could take; 111–112 fell under the chain's new transaction gas cap before V7 and are verified off chain only ([epoch by epoch](docs/HISTORY.md#epochs-not-proven-and-why)).

## The on-chain ML-DSA check (`pqcVerify`), in two transactions

`NettingVerifierV6` checks every signature through `DebtorSignatures` to `MemberKeys.verifyAt`, which calls QoreChain's precompile at
`0x0000000000000000000000000000000000000a01` with `pqcVerify(pubkey, signature, message)`; a `false` reverts the proof.

| What | Transaction (EVM) | Result |
|---|---|---|
| Epoch 55's proof: the STARK, the operator's signature and six members' co-signatures | `0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836` | proven, 25.3M gas with the real `pqcVerify` |
| A co-signature by member-f's rotated-out key (court v10, the bytecode court v11 runs) | `0x424f853478f333afe7e32b39f0cb8738a6c3f2527dd2c0f96509f9a5b41632ef` | refused: `pqcVerify` says no, `BadCosignature` |
| Epoch 55's `lock` before the proof | `0x269e83d41390d75c4e8950dd51afbdf260701bf9b608a89e5ccce356514b02d5` | refused, `NettingNotProven` |
| Epoch 55's proof with two members' debt-set roots swapped, all co-signing | `0x0f8bdf721aeadcaded56a31bec6f8366d3d6437c2037925d5112e97ffaf0ba9c` | refused, `InvalidProof` |

A refusal is a successful transaction through `RevertProbe`, whose `CallRefused` event carries the error selector
(`0xb6b1827d` = `BadCosignature()`):

```bash
curl -s https://evm-testnet.qore.host -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["0x424f853478f333afe7e32b39f0cb8738a6c3f2527dd2c0f96509f9a5b41632ef"]}' | jq '.result.logs[0].topics[3]'
```

`npm run judge` re-reads these as `Netting proven on chain, per verifier` and `Key rotation`.

## The six requirements, one transaction each

Native hashes: `curl https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`; EVM (`0x…`): `eth_getTransactionReceipt`
as above.

| Requirement | What we do | One transaction | `npm run judge` line |
|---|---|---|---|
| ML-DSA-signed batches | every batch the operator submits carries its ML-DSA-87 anchor | batch 0: `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` (native) | `1. ML-DSA-signed batches` |
| Withdrawal | members withdraw to L1 with a Merkle proof after finality (<!-- n:withdrawals -->207<!-- /n --> so far) | batch 74, member-d's own key: `8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34` (native) | `2. Withdrawal` |
| Verified settlement receipt | the receipt's root must equal the root `AnchorRegistry` recorded | batch 0 recorded: `0x6c8fc7cc5e8597b85761564de34672ec6e8450bb9753247b74ab9b89b019e6b1` (EVM) | `3. Verified settlement receipt` |
| Watchtower | anyone can challenge: of our <!-- n:races.rejected -->14<!-- /n --> forged-batch drills, ours won <!-- n:races.ours -->8 of 14<!-- /n -->, outside watchers <!-- n:races.others -->6<!-- /n --> ([every race](evidence/fleet-races.md)) | batch 8's upheld challenge: `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` (native) | `4. Watchtower` |
| ML-KEM data protection | each epoch key is sealed to every member's registered ML-KEM-1024 key | an epoch key envelope: `F4D1CEAF15C4CDBB62B4D54BBF4272947CF0ABD9B1672ACD17D9E1188AB514B9` (native) | `5. ML-KEM data protection` |
| Threat model | every threat in [THREAT_MODEL.md](THREAT_MODEL.md) has a defence and its evidence | a forged debtor signature refused: `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` (EVM) | `6. Threat model` |

## Beyond the six

| What | What we do | One transaction | Checked by |
|---|---|---|---|
| Claims | the court pays an unpaid proven payment from the debtor's margin ([court v10](evidence/court-v10.md)) | epoch 47's 2.5 QOR to member-e: `0x92e2f287d1e06880f4828c5352b67f1079e3c15f0c1f27070896460028d200b3` (EVM) | `npm run proof:check` |
| IBC exit | withdrawn QOR leaves for Osmosis testnet over IBC ([evidence](evidence/ibc-exit.md)) | member-d's exit: `FD7E260C798383E21C0453DDF845D2D5F95C5B2DA5DA93D7600E85D709E6A9DE` (native) | `IBC exits of withdrawn QOR` |
| Key rotation | `MemberKeys` re-pins member-f's rotated key from epoch 44, signed by the old key ([evidence](evidence/key-rotation.md)) | the re-pin: `0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8` (EVM) | `Key rotation` |

A second implementation (Python, same team): `python3 tools/stark_verify.py --all` rebuilds every proof that emitted
`NettingProven` from its calldata and re-checks the STARK and every ML-DSA-87 signature. More transactions:
[EVIDENCE.md](EVIDENCE.md); <!-- n:claims.total -->134<!-- /n --> claims re-read by `npm run proof:check`: [PROOF.md](PROOF.md).
Everything else: [docs/DETAILS.md](docs/DETAILS.md).

## Honest limits

1. **The operator reads every obligation** (it computes the proof); <!-- n:posting.text -->since epoch 52 each debtor posts its own obligation (1063 of 1063 proven obligations posted by their own debtor, read from each sealed post's poster)<!-- /n -->.
   Members co-sign only a statement that includes every obligation they sent or received ([LIMITS](LIMITS.md) §1, §5).
2. **What still leaks.** The proof names no debtor (since epoch 55, [design](docs/V6-DESIGN.md)), but debtors post
   their own sealed obligations, so the inbox shows who posted and how many (not to whom or how much). Also public: the
   nets and the plan (§2), `C`, the roots and who co-signed. The chain does not see amounts, creditors or memos.
3. **Debtor approval is one signature per member** over its debt set at epoch close, not one per obligation on chain
   (LIMITS §3).
4. **Zero knowledge is argued, not proven**: the STARK is honest-verifier zero-knowledge relative to its public inputs,
   [argued for V6](evidence/stark-onchain.md#zero-knowledge-for-v6-what-changes-from-v5s-argument).
5. **One team runs every role**: operator, members, watchtowers, the `rogue` submitter of the drills. `watchtower-ci`
   runs on GitHub's runners, but we generated its seed and keep a copy, so it is not independent (§4). The only outside
   party so far: the watchers that won <!-- n:races.others -->6<!-- /n --> of the <!-- n:races.rejected -->14<!-- /n --> fraud races (§8).
6. **The EVM relayer signs with secp256k1.** It carries data and holds QOR in transit (margins, watcher bonds): a stolen
   relayer key could take what is in transit, not what the court holds (§7, §9, §19).
7. **A claim pays only what the margin holds**, and qledger does not always apply a posted transfer. Every net payment,
   as read from the chain by `npm run judge`: <!-- n:payments.accounted -->461 of 466 net payments accounted for: 457 on the ledger (25 of them late), 0 by the court from margin, 4 drill defaults (court drills, each claim executed from the debtor's margin: 5#0 by court v3 `0xd54033c2…fe0c`; 5#1 by court v3 `0xc3412a8d…2a02` and again court v4 `0x5b57d3e2…be77`; 6#0 by court v4 `0x50af1ff1…bc0b`; 47#1 by court v10 `0x92e2f287…00b3`); 5 of the newest epoch still waiting for the next rollup batch: 125#0, 125#1, 125#2, 125#3, 125#4<!-- /n -->.
   The drill defaults were left unpaid on purpose ([court](evidence/court.md), [court v10](evidence/court-v10.md); §6, §20).
8. **Security: 128 bits classically, 85 quantum as a heuristic** (V6; Keccak-256, tied with the Poseidon permutation's
   design level; [derivation](docs/SECURITY.md)). Reviewed internally (the V6 AIR on 30 Nov), not audited. Testnet
   only (§11).
9. **One batch has no operator anchor**: <!-- n:rollup.anchored -->237 of 239<!-- /n --> batches are anchored; the
   exception is <!-- n:rollup.unanchored -->batch 15, submitted by the standby submitter `qor166qka3q5…`; batch 132, submitted by another account `qor1ep5ylc5v…`<!-- /n --> ([failover](evidence/failover.md)).

<details>
<summary>History: court v10 and <code>NettingVerifierV5</code> (epochs 43–54), and older</summary>

Court v10 `0x0e057831…2a6f` and `NettingVerifierV5` `0x9bf73f42…d1b9` proved epochs 43–54. V5's proofs carried each
obligation's debtor; `DebtorSignatures` checked every debtor's ML-DSA-87 signature over its leaf on chain. V5's
security: ≈ 125.5 bits classically, ≈ 83.6 quantum (heuristic). The claim drill (epoch 47) and the key rotation
(epoch 44) above ran on court v10. Courts v1 to v9 and verifiers V1 to V4, step by step: [docs/HISTORY.md](docs/HISTORY.md).

</details>

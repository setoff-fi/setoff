# Setoff: the judge's page

**No outsider sees the obligations. Anyone can verify the netting.** Payment companies record what they owe each other
as encrypted obligations on the QoreChain testnet and pay only the net; a STARK checked on chain shows the net is right.

## What's live now

From epoch 55 (all on QoreChain's EVM, from [`deployments/qorechain-diana.json`](deployments/qorechain-diana.json)):

| Contract | Address | What it does |
|---|---|---|
| Court v11 | `0x75d920f0e3acf2b4984adef2995dbb0a215e4c3d` | Holds each member's margin; locks or claims a net payment only after its netting is proven; 2-of-4 watchtower quorum |
| `NettingVerifierV6` | `0x1b0d35e50d12f5df8412f0e1c44562fea349e560` | Checks the netting STARK and every member's ML-DSA-87 co-signature (`pqcVerify`); the proof names no debtor |
| `MemberKeys` | `0x7ea028a55693ac66d87549e6540c77c246226759` | Which ML-DSA-87 key signs for each member in each epoch; a rotation is signed by the old key |
| `WatchtowerBond` | `0xb87c13c923ec887e7c1138c832669533f437551a` | Open, slashable watcher bonds; anyone can slash an equivocation |
| `AnchorRegistry` | `0x77c0b7128fe92b450cb0a87e98560749f549589d` | Owner-less notary of any rollup's ML-DSA-87 anchors, final after a watchtower quorum |

The rollup itself is `setoff-1` (qledger-v1, native). Everything older is history: <details> at the end of this page
and [docs/HISTORY.md](docs/HISTORY.md).

## Start here

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge   # no key, about two minutes
```

It checks the six requirements against the chain and prints PASS or FAIL for each. Then:

1. [The live app](https://setoff-fi.github.io/setoff/): a recording of the chain, stamped with its time; "Verify it yourself" re-checks a proof in your browser.
2. [Epoch 55's proof on chain](evidence/stark-onchain.md): the first confidential epoch proven by `NettingVerifierV6`, and the forged ones it refused.
3. [What we do not claim](LIMITS.md): the honest limits, summarized [below](#honest-limits).

Netting proven on chain so far: <!-- n:netting.coverage -->35 of 59<!-- /n --> epochs.

## The six requirements, one transaction each

Check a transaction: native `curl https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`; EVM (`0x…`)
`cast receipt <hash> --rpc-url https://evm-testnet.qore.host`.

| Requirement | What we do | One transaction | `npm run judge` line |
|---|---|---|---|
| ML-DSA-signed batches | Every `setoff-1` batch the operator submits carries its ML-DSA-87 anchor (<!-- n:rollup.anchored -->107 of 108<!-- /n --> batches; the exception: <!-- n:rollup.unanchored -->batch 15, submitted by the standby submitter `qor166qka3q5…`<!-- /n -->, [failover](evidence/failover.md)); `AnchorVerifier` re-checks each with `pqcVerify` | batch 0 anchored: `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` (native) | `1. ML-DSA-signed batches` |
| Withdrawal | Members withdraw from the rollup to L1 with a Merkle path after finality (<!-- n:withdrawals -->73<!-- /n --> paid so far) | batch 74, member-d's own key: `8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34` (native) | `2. Withdrawal` (lists every one, and the IBC exits) |
| Verified settlement receipt | The RDK receipt's six checks, its root equal to the one the `AnchorRegistry` recorded; a tampered copy fails | batch 0 recorded in the `AnchorRegistry`: `0x6c8fc7cc5e8597b85761564de34672ec6e8450bb9753247b74ab9b89b019e6b1` (EVM) | `3. Verified settlement receipt` |
| Watchtower | Fraud drills against our own `rogue` submitter, every one on the record: <!-- n:races.summary -->every forged batch is one of our drills; our watchers won 8 of 13, other watchers 5; since the gas-price ordering fix ours won 7 of 8<!-- /n --> ([every race](evidence/fleet-races.md), `npm run races`); batch 8 shown here | the upheld challenge: `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` (native) | `4. Watchtower` (also re-executes the latest batch) |
| ML-KEM data protection | Each epoch key sealed to every member's registered ML-KEM-1024 key (+ X25519 since epoch 19) | an epoch key envelope: `F4D1CEAF15C4CDBB62B4D54BBF4272947CF0ABD9B1672ACD17D9E1188AB514B9` (native) | `5. ML-KEM data protection` |
| Threat model | [THREAT_MODEL.md](THREAT_MODEL.md): each threat with its defence and evidence; attacks run on testnet | a forged debtor signature refused (`BadDebtorSignature`, recorded by RevertProbe in a successful transaction): `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` (EVM) | `6. Threat model` (each on-chain refusal, challenge or proof the model cites is re-read: it must fail for the reason the row names; every evidence link resolves) |

## Beyond the six

| What | What we do | One transaction | Checked by |
|---|---|---|---|
| STARK netting | `NettingVerifierV6` checks the STARK, the operator's signature and every member's ML-DSA-87 cosign6 over `C` and all the debt-set roots (its own computed from the obligations it signed); no debtor on chain. Court v11 locks a payment only after: it refused epoch 55's lock before the proof (`0x269e83d4…02d5`), and a proof with two members' roots swapped, co-signed by all (`InvalidProof`, `0x0f8bdf72…ba9c`) | epoch 55, confidential, 6 members, 16 obligations, 25.3M gas: `0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836` (EVM) | `npm run judge`: `Netting proven on chain, per verifier` and `Debtor signatures` |
| Claims and disputes | The court pays a creditor from the debtor's margin when a proven payment is unpaid past its deadline and the 4,200 s dispute window, and cancels a claim on a paid payment with 2 of 4 watchtowers' ML-DSA-87 attestations. Shown on court v10, whose bytecode court v11 runs ([evidence](evidence/court-v10.md)) | epoch 47, member-d's unpaid 2.5 QOR paid to member-e: `0x92e2f287d1e06880f4828c5352b67f1079e3c15f0c1f27070896460028d200b3` (EVM); the false claim cancelled: `0x17b18cbc…6444` | `npm run proof:check` re-reads each step |
| IBC exit | Withdrawn QOR leaves for Osmosis testnet over IBC `channel-1` ([evidence](evidence/ibc-exit.md)) | member-d's exit of 1 QOR: `FD7E260C798383E21C0453DDF845D2D5F95C5B2DA5DA93D7600E85D709E6A9DE` (native) | `npm run judge`: `IBC exits of withdrawn QOR` |
| Key rotation | member-f rotated its ML-DSA-87 key on QoreChain (`401DC717…52B5`); `MemberKeys` re-pins it for court v10 from epoch 44, signed by the old key (court v11 reads the same `MemberKeys`; no re-pin on it yet); the old key is then refused (`0x3a55404f…430b`, `0x424f8534…32ef`) ([evidence](evidence/key-rotation.md)) | the re-pin: `0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8` (EVM) | `npm run judge`: `Key rotation` |

A second implementation (Python, same team): `python3 tools/stark_verify.py --all` rebuilds every proof that emitted
`NettingProven` from its calldata and re-checks the STARK and every ML-DSA-87 signature. More transactions:
[EVIDENCE.md](EVIDENCE.md); <!-- n:claims.total -->134<!-- /n --> claims re-read by `npm run proof:check`: [PROOF.md](PROOF.md).

## Honest limits

1. **The operator reads every obligation** (it computes the proof); <!-- n:posting.text -->since epoch 52 each debtor posts its own obligation (134 of 134 proven obligations posted by their own debtor, read from each sealed post's poster)<!-- /n -->.
   Members co-sign only a statement that includes every obligation they sent or received ([LIMITS](LIMITS.md) §1, §5).
2. **What still leaks.** The proof names no debtor (since epoch 55, [design](docs/V6-DESIGN.md)), but debtors post
   their own sealed obligations, so the inbox shows who posted and how many (not to whom or how much). Also public: the
   nets and the plan (§2), `C`, the roots and who co-signed. The chain does not see amounts, creditors or memos.
3. **Debtor approval is one signature per member** over its debt set at epoch close, not one per obligation on chain
   (LIMITS §3).
4. **Zero knowledge is argued, not proven**: the STARK is honest-verifier zero-knowledge relative to its public inputs,
   [argued for V6](evidence/stark-onchain.md#zero-knowledge-for-v6-what-changes-from-v5s-argument).
5. **One team runs every role**: operator, members, watchtowers, the `rogue` submitter of the drills. `watchtower-ci`
   runs on GitHub's runners, but we generated its seed and keep a copy, so it is not independent (§4).
6. **The EVM relayer signs with secp256k1.** It carries data and holds QOR in transit (margins, watcher bonds): a stolen
   relayer key could take what is in transit, not what the court holds (§7, §9, §19).
7. **A claim pays only what the margin holds**, and qledger does not always apply a posted transfer. Every net payment,
   as read from the chain by `npm run judge`: <!-- n:payments.accounted -->141 of 146 net payments accounted for: 137 on the ledger (19 of them late), 0 by the court from margin, 4 drill defaults (court drills, each claim executed from the debtor's margin: 5#0 by court v3 `0xd54033c2…fe0c`; 5#1 by court v3 `0xc3412a8d…2a02` and again court v4 `0x5b57d3e2…be77`; 6#0 by court v4 `0x50af1ff1…bc0b`; 47#1 by court v10 `0x92e2f287…00b3`); not accounted for: 59#0, 59#1, 59#2, 59#3, 59#4<!-- /n -->.
   The drill defaults were left unpaid on purpose ([court](evidence/court.md), [court v10](evidence/court-v10.md); §6, §20).
8. **Security: 128 bits classically, 85 quantum as a heuristic** (V6; Keccak-256, tied with the Poseidon permutation's
   design level; [derivation](docs/SECURITY.md)). Reviewed internally (the V6 AIR on 30 Nov), not audited. Testnet
   only (§11).

<details>
<summary>History: court v10 and <code>NettingVerifierV5</code> (epochs 43–54), and older</summary>

Court v10 `0x0e057831…2a6f` and `NettingVerifierV5` `0x9bf73f42…d1b9` proved epochs 43–54. V5's proofs carried each
obligation's debtor; `DebtorSignatures` checked every debtor's ML-DSA-87 signature over its leaf on chain. V5's
security: ≈ 125.5 bits classically, ≈ 83.6 quantum (heuristic). The claim drill (epoch 47) and the key rotation
(epoch 44) above ran on court v10. Courts v1 to v9 and verifiers V1 to V4, step by step: [docs/HISTORY.md](docs/HISTORY.md).

</details>

# Setoff: the judge's page

- **What it is:** a clearing rollup on the QoreChain testnet. Companies record what they owe each other as encrypted obligations and pay only the net.
- **Who uses it:** payment companies that owe each other money every day; the demo runs six fictional ones ([`deployments/personas.json`](deployments/personas.json)).
- **What is on chain:** the `setoff-1` rollup, its batches signed with ML-DSA-87, and on QoreChain's EVM a STARK verifier and a court that lock a payment only after the chain has checked that it is the netting (<!-- n:netting.coverage -->32 of 56<!-- /n --> epochs proven).
- **The one command:** the line below checks the six requirements against the chain, no key, in about two minutes.
- **The live app:** [setoff-fi.github.io/setoff](https://setoff-fi.github.io/setoff/), a recording of the chain that says when it was made; "Verify it yourself" re-checks a proof in your browser.

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge   # no key, about two minutes
```

Live contracts: court v11 `0x75d920f0…4c3d` and `NettingVerifierV6` `0x1b0d35e5…e560`, from epoch 55
(`deployments/qorechain-diana.json`, `clearingCourt`); court v10 and `NettingVerifierV5` `0x9bf73f42…d1b9` proved
epochs 43–54.

Check a transaction: native `curl https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/<hash>`; EVM (`0x…`)
`cast receipt <hash> --rpc-url https://evm-testnet.qore.host`.

| Requirement | What we do | One transaction | `npm run judge` line |
|---|---|---|---|
| ML-DSA-signed batches | Every `setoff-1` batch the operator submits carries its ML-DSA-87 anchor (<!-- n:rollup.anchored -->103 of 104<!-- /n --> batches; the exception: <!-- n:rollup.unanchored -->batch 15, submitted by the standby submitter `qor166qka3q5…`<!-- /n -->, [failover](evidence/failover.md)); `AnchorVerifier` re-checks each with `pqcVerify` | batch 0 anchored: `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` (native) | `1. ML-DSA-signed batches` |
| Withdrawal | Members withdraw from the rollup to L1 with a Merkle path after finality (<!-- n:withdrawals -->69<!-- /n --> paid so far) | batch 74, member-d's own key: `8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34` (native) | `2. Withdrawal` (lists every one, and the IBC exits) |
| Verified settlement receipt | The RDK receipt's six checks, its root equal to the one the `AnchorRegistry` recorded; a tampered copy fails | batch 0 recorded in the `AnchorRegistry`: `0x6c8fc7cc5e8597b85761564de34672ec6e8450bb9753247b74ab9b89b019e6b1` (EVM) | `3. Verified settlement receipt` |
| Watchtower | Fraud drills against our own `rogue` submitter, every one on the record: <!-- n:races.summary -->every forged batch is one of our drills; our watchers won 8 of 13, other watchers 5; since the gas-price ordering fix ours won 7 of 8<!-- /n --> ([every race](evidence/fleet-races.md), `npm run races`); batch 8 shown here | the upheld challenge: `770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` (native) | `4. Watchtower` (also re-executes the latest batch) |
| ML-KEM data protection | Each epoch key sealed to every member's registered ML-KEM-1024 key (+ X25519 since epoch 19) | an epoch key envelope: `F4D1CEAF15C4CDBB62B4D54BBF4272947CF0ABD9B1672ACD17D9E1188AB514B9` (native) | `5. ML-KEM data protection` |
| Threat model | [THREAT_MODEL.md](THREAT_MODEL.md): each threat with its defence and evidence; attacks run on testnet | a forged debtor signature refused (`BadDebtorSignature`, recorded by RevertProbe in a successful transaction): `0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0` (EVM) | `6. Threat model` (every row citing an on-chain refusal, challenge or proof re-read from the chain: the reason, event or failure must be the one the row names; every evidence link resolves) |
| STARK netting (beyond the six) | From epoch 55, `NettingVerifierV6` (court v11) checks the STARK, the operator's signature and every member's ML-DSA-87 cosign6 over `C` and its own debt-set root, with no obligation's debtor on chain; court v11 locks a payment only after (it refused epoch 55's lock before the proof, `0x269e83d4…02d5`; a set with two members' roots swapped, co-signed by all, refused `InvalidProof`, `0x0f8bdf72…ba9c`). Epochs 43–54: `NettingVerifierV5`, every debtor's signature checked on chain | epoch 55, confidential, 6 members, 16 obligations, 25.3M gas: `0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836` (EVM) | `Netting proven on chain, per verifier` and `Debtor signatures` (<!-- n:netting.coverage -->32 of 56<!-- /n --> epochs) |
| Claims and disputes (beyond the six) | Court v10 (court v11 runs the same bytecode) pays a creditor from the debtor's margin when a proven payment is left unpaid past its deadline and the 4,200 s dispute window, and cancels a claim on a paid payment with 2 of its 4 watchtowers' ML-DSA-87 attestations ([evidence](evidence/court-v10.md)) | epoch 47, member-d's unpaid 2.5 QOR paid to member-e: `0x92e2f287d1e06880f4828c5352b67f1079e3c15f0c1f27070896460028d200b3` (EVM); the false claim cancelled: `0x17b18cbc…6444` | none: `npm run proof:check` re-reads each step |
| IBC exit (beyond the six) | Withdrawn QOR leaves for Osmosis testnet over IBC `channel-1` ([evidence](evidence/ibc-exit.md)) | member-d's exit of 1 QOR: `FD7E260C798383E21C0453DDF845D2D5F95C5B2DA5DA93D7600E85D709E6A9DE` (native) | `IBC exits of withdrawn QOR` (every ICS-20 transfer from an address of the deployments file) |
| Key rotation (beyond the six) | member-f rotated its ML-DSA-87 key on QoreChain (`401DC717…52B5`); `MemberKeys` re-pins it for court v10 from epoch 44, signed by the old key; the old key is then refused (`0x3a55404f…430b`, `0x424f8534…32ef`) ([evidence](evidence/key-rotation.md)) | the re-pin: `0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8` (EVM) | `Key rotation` (the live court and its verifier read `MemberKeys`, and its re-pins) |

A second, separate implementation (Python, same team): `python3 tools/stark_verify.py --all` rebuilds every proof that
emitted `NettingProven` on chain from its calldata and re-checks the STARK and every ML-DSA-87 signature. More
transactions per requirement: [EVIDENCE.md](EVIDENCE.md); <!-- n:claims.total -->134<!-- /n --> claims re-read by `npm run proof:check`: [PROOF.md](PROOF.md).

## Honest limits

1. **The operator reads every obligation** (it computes the proof); <!-- n:posting.text -->since epoch 52 each debtor posts its own obligation (94 of 94 proven obligations posted by their own debtor, read from each sealed post's poster)<!-- /n -->, and members co-sign only a
   statement that includes every obligation they sent or received ([LIMITS](LIMITS.md) §1, §5).
2. **Since epoch 55 the proof names no debtor** (`NettingVerifierV6`: per-member debt-set roots,
   [design](docs/V6-DESIGN.md)); V5's epochs 43–54 revealed each obligation's debtor. **What still leaks:** debtors
   post their own sealed obligations, so the inbox still shows who posted and how many obligations each posted (not to
   whom or how much), the nets and the plan (§2), `C`, the roots and who co-signed. V6's debtor approval is one
   signature per member over its debt set at epoch close, not one per obligation on chain (LIMITS §3). The chain does
   not see amounts, creditors or memos. The STARK is honest-verifier zero-knowledge relative to its public inputs,
   [argued for V6](evidence/stark-onchain.md#zero-knowledge-for-v6-what-changes-from-v5s-argument), not proven.
3. **One team runs every role** (operator, members, watchtowers, the `rogue` submitter of the drills), `watchtower-ci`
   included: it runs on GitHub's runners, but we generated its seed and a copy stays on our machine, so it is not an
   independent watchtower (§4); the EVM relayer signs with secp256k1 and carries data (§9, §19).
4. **A claim pays only what the margin holds**, and a posted transfer is not always applied by qledger. Every net
   payment's settlement, read from the chain by `npm run judge` (the ledger re-executed, then every court's
   `ClaimOpened`/`ClaimExecuted`/`ClaimDisproved` on the payment's statement and index): <!-- n:payments.accounted -->131 of 131 net payments accounted for: 127 on the ledger (19 of them late), 0 by the court from margin, 4 drill defaults (court drills, each claim executed from the debtor's margin: 5#0 by court v3 `0xd54033c2…fe0c`; 5#1 by court v3 `0xc3412a8d…2a02` and again court v4 `0x5b57d3e2…be77`; 6#0 by court v4 `0x50af1ff1…bc0b`; 47#1 by court v10 `0x92e2f287…00b3`)<!-- /n -->
   ([court](evidence/court.md), [court v10](evidence/court-v10.md); §6, §20). The drill defaults were left unpaid on
   purpose in the early court drills (courts v3 and v4, retired); 47#1 on purpose to exercise court v10's claim.
   - **The secp256k1 relayer holds QOR in transit**: it funds and forwards margins and watcher bonds, so a stolen relayer
     key could take what is in transit, not what the court holds (§7, §19).
5. **Security 128 bits classically, 85 quantum as a heuristic** for V6 (Keccak-256, tied classically with the Poseidon
   permutation's design level; [derivation](docs/SECURITY.md)); V5's epochs ≈ 125.5 / ≈ 83.6. Reviewed internally (the
   V6 AIR on 30 Nov), not audited; testnet only (§11). Earlier courts and verifiers: [History](docs/HISTORY.md).

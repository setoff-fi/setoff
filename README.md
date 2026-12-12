<p align="center"><img src="docs/img/cover.png" alt="Setoff, the confidential STARK rollup on QoreChain: no outsider sees the obligations, anyone can verify the netting." width="100%"></p>

**Setoff — the confidential STARK rollup on QoreChain. No outsider sees the obligations. Anyone can verify the netting.**

[![Built on QoreChain](https://build.qorechain.io/badge/setoff.svg)](https://build.qorechain.io/p/setoff) [![CI](https://github.com/setoff-fi/setoff/actions/workflows/ci.yml/badge.svg)](https://github.com/setoff-fi/setoff/actions/workflows/ci.yml) [![Live testnet check](https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml/badge.svg)](https://github.com/setoff-fi/setoff/actions/workflows/verify-testnet.yml) · [Live app](https://setoff-fi.github.io/setoff/) · MIT

Payment companies that owe each other money record each debt as an obligation sealed with ML-KEM-1024 and pay only the net.
A STARK, checked on chain with every member's ML-DSA-87 co-signature, proves the net is exactly what the obligations add up to.
The net settles on `setoff-1`, a QoreChain rollup whose batches carry ML-DSA-87 anchors and that any watchtower can challenge.

## What's live now

Since epoch 113, on QoreChain testnet's EVM ([all addresses](deployments/qorechain-diana.json)):

| Contract | Address | Role |
|---|---|---|
| Court v12 | `0xf4ed0168f124c02c282a966f2bbbd6cdd8bffa3f` | locks a net payment only once its netting is proven |
| `NettingVerifierV7` | `0x6281789401255760c29d305e71a8d78b0921f56a` | checks the STARK and every ML-DSA-87 co-signature, over several transactions under the chain's 16,777,216-gas cap ([V7-DESIGN](docs/V7-DESIGN.md)) |
| `MemberKeys` | `0x7ea028a55693ac66d87549e6540c77c246226759` | says which ML-DSA-87 key signs for a member in an epoch |
| `WatchtowerBond` | `0xb87c13c923ec887e7c1138c832669533f437551a` | holds open, slashable watcher bonds |

Court v11 and `NettingVerifierV6` (same proof, one transaction of about 25.3M gas) proved epochs 55–110; epochs 111 and 112
fell between the chain's new 16,777,216-gas cap and V7, and are verified off chain only ([LIMITS](LIMITS.md#on-chain-stark-verification-and-the-16777216-gas-transaction-cap)).

Netting proven on chain for <!-- n:netting.coverage -->86 of 116<!-- /n --> epochs. Not a failure rate: epochs 1–18 predate the first on-chain verifier, and 21–23, 30, 32, 38 ran under older courts without a proof the verifier could take (a court the daemon did not prove for, an older co-signature format, or no statement posted; [epoch by epoch](docs/HISTORY.md#epochs-not-proven-and-why)).

## Check it in 5 minutes

**(a) Nothing installed**: paste into a terminal (`jq` only trims the output; drop it to see the raw JSON).

```bash
RPC=https://evm-testnet.qore.host
# 1. Epoch 55's netting proof: "status": "0x1", "to": NettingVerifierV6, gasUsed 0x182874b (25.3M, real pqcVerify)
curl -s $RPC -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836"]}' | jq '.result | {status, to, gasUsed}'
# 2. The same proof with two members' roots swapped: refused; topics = CallRefused, V6's address, …, 0x09bde339 = InvalidProof()
curl -s $RPC -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["0x0f8bdf721aeadcaded56a31bec6f8366d3d6437c2037925d5112e97ffaf0ba9c"]}' | jq '.result.logs[0].topics'
# 3. The verifier is deployed: 41748 hex characters of bytecode (CI checks it against contracts/src)
curl -s $RPC -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_getCode","params":["0x1b0d35e50d12f5df8412f0e1c44562fea349e560","latest"]}' | jq '.result | length'
# 4. setoff-1's ML-DSA-87 anchors on L1 (QoreChain REST): one per anchored batch
curl -s https://api-testnet.qore.host/qorechain/multilayer/v1/anchors/setoff-1 | jq '.anchors | length'
```

**(b) All six requirements, PASS or FAIL each** (Node 22, no key, about two minutes):

```bash
git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge
```

Then [JUDGES.md](JUDGES.md): one transaction per requirement, and `pqcVerify` refusing a bad signature on chain.

## The six requirements

| Requirement | How Setoff meets it | One transaction |
|---|---|---|
| ML-DSA-signed batches | every batch the operator submits carries its ML-DSA-87 anchor | batch 0 `561B7C12…51C6` |
| Withdrawal | members withdraw to L1 with a Merkle proof after finality (<!-- n:withdrawals -->190<!-- /n --> so far) | batch 74 `8401C1B8…FD34` |
| Verified settlement receipt | the receipt's root matches the root `AnchorRegistry` recorded after `pqcVerify` | `0x6c8fc7cc…e6b1` |
| Watchtower | anyone can challenge: outside watchers won <!-- n:races.others -->6<!-- /n --> of our <!-- n:races.rejected -->14<!-- /n --> forged-batch drills | challenge `770E3EC1…9D95` |
| ML-KEM data protection | each epoch key is sealed to every member's registered ML-KEM-1024 key | `F4D1CEAF…14B9` |
| Threat model | every threat has a defence and, where possible, an attack run on testnet | [THREAT_MODEL.md](THREAT_MODEL.md) |

## What we do not claim

In full, all twenty, in [LIMITS.md](LIMITS.md):

- **The operator reads every obligation** (it computes the proof); members co-sign only a statement holding every obligation they sent or received, and the STARK does not prove inclusion (§1, §3, §5).
- **Who owes is not hidden**: each debtor posts its own sealed obligation, so the inbox shows who posted and how many; the nets are public, amounts, creditors and memos are not (§2).
- **Debtor approval is one signature per member** over its debt set, not one per obligation (§3).
- **Zero knowledge is argued, not proven**: honest-verifier, relative to the public inputs ([argument](evidence/stark-onchain.md#zero-knowledge-for-v6-what-changes-from-v5s-argument)).
- **We run every role**: operator, members, watchtowers (`watchtower-ci`'s seed too), the drills' forger, the relayer; every bond and `AnchorRegistry` record so far is ours (§4, §19).
- **Our watchers do not always win**: of <!-- n:races.rejected -->14<!-- /n --> forged batches, all our drills, ours won <!-- n:races.ours -->8 of 14<!-- /n --> and outside watchers <!-- n:races.others -->6<!-- /n --> ([every race](evidence/fleet-races.md), §8).
- **The EVM relayer signs with secp256k1** and holds QOR in transit (§7).
- **Not every payment lands**: qledger applied <!-- n:payments.applied -->417 of 421<!-- /n --> posted net payments, and a claim recovers at most the debtor's margin (§6, §20).
- **One batch has no anchor**: <!-- n:rollup.unanchored -->batch 15, submitted by the standby submitter `qor166qka3q5…`; batch 132, submitted by another account `qor1ep5ylc5v…`<!-- /n --> ([failover](evidence/failover.md)).
- **Courts v4 to v9 pin keys** and refuse a rotated one; only courts v10 to v12 read `MemberKeys` (§16).
- **Security is a heuristic**: 128 bits classically, 85 quantum ([derivation](docs/SECURITY.md)); reviewed internally, not externally audited; testnet only (§11).

## More

[JUDGES.md](JUDGES.md) · [In detail](docs/DETAILS.md) (how it works, the numbers, attacks, watchtower kit, deployment) ·
[Evidence](EVIDENCE.md) · [Claims](PROOF.md) · [Netting STARK](evidence/stark-onchain.md) · [Protocol](docs/PROTOCOL.md) ·
[History](docs/HISTORY.md) · [Run a watchtower](WATCHTOWER.md)

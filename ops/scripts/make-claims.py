# Writes evidence/claims.json: every claim Setoff makes about testnet, with the transaction that proves it and the
# facts ops/src/proof.ts re-checks. Run from the repo root: python3 ops/scripts/make-claims.py
import json

OP = "qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5"
WT = "qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv"
A = "qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts"
B = "qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue"
C = "qor1rega5keerdjfqr7rguvf2e80nenp5k8m6ppp7f"
ROGUE = "qor1y7w5khdt75u8cfp5ahhy7aavhxem5u8gqed6wc"
RELAYER = "qor17za38vcxmd22vmrz3xjmdsccnpygw5yqtgyegr"
RELAYER_EVM = "0xf0bb13b306db54a66c6289a5b6c3189848875080"
V2 = "0xa0d0254976df3a71cd7b169b0719b157826b6366"
V3 = "0x1b7aad7641a6417006fb50d74eddaf2978726bc1"
V4 = "0xced7212d62f89582f2c13c8cc0c0c8c0eb19a5ab"
V5 = "0x9f4ab698bc49af261aec930a070ab687a6d5d535"
AV = "0xfeb1da6d66e5298eb188034341a0d051b4e19988"
AV2 = "0x0fcb82042b2faa232cfe66c269dd62844cb44ded"
RDK = "/qorechain.rdk.v1."
PQC = "/qorechain.pqc.v1."

claims = []


def n(req, claim, tx, ev, typ, signer, kind=None, events=None, qledger=False):
    check = {"type": typ if typ.startswith("/") else RDK + typ, "signer": signer}
    if kind is not None:
        check["stf1Kind"] = kind
    if qledger:
        check["qledgerTx"] = True
    if events:
        check["events"] = events
    claims.append({"requirement": req, "claim": claim, "lane": "native", "tx": tx, "evidence": ev, "check": check})


REPLAY = ("; reverted on chain with no revert data, NettingNotProven is what an eth_call replay of the same call at the "
          "block before returns (proof:check replays it)")


def e(req, claim, tx, ev, to, fn, event=None, reverted=False, replay=None):
    check = {"to": to, "function": fn, "from": RELAYER_EVM}
    if event:
        check["event"] = {"name": event[0], "args": event[1]}
    if reverted:
        check["status"] = "reverted"
    if replay:
        check["replayError"] = replay
        claim += REPLAY
    claims.append({"requirement": req, "claim": claim, "lane": "evm", "tx": tx, "evidence": ev, "check": check})


n("other", "Rollup setoff-1 created: custom profile, optimistic, qledger-v1, based sequencing, 10,000 QOR stake",
  "237C0A5AF144649CCC6D8F5730F71F7A44E7E694219B45EC0213BE5EBF69FFD1", "setup.md", "MsgCreateRollup", OP)
n("ml-dsa-batches", "The operator bonds 1,000 QOR as batch submitter",
  "91D4B66D187B93F299F6BF13E42ECB3963BBF0B777659BB045A868DE0266735D", "setup.md", "MsgBondRollupSubmitter", OP)
n("ml-kem", "member-a registers its ML-KEM-1024 key in the chain's KEM registry",
  "172103C2F0C91603B1B94D737ED590903409EBBE8CFF16E9981DADBC8DAFE9D3", "setup.md", PQC + "MsgRegisterKEMKey", A)
n("netting", "Epoch 1 opened by the operator (ML-DSA-87 signed opening)",
  "AE0574A622ABF41C22BFE6F56A0E9984EEE2C5ED8E86B3C51FE9978946DAA160", "epoch-1.md", "MsgPostRollupData", OP, kind=1)
n("ml-kem", "Epoch 1 key sealed to member-a's registered ML-KEM-1024 key",
  "F4D1CEAF15C4CDBB62B4D54BBF4272947CF0ABD9B1672ACD17D9E1188AB514B9", "epoch-1.md", "MsgPostRollupData", OP, kind=2)
n("ml-kem", "A sealed obligation relayed by the operator: only the epoch's members can read it",
  "3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3", "epoch-1.md", "MsgPostRollupData", OP, kind=3)
n("netting", "Epoch 1 statement: 6 obligations (39.5 QOR) netted to 2 payments (7.25 QOR)",
  "15E2364E47ADB619A903C9AB565D4DABEF687EB0D7E4BA8E73DCEFC4B83F73D2", "epoch-1.md", "MsgPostRollupData", OP, kind=4)
n("netting", "member-a co-signs the epoch 1 statement after recomputing it (ML-DSA-87)",
  "CE13E2AE790EA7DCEA290E712EF55736D87F8E11A88044DE5224364BE91DF96D", "epoch-1.md", "MsgPostRollupData", A, kind=5)
n("netting", "member-a pays its 6.75 QOR net with a qledger-v1 transfer (ML-DSA-44)",
  "D38CED72FD423212AA517F0BD6D67C13886CA83478BD553EEBD2B822D8E48680", "epoch-1.md", "MsgPostRollupData", A, qledger=True)
n("ml-dsa-batches", "Batch 0 (20 entries) submitted with the operator's ML-DSA-87 anchor signature",
  "561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6", "epoch-1.md", "MsgSubmitBatch", OP,
  events=[{"type": "rdk_inbox_consumed"}])
n("watchtower", "Drill 1: the rogue submits forged batch 1 (steals 25.5 QOR)",
  "00329BE570EDD7324879072915C782CE4051B53FF98A9F14A3922E4F3278AA86", "fraud-drill-1.md", "MsgSubmitBatch", ROGUE)
n("watchtower", "Drill 1: forged batch 1 rejected, rogue bond slashed (a network watcher's challenge)",
  "0207397CCA0CBB662E9875CC0856D9ECD4D78F0096C23DCCE602C4E45843C50D", "fraud-drill-1.md", "MsgChallengeBatch",
  "qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw",
  events=[{"type": "rdk_fraud_upheld", "attrs": {"rollup_id": "setoff-1", "batch_index": "1", "submitter": ROGUE}}])
n("watchtower", "Drill 2: the rogue submits forged batch 6 (steals 36 QOR)",
  "8BAD2C2E1B6215129B1EF7FA855596D2B0FBDA57A8EEAB4A29D81F407C622E5E", "fraud-drill-2.md", "MsgSubmitBatch", ROGUE)
n("watchtower", "Drill 2: forged batch 6 rejected in the next block (a network watcher's challenge)",
  "863D4B4083260CBB18D4F32AA82B63D9A03D75427AD78B524E7EDB3381BF6573", "fraud-drill-2.md", "MsgChallengeBatch",
  "qor1v5npuskzymj2xsjk7hc5ft3w5c7mtwhyzv8fwp",
  events=[{"type": "rdk_fraud_upheld", "attrs": {"rollup_id": "setoff-1", "batch_index": "6", "submitter": ROGUE}}])
n("watchtower", "Drill 2 control: the sentinel judges honest batch 5 honest in 549 ms",
  "E49743C813E56BF758EFEE309D5067F421E03D6ECF37A0230DA95A2A16A19E31", "fraud-drill-2.md", "MsgSubmitBatch", OP)
n("watchtower", "Drill 3: the rogue submits forged batch 8 (steals 43.5 QOR)",
  "9715461D9B5CF029A1A47D5737BEF96BDD72539350D5758AAACA092A940F81B4", "fraud-drill-3.md", "MsgSubmitBatch", ROGUE)
n("watchtower", "Drill 3 (the forged batch from our own rogue submitter): our watchtower's challenge upheld in the next block (500 QOR reward); judged from the mempool per our sentinel's log",
  "770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95", "fraud-drill-3.md", "MsgChallengeBatch", WT,
  events=[{"type": "rdk_fraud_upheld", "attrs": {"rollup_id": "setoff-1", "batch_index": "8", "submitter": ROGUE,
                                                  "challenger": WT, "challenger_reward": "500000000uqor"}}])
n("threat-model", "Statement drill: the operator publishes a statement that overstates a payment by 5 QOR",
  "034283A28DDCDCC0F766E77359CE8F1D91D98A5BB2655FCECCFC30C9B99F7F99", "statement-drill.md", "MsgPostRollupData", OP, kind=4)
n("watchtower", "The watchtower posts a signed ALERT: the statement does not match the sealed obligations",
  "356B0918D2F68D0A333D1F5F979E56F09ED63D3C0FF79BEBC6D0C3F811041D39", "statement-drill.md", "MsgPostRollupData", WT, kind=7)
n("netting", "The operator publishes the correct statement for epoch 2",
  "9938E1B22DC4F70DC5850E7C0E4F8AB407066C0E16ADD02127627B2691274EBA", "statement-drill.md", "MsgPostRollupData", OP, kind=4)
n("netting", "member-c co-signs only the correct statement",
  "F32A74279A52A6B76C6DEA522BEBBDB05E79CECB9BC678E69EBBE60952800F95", "statement-drill.md", "MsgPostRollupData", C, kind=5)
n("watchtower", "The watchtower posts a signed ALERT: two statements for epoch 2 (equivocation)",
  "DB6DF923DFE0E7D7404C3407B76776338FD13F88AA31F8FEAEE0FAB4F322667B", "statement-drill.md", "MsgPostRollupData", WT, kind=7)
e("court", "ClearingCourt v2 slashes the operator's 300 QOR bond for equivocation (both ML-DSA-87 signatures checked with pqcVerify)",
  "0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3", "statement-drill.md", V2,
  "slashEquivocation(bytes,bytes,bytes,bytes)")
n("ml-kem", "Epoch 3 opened without member-c (member removal)",
  "D38DDDE81EBDB78BC170D16DCA9AA4278FD805908CAD8A8E0769E2D50F519CB6", "member-removal.md", "MsgPostRollupData", OP, kind=1)
n("ml-kem", "Epoch 3 key sealed to member-a (member-c gets none)",
  "811A89C7F17D588F374CBB3D9CF312DC8369F87E249AD0C5B7BE436F50C4B5C8", "member-removal.md", "MsgPostRollupData", OP, kind=2)
n("withdrawal", "member-b signs a 10 QOR qledger-v1 withdrawal to its own L1 address",
  "89A2B7D846424683FB3F54BF2EFF5800EAD45DA2806DC4514976B9D497064705", "withdrawal.md", "MsgPostRollupData", B, qledger=True)
n("withdrawal", "After finality, MsgExecuteWithdrawal pays 10 QOR to member-b on L1",
  "4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1", "withdrawal.md", "MsgExecuteWithdrawal", OP,
  events=[{"type": "rdk_withdrawal_executed", "attrs": {"amount": "10000000uqor", "recipient": B}}])
n("other", "The EVM relayer registers its ML-DSA-87 key with proof of possession",
  "7EF377C75372C950A3E90CADF0686ABF197C40EC25A6B4E30243E6D7EF14F807", "pqc-precompile-probe.md",
  PQC + "MsgRegisterPQCKeyV2", RELAYER)
n("court", "The relayer's EVM window is scoped to the court (MsgOpenEVMWindow with allowed_targets)",
  "EA499DE6BFC72A4ACB6E579F450A20C67494A7F585977E6C45744FFD67626D57", "court.md", PQC + "MsgOpenEVMWindow", RELAYER)
e("court", "ClearingCourt v2 deployed (dispute window 4,200 s, longer than the 3,600 s challenge window)",
  "0xe4439fc42a5633660c62527d2f78bcac095bdda932177f7b4ac36c01d67183d7", "court.md", None, None)
e("court", "The relayer submits member-c's claim on member-b's unpaid 5 QOR (anyone may submit; the contract pays member-c): operator's statement + member-b's co-signature, ML-DSA-87",
  "0xffc5a5b01ec59760273f6ef2827b623d5d58cc8961a7180f9944b370ff05074f", "court.md", V2, "claim(bytes,bytes,bytes,uint8)")
n("court", "The watchtower attests (signed PAID) member-a's epoch 2 payment in finalized batch 3",
  "415BA61203A96FF8CD182F9305B1E94E263490815D57B4653CEACE49985D25AD", "court.md", "MsgPostRollupData", WT, kind=6)
e("court", "A claim on member-a's paid debt is disproved with the watchtower's attestation",
  "0x71c20380da0325eaa33ccba75e24e7ea012cf8357c6dc4a923713f3c9f346b29", "court.md", V2, "disprove(bytes32,bytes,bytes)")
e("court", "member-b's unpaid 5 QOR is paid to member-c from member-b's margin",
  "0xb1af371d267605c4c7e7e0cff942c8486e126f1f59317615efd2cfeb0aeb2cf6", "court.md", V2, "execute(bytes32)")
e("court", "member-a requests a margin withdrawal signed with its ML-DSA-87 key (the relayer only carries it)",
  "0x115929b7c2c01b344ee26f033159fa08b3d69076a137d03e1d2f01f62546e2f8", "court.md", V2,
  "requestWithdrawal(address,uint256,uint64,bytes)")
e("court", "ClearingCourt v3 deployed (two watchtowers, quorum 2)",
  "0x6b40aaf2b4014b89718364b7700ce682aede54bcd19320f424458ce1f23e5c6e", "court.md", None, None)
e("court", "Epoch 5 claim on court v3 against member-a, whose net transfer the ledger skipped (unfunded)",
  "0x50bf1f1a06e2c057c2d40194b3e01835e3c724e9692d3db36f362a646b7a27b5", "court.md", V3, "claim(bytes,bytes,bytes,uint8)")
e("court", "ClearingCourt v4 deployed after the red-team round (keys pinned at construction)",
  "0x8e0d5e569973882563e75234fb2c3a47c0889d9852a261be9f608259421f49f1", "court.md", None, None)
e("court", "member-a's margin on court v4 (its ML-DSA-87 key pinned on deposit)",
  "0x153b47a01e71f25daabadd379b21f09ea4ba1b28e5f92e9f5484683a314c2deb", "court.md", V4, "depositMargin(address)")
e("receipt", "AnchorVerifier deployed: Solidity check of setoff-1 anchors",
  "0x7ca04a15bf2e83bea9aca5c6fd401000ce791b494d2db51b462c7d58e1f7bafe", "anchor-verifier.md", None, None)
e("receipt", "Anchor of batch 0 verified with pqcVerify and recorded in Solidity",
  "0x7ba16888fc38cd5948782b59f1cf74510fa5da0fec7d55987e0a842930c791ac", "anchor-verifier.md", AV,
  "recordAnchor(uint64,bytes,bytes,uint64,bytes,bytes)")
n("netting", "Epoch 4 (npm run demo): 5 obligations, 48.75 QOR gross, netted to 2 payments",
  "5C347A905DF9901898AD892BCFA779027D4A490286FC3079F6BFA1C8DB4718CC", "epoch-4-demo.md", "MsgPostRollupData", OP, kind=4)
n("ml-dsa-batches", "Batch 7 (epoch 4) submitted with the operator's ML-DSA-87 anchor",
  "FA87DA1F170C172C32A3B5D991208AEE1C226BBF32629ED5724F5224AF31413E", "epoch-4-demo.md", "MsgSubmitBatch", OP)

e("court", "Epoch 5 claim executed on court v3: 7 QOR from the defaulter's margin to its creditor",
  "0xc3412a8d73e2d7e976db7fa2e83081ffb8c5bb1bb6b340e63897372b38362a02", "court.md", V3, "execute(bytes32)", ("ClaimExecuted", {"paidWei": "7000000000000000000"}))
e("court", "Operator equivocation slashed on court v4: 30 QOR to the reporter, 270 QOR burned",
  "0xeec5c85fe912ad3e7596127f961c15d1db7e40e23f229529e6b3fe13d8e384c4", "court.md", V4, "slashEquivocation(bytes,bytes,bytes,bytes)", ("EquivocationSlashed", {"epoch": "2", "amount": "300000000000000000000"}))
e("receipt", "Anchor of batch 14 recorded in the AnchorVerifier with the conflict latch, after pqcVerify",
  "0x94285fa75db61b7f01c7efa3081a1d33a265defbf84b4137e37741a9ace8144d", "anchor-verifier.md", AV2,
  "recordAnchor(uint64,bytes,bytes,uint64,bytes,bytes)")

e("court", "Court v4: a paid debtor's claim cancelled by 2-of-2 watchtower attestations (pqcVerify)",
  "0x181db7306b1974698960b532febbdf5d356f201cb72ab107ee5f54553d8df256", "court.md", V4, "disprove(bytes32,bytes,address[],bytes[])", ("ClaimDisproved", {"batchIndex": "11"}))
e("court", "Court v4: an unpaid net executed from the debtor's margin after the dispute window",
  "0x50af1ff17f5288954899e66ea19e530a02cf40f8f9b00b9260b0162058f4bc0b", "court.md", V4, "execute(bytes32)", ("ClaimExecuted", {"paidWei": "3500000000000000000"}))
e("court", "Court v4: the creditor collects what it is owed (pull payment)",
  "0x4376c4996d0f6bf7c2bb9c7eacae58b83600d303557159b353cef615f19972cf", "court.md", V4, "withdrawOwed(address)", ("OwedWithdrawn", {"amount": "3500000000000000000"}))

e("court", "Court v5 deployed: firstEpoch 13 (older evidence cannot be replayed), 2-of-3 watchtowers incl. watchtower-3 (own seed), per-payment locks",
  "0x23011ff9484992c6e28a8fa710b6a96b17d9eef8347825779a3c6ee8afab91d2", "court.md", None, None)
e("court", "Court v5: member-a's 40 QOR margin, its ML-DSA-87 key pinned on deposit",
  "0xc1a924ebcfdbdf1a4543c62332e6a707bb64776dc61a20914a64beeac56a15fa", "court.md", V5, "depositMargin(address)", ("MarginDeposited", {"amount": "40000000000000000000"}))
e("court", "Court v3's bond recovered by our own report before anyone else could take it (same epoch-2 evidence)",
  "0x81253a358f11af465bb2f13ff0ad696ce128953e434b2cdbd54ea918b10c2c58", "court.md", V3, "slashEquivocation(bytes,bytes,bytes,bytes)")

n("withdrawal", "Corvid Remit (member-b) sends 1 QOR to its Osmosis testnet address over IBC channel-1 (credited ~15 s later)",
  "BDEBCF251DAAC169A3CDCB32547C96D500B0EC7398DD6225C8BC63C01D2F0D2F", "ibc-exit.md", "/ibc.applications.transfer.v1.MsgTransfer", B,
  events=[{"type": "send_packet", "attrs": {"packet_src_channel": "channel-1"}}])

e("court", "Court v5: a fresh equivocation (epoch 17) slashed, 300 QOR bond: 30 to the reporter, 270 burned",
  "0xb56ccb2e034d38d311516b26c060c0549646fecac8e9e324d25cdadf442befa6", "court.md", V5, "slashEquivocation(bytes,bytes,bytes,bytes)", ("EquivocationSlashed", {"epoch": "17", "amount": "300000000000000000000"}))
n("statement", "Epoch 17: every member co-signs the honest plan, not the operator's false one (court v5 named)",
  "1E77B2ECE07B6EDA5DE9959873A980A5D842374A70D73554E0D35FA04413033D", "court.md", "MsgPostRollupData", A, kind=5)

n("withdrawal", "Batch 27's withdrawals root holds two withdrawals; member-a executes its own with a one-hash Merkle path",
  "DB3052D2EABC2F3C6EE7ABA7F2AD89FA8CD70C3E7EF73E4104DEBA3CAC677D47", "withdrawal.md", "MsgExecuteWithdrawal", A,
  events=[{"type": "rdk_withdrawal_executed", "attrs": {"batch_index": "27", "withdrawal_index": "8", "recipient": A}}])
n("withdrawal", "member-b executes the second withdrawal of batch 27 itself, with its Merkle path",
  "99BC69E6E3D982462A88E5E2732EE4492B8B456239CF652A5C91BF59B88931C1", "withdrawal.md", "MsgExecuteWithdrawal", B,
  events=[{"type": "rdk_withdrawal_executed", "attrs": {"batch_index": "27", "withdrawal_index": "9", "recipient": B}}])

e("receipt", "AnchorVerifier with the creator's ML-DSA-87 key pinned at deployment (rotation refused), every anchor recorded again",
  "0x27cea846a4a4060c6476d74392cb517a6586ebbd94092fea0c704c764342ca74", "anchor-verifier.md", None, None)

NV = "0x49e3f5bddb228d510a94b7311426dc5302b9d4b1"
GATE = "0x546c46b64acec2e8f7b3b4f29ed5e4109f8d0a3b"
PROVE = "proveStaged(bytes,address[4],int256[4],uint256,bytes,bytes32)"
e("receipt", "Netting proven on chain: NettingVerifier verifies the post-quantum STARK of confidential epoch 19's netting (8 obligations) and the operator's ML-DSA-87 netproof signature, 18.0M gas",
  "0x79af99f63c2542a2cc9ec86ad1b98b4a1fdeb88926025250669d07cd86471016", "stark-onchain.md", NV, PROVE, ("NettingProven", {"epoch": "19", "count": "8"}))
e("receipt", "Netting proven on chain for demo epoch 20 (8 obligations), whose obligations anyone can open with the published observer key",
  "0x4932e5cafbee1cdb08645a6e24ac4819134c6a51be41229a26fe0178b13e1593", "stark-onchain.md", NV, PROVE, ("NettingProven", {"epoch": "20", "count": "8"}))
e("court", "NettingGate locks court v5 margin for epoch 19's netting-proven statement (an unproven epoch is refused, NettingNotProven)",
  "0x1275d57fc4632ebe2e4e8f1db8f91633adb32b893f4c8e86392bbf84b1eada2e", "stark-onchain.md", GATE, "lock(bytes,bytes,bytes,uint8)", ("MarginLocked", {}))

V6 = "0x0c5cd829c6d65dbcf01bce0a826f085a10928e26"
LOCK = "lock(bytes,bytes,bytes,uint8)"
NNP = "NettingNotProven(bytes32)"
e("court", "Court v6 deployed: lock and claim require NettingVerifier.proven (verifier fixed at deployment), firstEpoch 25, watchtowers 3, 4 (own seeds) and 1 at quorum 2",
  "0x423d4859b2d48a8c53f2a81bb9cb77bcfa5cc295511552a43584627e7a0f4cc7", "court.md", None, None)
e("receipt", "The daemon proves every epoch on chain: confidential epoch 25 (7 obligations) netting proven by itself in the cycle, 156.4M gas with staging",
  "0x8bde4195a3ef3abced0fab02c8850a416633f19e915d1e57db29e33da10da7ae", "stark-onchain.md", NV, PROVE, ("NettingProven", {"epoch": "25", "count": "7"}))
e("court", "Court v6 locks epoch 25's payment 0 margin once its netting is proven (lock reads NettingVerifier.proven itself)",
  "0x7720f0abf80cc1dcd031fc6e0e869e70c6bd31bdebda6ec068c6618168cebfa3", "court.md", V6, LOCK, ("MarginLocked", {"index": "0", "statementHash": "0x35bff24c378af8aa52b149f0d119d99112eaea6b628d2e6c6375dd772f2b473a"}))

PROBE = "0x3582b8de9ce389acc473266abbe631aba590f99f"
INVALID_PROOF = "0x09bde339"  # NettingVerifier.InvalidProof()
e("receipt", "A tampered STARK (one trace value flipped) is refused by the STARK itself: on epoch 24's statement, not yet proven, NettingVerifier refused it with InvalidProof inside ProofProbe's try/catch, and ProofProbe recorded the selector (the probe's transaction succeeded, status 1)",
  "0x66e9ddf6670280266b9e9f499c20e769943e7ad6b47cf8fe51faa83861881b4a", "stark-onchain.md", PROBE,
  "probe(bytes,address[4],int256[4],uint256,bytes,bytes32)", ("ProveRefused", {"selector": INVALID_PROOF}))
e("receipt", "Then the honest proof of the same epoch 24 statement is accepted: netting proven",
  "0xf10328fb0ee48eb86d371e007278da926c7233d41d06b88d7a0333346993181b", "stark-onchain.md", NV, PROVE, ("NettingProven", {"epoch": "24", "count": "6"}))
e("court", "Court v6 refuses epoch 26's lock before its netting is proven",
  "0xf9b764c131f3158594b2a6df51764306c7cdd0bb593a938fb90277378fe8a954", "court.md", V6, LOCK, reverted=True, replay=NNP)
e("receipt", "The daemon proves epoch 26's netting on chain in its cycle (8 obligations)",
  "0xccdd73032291f1561c058985b0d20f65fd13a187e3e5a63023a07e52155c1251", "stark-onchain.md", NV, PROVE, ("NettingProven", {"epoch": "26", "count": "8"}))
e("court", "Court v6 then locks epoch 26's payment 0, the same statement it refused before the proof",
  "0x87a7a58c62f9790c01e99e1ad4abe5f290de841a3fec9c12c06f6a253549bf63", "court.md", V6, LOCK, ("MarginLocked", {"index": "0", "statementHash": "0x2fd1a30d34093f5c049c8bdbaa07dd51d1c39d1265c38909d15331ad5792fe6f"}))

V7 = "0x815ccb6498c58b9ef67ea8bec1a542cd9ded1a37"
NV2 = "0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733"
PROBE2 = "0x7ebb1a18c9af5a2b34c7a21a55d75041ce8089f6"
PROVE2 = "proveStaged(bytes,address[4],int256[4],uint256,bytes,bytes[4],bytes32)"
e("receipt", "NettingVerifierV2 deployed: STARK with 80 queries and 26 bits (≈ 125 bits classically, set by the Poseidon commitment C; ≈ 73 against a quantum adversary as a heuristic, the classical Johnson-bound term halved), every listed member's ML-DSA-87 cosign2 over C and the member order required, bound to court v7",
  "0x2a36bd10afdaeb3927931ba8811c75b2f012ebbeca63b24a9c86f2cefa94dc31", "stark-onchain.md", None, None)
e("court", "Court v7 deployed: v6 with NettingVerifierV2 (which must name it, same operator, chain and rollup); the debtor's co-signature is the verifier's cosign2, firstEpoch 29",
  "0x982a6d0e9957eb397b3ea6cfa68bab12ae69f5efe3060f3a502dc0237fce8026", "stark-onchain.md", None, None)
n("statement", "Epoch 29: member-a co-signs with cosign2 the commitment C it recomputed from the obligations it opened (equal to the operator's announced C) and the opening's member order",
  "E760E207F9B62B2FE5FD836502C73AC869C8D1B622FD5FD3C8482CC88527CA17", "stark-onchain.md", "MsgPostRollupData", A, kind=10)
e("court", "Court v7 refuses confidential epoch 29's lock before its netting is proven",
  "0x7938816dc2ddfd3bc024515b1c9304d869925aad963d726f9e89361b84dbc6d5", "stark-onchain.md", V7, LOCK, reverted=True, replay=NNP)
e("receipt", "Confidential epoch 29 netting proven by NettingVerifierV2: the v2 STARK, the operator's statement signature and all three members' cosign2 over C, checked with pqcVerify",
  "0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146", "stark-onchain.md", NV2, PROVE2, ("NettingProven", {"epoch": "29", "count": "6"}))
e("court", "Court v7 then locks epoch 29's payment 0 with the debtor's cosign2 read from the verifier's record",
  "0x64b30aafd4701221e2e891f38d7d2752488ff1dfc23b29c128124d62c3d62ead", "stark-onchain.md", V7, LOCK, ("MarginLocked", {"index": "0", "statementHash": "0x73c2748c003f404dc6bff088b58decef837263554aeb43aa1873e9a623985157"}))
e("receipt", "A consistently committed false statement (nets forged by 1 uqor, one constraint violated), signed by the operator and all three members, refused by NettingVerifierV2 at the constraint check: InvalidProof recorded by ProofProbeV2",
  "0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332", "stark-onchain.md", PROBE2,
  "probe(bytes,address[4],int256[4],uint256,bytes,bytes[4],bytes32)", ("ProveRefused", {"selector": INVALID_PROOF}))

V8 = "0x5110226596f0365961902737a0cd34f43e4176d5"
NV3 = "0xcceee0453a1984243d7469c178c5f810e3f83f8b"
PROBE3 = "0xc9dab6adf78f4838224f226b6eb8bec08272c079"
V9 = "0x2090ef4f11dc71d3966c1b0ce52c8da6abf2bc4f"
NV4 = "0x5cc1176773e7af06d8573ec62d66181fc9182b2b"
PROBE4 = "0x23dc5b4519b50771493b7133b8fb823dc215d9af"
PROVE3 = "proveStaged(bytes,address[8],int256[8],uint256,bytes,bytes[8],bytes32)"
PROBE3_FN = "probe(bytes,address[8],int256[8],uint256,bytes,bytes[8],bytes32)"
e("receipt", "NettingVerifierV3 deployed: the netting STARK with a capacity of 8 trading members and 64 obligations per epoch (audit M-1; Foundry-tested, used on chain with 3 members), v2's 80 queries and 26 bits, every listed member's cosign3 over C and the eight ordered slots required, bound to court v8",
  "0x5f071d9e122e19ca40d0af00eea157cea2b031f237de0a524427770e95a63ae8", "stark-onchain.md", None, None)
e("court", "Court v8 deployed: the ClearingCourt source with NettingVerifierV3 (which must name it), the debtor's cosign3 from the verifier's record, firstEpoch 35",
  "0x302a80faa4958182be8e8e92114618de035b8127bd7706b440683f3b5b4eb67f", "stark-onchain.md", None, None)
n("statement", "Epoch 35 (20 obligations, past v2's 16): member-a co-signs with cosign3 the 64-slot commitment C it recomputed and the opening's member order",
  "E4F627E47F9CBDEF483D323F5C2DCD482BF445FC31573A280FF141D0717C8E88", "stark-onchain.md", "MsgPostRollupData", A, kind=12)
e("court", "Court v8 refuses epoch 35's lock before its netting is proven",
  "0x0a6b33a6f202aa69dba27d6b6b2d1f920b709e536197a5be0a4f38c2f5b50980", "stark-onchain.md", V8, LOCK, reverted=True, replay=NNP)
e("receipt", "A tampered v3 proof of epoch 35 (one trace value flipped), statement not yet proven, refused by the STARK: InvalidProof recorded by ProofProbeV3",
  "0x3a3dfe1267c65bbe428e7df6715fb67cbf6535d3159bfe7f632fcecf86d5fb71", "stark-onchain.md", PROBE3, PROBE3_FN, ("ProveRefused", {"selector": INVALID_PROOF}))
e("receipt", "Epoch 35, 20 obligations, netting proven by NettingVerifierV3: the v3 STARK, the operator's statement signature and all three members' cosign3, 14.0M gas",
  "0xbe0143f8951040bc3e717b2be293461211fa9e6afed3ff7046edb192dfc8aa8b", "stark-onchain.md", NV3, PROVE3, ("NettingProven", {"epoch": "35", "count": "20"}))
e("court", "Court v8 then locks epoch 35's payment 0 with the debtor's cosign3 read from the verifier's record",
  "0x2d6fca1f14a294589ab5ed45e5f405d5a771a52885f734dad41b661b1f819708", "stark-onchain.md", V8, LOCK, ("MarginLocked", {"index": "0", "statementHash": "0x73cacbfe4b2d6b92e219d0692f64ecf910d38b9d592f7826eebad9a7c55ed9e6"}))
e("receipt", "NettingVerifierV4 deployed: v3's AIR with salted Merkle leaves, 120 distinct queries (≈ 125 bits classically, set by the Poseidon commitment C; quantum heuristic ≈ 83.6: the classical Johnson-bound FRI term halved, ≈ 102.5, capped by BHT on Keccak-256, ≈ 85, and by the binding of C, ≈ 83.6; docs/SECURITY.md) and its chain id and address in the seed, bound to court v9",
  "0xca00649deb2eea81cf34aadbe87e4f1dd8c57eb4cc0d9ab2673afcf3e4a40c71", "stark-onchain.md", None, None)
e("court", "Court v9 deployed with NettingVerifierV4, firstEpoch 37",
  "0xdca1b1f465962b5fafd117c31146dc04c788a1133f90ec5de2e3692c3307d9d6", "stark-onchain.md", None, None)
e("court", "Court v9 refuses confidential epoch 37's lock before its netting is proven",
  "0xa67f7a1717ddd8ded9180bf0d441fda82b84cff493e31dcd149562e88069e292", "stark-onchain.md", V9, LOCK, reverted=True, replay=NNP)
e("receipt", "A one-word tamper of epoch 37's v4 proof, statement not yet proven, refused at the first Merkle path: InvalidProof recorded by ProofProbeV4",
  "0xfb7b003e1a9fcde04d6edbe5e03ed0d06f39fd35da74e046bf40845915cea40f", "stark-onchain.md", PROBE4, PROBE3_FN, ("ProveRefused", {"selector": INVALID_PROOF}))
e("receipt", "Confidential epoch 37, 18 obligations, netting proven by NettingVerifierV4 (salted leaves, 120 distinct queries, bound to its address) with all three members' cosign3, 21.4M gas",
  "0x5b425ebe8575c4d9cffbb06923c0bdf6bb55978c021954f9481ab4628e202af2", "stark-onchain.md", NV4, PROVE3, ("NettingProven", {"epoch": "37", "count": "18"}))
e("court", "Court v9 then locks epoch 37's payment 0 with the debtor's cosign3",
  "0x6dbd6b1b466182f9114ba7bd422ecd17577cf6b49aa81356ff9149bcb39294ba", "stark-onchain.md", V9, LOCK, ("MarginLocked", {"index": "0", "statementHash": "0xddf077815ad6109154bfdc8d4cf176749c47b9cd671fb415d0507474b63907a9"}))

e("receipt", "The daemon proves its own epochs on NettingVerifierV4: epoch 39 netting proven in its cycle",
  "0x2772c7439370f869b80fc990eef787eca3febaa8c657033e1d47888a536c4df9", "stark-onchain.md", NV4, PROVE3, ("NettingProven", {"epoch": "39"}))
e("court", "Court v9 refuses epoch 40's lock (5 trading members, 36 obligations) before its netting is proven",
  "0x9c05fbca1a7f634a537c45be629016f6bb71793f67750b2e8fe3a92cd3134345", "stark-onchain.md", V9, LOCK, reverted=True, replay=NNP)
e("receipt", "Epoch 40, 5 trading members and 36 obligations, netting proven by NettingVerifierV4 with all five members' cosign3, 22.0M gas",
  "0xd07ad708dc4ad222681280555c3cc24d9d3a69733ba6b7c7b57ea9a2b4d25c60", "stark-onchain.md", NV4, PROVE3, ("NettingProven", {"epoch": "40", "count": "36"}))
e("court", "Court v9 locks epoch 40's payment 0, whose debtor is member-e, one of the two members enrolled with their own seeds",
  "0xc4f4a283be097f2b539cd5c36c51587ead3395d62011620f4d11aaf3f1326112", "stark-onchain.md", V9, LOCK, ("MarginLocked", {"index": "0", "debtor": "0x2197a68c2771d0550d09ae656e5ddd81b2afbd14", "statementHash": "0xe4c2795efe4aae8f8ecc34c9a8e33dd86ad68756a32b23588e16e78a8ffc5798"}))
e("receipt", "A forged v4 proof with every commitment consistent (1,320 Merkle paths open, 120 distinct positions; nets moved by 1 uqor; operator and members signing) refused by NettingVerifierV4: the chain records ProveRefused(InvalidProof) via ProofProbeV4; the TypeScript and Python verifiers, run on the same calldata, place the failure at the out-of-domain check",
  "0x4ffb21ec5d028660d6903801db90a11462b7edb6553ebb2c5fb57c61f1f920c9", "stark-onchain.md", PROBE4, PROBE3_FN, ("ProveRefused", {"selector": INVALID_PROOF}))

D40 = "0xe4c2795efe4aae8f8ecc34c9a8e33dd86ad68756a32b23588e16e78a8ffc5798"
for tx, idx, debtor, who in (
        ("0x7ab2fb607326a997d00b4a59758c8cb20330f6272dbd7a2900e9decd6217ca03", 1, "0x8bbc2a6b178f881fe7c096d86663ffe873c29854", "member-d, the other member enrolled with its own seed"),
        ("0xb3ef20977b8df81a955c56c4884390f7b605571d2adc54bc5478ea7d16c37a6d", 2, "0x971baba8f4fe400091475629ff4385d18786679c", "member-b"),
        ("0x7a40f11633c9956b5d17f861992dbc7f152e38cccfc752bd8b393c92c492948d", 3, "0x971baba8f4fe400091475629ff4385d18786679c", "member-b")):
    e("court", f"Court v9 locks epoch 40's payment {idx} (debtor {who}) after its netting is proven",
      tx, "stark-onchain.md", V9, LOCK, ("MarginLocked", {"index": str(idx), "debtor": debtor, "statementHash": D40}))
e("court", "NettingGate refuses to lock court v5 margin for unproven epoch 18",
  "0x5e049813b2b6cc86266be50e759681f380c10894b4961307c38298928484cac3", "stark-onchain.md", GATE, LOCK, reverted=True, replay=NNP)
e("receipt", "Demo epoch 33, 5 obligations, netting proven by NettingVerifierV2 with all three members' cosign2 (record rebuilt from the chain by tools/epoch_record.py)",
  "0x054ff584e14d169463b40332697d1bec808a5f9100ec1222dd616b4153a2eaf8", "stark-onchain.md", NV2, PROVE2, ("NettingProven", {"epoch": "33", "count": "5"}))

NV5 = "0x9bf73f4289a65eff580be16469386e862571d1b9"
V10 = "0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f"
RPROBE = "0x9fae786877834f2bdb31f763e8ff584a162e2478"
DSIG = "0xd7f12399dfa4df8c5d960b3488133cc8690baae1"
MKEYS = "0x7ea028a55693ac66d87549e6540c77c246226759"
PROVE5 = "proveStaged(bytes,address[8],int256[8],uint256,bytes,bytes[8],(uint256[64],uint256[64]),bytes32)"
ATTEST = "attestLeaves(uint64,address[],uint256[],bytes[])"
RPROBE_FN = "probe(address,bytes,uint256)"
e("receipt", "Confidential epoch 43 (6 trading members, 30 obligations) netting proven by NettingVerifierV5 for court v10, after every debtor's ML-DSA-87 signature over its obligation's leaf was checked on chain",
  "0x56de493f991242a3f41b6fd4b8165678b7babd59d52ba69cb872e6e7c7426964", "stark-onchain.md", NV5, PROVE5, ("NettingProven", {"epoch": "43", "count": "30"}))
e("pqc", "DebtorSignatures checks the debtors' ML-DSA-87 signatures over epoch 43's obligation leaves, slots 0-9 (10 signatures, pqcVerify through MemberKeys.verifyAt)",
  "0x1e2a7c45184c461f5f757a1dfc92c9e6336b1139109d917a02260f0bcb1babfa", "stark-onchain.md", DSIG, ATTEST, ("LeafAttested", {"epoch": "43"}))
e("pqc", "DebtorSignatures checks the debtors' ML-DSA-87 signatures over epoch 43's obligation leaves, slots 10-19 (10 signatures, pqcVerify through MemberKeys.verifyAt)",
  "0xbc8e9439dfc1e50637fb6990b79073d25fcc7a22e20fdf2f1e8cb0ce66a63537", "stark-onchain.md", DSIG, ATTEST, ("LeafAttested", {"epoch": "43"}))
e("pqc", "DebtorSignatures checks the debtors' ML-DSA-87 signatures over epoch 43's obligation leaves, slots 20-29 (10 signatures, pqcVerify through MemberKeys.verifyAt)",
  "0x695bb0e347eb91c1d018ef6385740163fea88a5cf11a69892d9f7cbac64bd836", "stark-onchain.md", DSIG, ATTEST, ("LeafAttested", {"epoch": "43"}))
e("court", "Court v10 refuses epoch 43's lock before its proof; RevertProbe records the revert reason on chain: NettingNotProven",
  "0x66b2b5b2d349f75681db91076b4393f560d684e4723b1dc8bfcef1f173df4ada", "stark-onchain.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": "0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f", "reason": "0xb832f8a9"}))
e("pqc", "A forged debtor signature (another member's key over epoch 43's slot-0 leaf) is refused by DebtorSignatures: BadDebtorSignature, recorded by RevertProbe",
  "0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0", "stark-onchain.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": "0xd7f12399dfa4df8c5d960b3488133cc8690baae1", "reason": "0x3df7850a"}))
e("pqc", "Epoch 43's staged proof submitted without the debtors' signatures is refused by NettingVerifierV5: MissingDebtorSignature, recorded by RevertProbe",
  "0x880ce88c1e622373c2848a43ad9b3d47ef82e3bad67bea823b9af91f31b58a51", "stark-onchain.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": "0x9bf73f4289a65eff580be16469386e862571d1b9", "reason": "0xa412b8c9"}))
e("pqc", "MemberKeys re-pins member-f's rotated ML-DSA-87 key for court v10 from epoch 44, signed by its old key",
  "0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8", "key-rotation.md", MKEYS, "rotate(address,address,bytes,uint64,bytes)", ("KeyRotated", {"court": "0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f", "effectiveEpoch": "44"}))
e("pqc", "Member-f's epoch-44 leaf signed with its rotated-out key is refused by DebtorSignatures (MemberKeys assigns the new key from epoch 44): BadDebtorSignature, recorded by RevertProbe",
  "0x3a55404f0ed636d1d8b505a8a842b2225abc32550220e7253f1e4a6429ad430b", "key-rotation.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": "0xd7f12399dfa4df8c5d960b3488133cc8690baae1", "reason": "0x3df7850a"}))
e("receipt", "Confidential epoch 44 (6 trading members, 24 obligations) netting proven by NettingVerifierV5, member-f's debtor and member signatures under its rotated key",
  "0x0454c197ffa4d1dd0205c9dcffc674af1b2546f46dcba81ac19af5f0e0028f2d", "key-rotation.md", NV5, PROVE5, ("NettingProven", {"epoch": "44", "count": "24"}))
e("court", "Court v10 refuses member-f's epoch-44 lock co-signed with its rotated-out key: BadCosignature, recorded by RevertProbe",
  "0x424f853478f333afe7e32b39f0cb8738a6c3f2527dd2c0f96509f9a5b41632ef", "key-rotation.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": "0x0e057831c8bf899a1006f30e8ecd73b51d6e2a6f", "reason": "0xb6b1827d"}))
e("court", "Court v10 locks member-f's epoch-44 payment 2 co-signed with its rotated key",
  "0x8bac6d948ff4859709b31dcc556163ba4ac68e7ba017e9203f05806abb3172d4", "key-rotation.md", V10, LOCK, ("MarginLocked", {"index": "2", "debtor": "0x5e603c2161da4e70370fc932627ae7ff5048fae8", "statementHash": "0x6695fa731c95a94709bd51203be35e99eacb2bd0759c2dbc6986a2d8c4bb012a"}))

# C112-C120 as committed in evidence/claims.json: batch 74 withdrawals, the IBC exit, AnchorRegistry finality
claims.append({'requirement': 'withdrawal', 'claim': 'member-d (its own seed) signs a 1.5 QOR qledger-v1 withdrawal to its own L1 address, after depositing 6 QOR', 'lane': 'native', 'tx': '16FBE4148294D0F85EB9F2E2B8544BBA504EE8ECE55600F5089859287D705880', 'evidence': 'withdrawal.md', 'check': {'type': '/qorechain.rdk.v1.MsgPostRollupData', 'signer': 'qor13w7z56ch37yple7qjmvxvcllapeu9xz5xhxj3p', 'qledgerTx': True}})
claims.append({'requirement': 'withdrawal', 'claim': "Batch 74 commits member-d's and member-e's three withdrawals in one withdrawals root (anchored with ML-DSA-87)", 'lane': 'native', 'tx': '2CD25227DB3B318E0DC33337DE2382E132F51FB9E2278FE7A424D6CB8073C5EB', 'evidence': 'withdrawal.md', 'check': {'type': '/qorechain.rdk.v1.MsgSubmitBatch', 'signer': 'qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5', 'events': [{'type': 'rdk_inbox_consumed'}]}})
claims.append({'requirement': 'withdrawal', 'claim': "member-d executes withdrawal 50 of batch 74 (1.5 QOR to its own address) itself, with a two-hash Merkle path over the batch's three withdrawals", 'lane': 'native', 'tx': '8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34', 'evidence': 'withdrawal.md', 'check': {'type': '/qorechain.rdk.v1.MsgExecuteWithdrawal', 'signer': 'qor13w7z56ch37yple7qjmvxvcllapeu9xz5xhxj3p', 'events': [{'type': 'rdk_withdrawal_executed', 'attrs': {'batch_index': '74', 'withdrawal_index': '50', 'recipient': 'qor13w7z56ch37yple7qjmvxvcllapeu9xz5xhxj3p'}}]}})
claims.append({'requirement': 'withdrawal', 'claim': "member-e executes withdrawal 51 of batch 74 (2.5 QOR to its own address) itself, with a two-hash Merkle path over the batch's three withdrawals", 'lane': 'native', 'tx': 'E0BB9A8C454DA25A3229BC5F7473DA7B54FBBE4507023D0EFFD8485DA3994016', 'evidence': 'withdrawal.md', 'check': {'type': '/qorechain.rdk.v1.MsgExecuteWithdrawal', 'signer': 'qor1yxt6drp8w8g92rgf4ejkuhwasxe2l0g5f2yjzm', 'events': [{'type': 'rdk_withdrawal_executed', 'attrs': {'batch_index': '74', 'withdrawal_index': '51', 'recipient': 'qor1yxt6drp8w8g92rgf4ejkuhwasxe2l0g5f2yjzm'}}]}})
claims.append({'requirement': 'withdrawal', 'claim': "member-d executes withdrawal 52 of batch 74 (1.25 QOR to its own address) itself, with a two-hash Merkle path over the batch's three withdrawals", 'lane': 'native', 'tx': '851CC8F51090DDAFB52A920DA28BE6BDF78CABAE42DDB350EACCDA1A140E766C', 'evidence': 'withdrawal.md', 'check': {'type': '/qorechain.rdk.v1.MsgExecuteWithdrawal', 'signer': 'qor13w7z56ch37yple7qjmvxvcllapeu9xz5xhxj3p', 'events': [{'type': 'rdk_withdrawal_executed', 'attrs': {'batch_index': '74', 'withdrawal_index': '52', 'recipient': 'qor13w7z56ch37yple7qjmvxvcllapeu9xz5xhxj3p'}}]}})
claims.append({'requirement': 'withdrawal', 'claim': 'member-d sends 1 QOR of its withdrawal to its Osmosis testnet address over IBC channel-1 (credited ~15 s later)', 'lane': 'native', 'tx': 'FD7E260C798383E21C0453DDF845D2D5F95C5B2DA5DA93D7600E85D709E6A9DE', 'evidence': 'ibc-exit.md', 'check': {'type': '/ibc.applications.transfer.v1.MsgTransfer', 'signer': 'qor13w7z56ch37yple7qjmvxvcllapeu9xz5xhxj3p', 'events': [{'type': 'send_packet', 'attrs': {'packet_src_channel': 'channel-1'}}]}})
claims.append({'requirement': 'receipt', 'claim': "The AnchorRegistry records setoff-1's batch 0 anchor after pqcVerify; the batch 0 settlement receipt's root is this registered root", 'lane': 'evm', 'tx': '0x6c8fc7cc5e8597b85761564de34672ec6e8450bb9753247b74ab9b89b019e6b1', 'evidence': 'anchor-registry.md', 'check': {'to': '0x77c0b7128fe92b450cb0a87e98560749f549589d', 'function': 'recordAnchor(string,address,uint64,bytes,bytes,uint64,bytes,bytes)', 'from': '0xf0bb13b306db54a66c6289a5b6c3189848875080', 'event': {'name': 'AnchorRecorded', 'args': {'layerHeight': '0', 'stateRoot': '0x3b748a22b9f669ce0590dbc17e2f324e4929195b3ce34b89b1a359b13edf0b80'}}}})
claims.append({'requirement': 'receipt', 'claim': "Both watchtowers attest setoff-1's batch 0 final in the AnchorRegistry (ML-DSA-87, quorum 2)", 'lane': 'evm', 'tx': '0x10c10e56978b9e24d0b6d751c22117d47f5cb005f623df81f7aee61a8f3ca129', 'evidence': 'anchor-registry.md', 'check': {'to': '0x77c0b7128fe92b450cb0a87e98560749f549589d', 'function': 'attestFinal(string,address,uint64,bytes,address[],bytes[])', 'from': '0xf0bb13b306db54a66c6289a5b6c3189848875080', 'event': {'name': 'AnchorFinal', 'args': {'layerHeight': '0'}}}})
claims.append({'requirement': 'receipt', 'claim': "Both watchtowers attest setoff-1's batch 74 (the withdrawals batch) final in the AnchorRegistry", 'lane': 'evm', 'tx': '0x45f3928b7827d97ec2d6fdeca5fc984bb41ffa471265f760e7f247ade8810870', 'evidence': 'anchor-registry.md', 'check': {'to': '0x77c0b7128fe92b450cb0a87e98560749f549589d', 'function': 'attestFinal(string,address,uint64,bytes,address[],bytes[])', 'from': '0xf0bb13b306db54a66c6289a5b6c3189848875080', 'event': {'name': 'AnchorFinal', 'args': {'layerHeight': '74', 'stateRoot': '0x040f1607351d222bcb5a4b7422270ca1dfc72fbce3923cb66843679bf2c3e66e'}}}})

D47 = "0x81b4821feb2a02325e1eb8947ba9985207504b4474047ccbce2cadadf2c54ac8"
CLAIM = "claim(bytes,bytes,bytes,uint8)"
MEMBER_D_EVM = "0x8bbc2a6b178f881fe7c096d86663ffe873c29854"
MEMBER_E_EVM = "0x2197a68c2771d0550d09ae656e5ddd81b2afbd14"
MEMBER_F_EVM = "0x5e603c2161da4e70370fc932627ae7ff5048fae8"
e("court", "Court v10 refuses a claim on demo epoch 47's statement before its netting is proven; RevertProbe records NettingNotProven",
  "0x548983654872e94e137fb53bc599fd5c4d369628394d9d85b47e9a99741ce0c4", "court-v10.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": V10, "selector": "0x0f5231cb", "reason": "0xb832f8a9"}))
e("receipt", "Demo epoch 47 (member-d, member-e, member-f, 3 obligations) netting proven by NettingVerifierV5",
  "0xfc61178f7bbce5d43cf3e739d5693e139098af29e4f81ef35fef7f77d25f51ea", "court-v10.md", NV5, PROVE5, ("NettingProven", {"epoch": "47", "count": "3"}))
e("court", "A false claim opened on court v10: epoch 47's payment 0, which member-f paid before settleBy",
  "0xe0a4c095de65468d996b883fc098530fe03da132ed31f793446aad10296b0492", "court-v10.md", V10, CLAIM, ("ClaimOpened", {"statementHash": D47, "index": "0", "debtor": MEMBER_F_EVM, "amountWei": "1250000000000000000"}))
e("court", "The relayer submits member-e's claim on member-d's unpaid 2.5 QOR on court v10 (anyone may submit; the contract pays member-e): epoch 47's payment 1, past settleBy",
  "0x210c55df9e1e5a72758ba4443643f5b269d553ff790d5520dcc82aae80243e8e", "court-v10.md", V10, CLAIM, ("ClaimOpened", {"statementHash": D47, "index": "1", "debtor": MEMBER_D_EVM, "creditor": MEMBER_E_EVM, "amountWei": "2500000000000000000"}))
e("court", "Court v10 refuses to execute member-e's claim inside its dispute window; RevertProbe records DisputeWindowOpen",
  "0x1dce78e9823479f36dd48941c25074b690b2b14276d24e618a042bb0581fb56e", "court-v10.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": V10, "reason": "0x14a30b86"}))
n("watchtower", "watchtower-3 attests (ML-DSA-87, PAID) that member-f's epoch-47 payment 0 executed in finalized batch 80",
  "25D17A8F388A6A2D7E6D02A65E1548E1F811C37C75C8D0AB2AAC9AFA332BF724", "court-v10.md", "MsgPostRollupData", "qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr", kind=6)
n("watchtower", "watchtower-4 attests the same payment (PAID, ML-DSA-87)",
  "34B491DA72AFBC0A89A73EEC3819527AB1D86F35CDFD92CEFB05E76552616A94", "court-v10.md", "MsgPostRollupData", "qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h", kind=6)
e("court", "Court v10 cancels the false claim with watchtower-3's and watchtower-4's attestations (2 of its 4 seats, pqcVerify), before it could execute",
  "0x17b18cbc724aedb9e84abe00a97e5436b2059b4a7dd3fc49c78287784f686444", "court-v10.md", V10, "disprove(bytes32,bytes,address[],bytes[])", ("ClaimDisproved", {"claimId": "0xecc5e3e71bffa394ea718df216e064825480df57848f32da5371da4957af3f06", "batchIndex": "80"}))
e("court", "Court v10 executes member-e's undisputed claim: 2.5 QOR from member-d's margin, no shortfall",
  "0x92e2f287d1e06880f4828c5352b67f1079e3c15f0c1f27070896460028d200b3", "court-v10.md", V10, "execute(bytes32)", ("ClaimExecuted", {"creditor": MEMBER_E_EVM, "paidWei": "2500000000000000000", "shortfallWei": "0"}))
e("court", "member-e is paid the 2.5 QOR to its own address (pull payout, withdrawOwed)",
  "0xe13b874bd0fa7aa33b5666f0f82e8f17521cd9fb611076aa22db6b841ad52c58", "court-v10.md", V10, "withdrawOwed(address)", ("OwedWithdrawn", {"creditor": MEMBER_E_EVM, "amount": "2500000000000000000"}))

NV6 = "0x1b0d35e50d12f5df8412f0e1c44562fea349e560"
V11 = "0x75d920f0e3acf2b4984adef2995dbb0a215e4c3d"
PROVE6 = "proveStaged(bytes,address[8],int256[8],uint256[2],bytes,bytes[8],uint256[16],bytes32)"
e("receipt", "Confidential epoch 55 (6 trading members, 16 obligations) netting proven by NettingVerifierV6 for court v11: no obligation's debtor on chain, every member's ML-DSA-87 cosign6 over C and its debt-set root checked with pqcVerify (25,331,531 gas)",
  "0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836", "stark-onchain.md", NV6, PROVE6, ("NettingProven", {"epoch": "55", "count": "16"}))
e("court", "Court v11 refuses epoch 55's lock before its proof; RevertProbe records the revert reason on chain: NettingNotProven",
  "0x269e83d41390d75c4e8950dd51afbdf260701bf9b608a89e5ccce356514b02d5", "stark-onchain.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": V11, "reason": "0xb832f8a9"}))
e("pqc", "Epoch 55's staged proof with two members' debt-set roots swapped, every member co-signing the swapped set, is refused by NettingVerifierV6's STARK: InvalidProof, recorded by RevertProbe",
  "0x0f8bdf721aeadcaded56a31bec6f8366d3d6437c2037925d5112e97ffaf0ba9c", "stark-onchain.md", RPROBE, RPROBE_FN, ("CallRefused", {"target": NV6, "reason": "0x09bde339"}))
e("receipt", "Demo epoch 56 (6 trading members, 27 obligations) netting proven by NettingVerifierV6, every member's cosign6 checked with pqcVerify (25,303,810 gas)",
  "0x0b20aacc92b89983d0fad13b598334d9f437996f27fb024065549b0306710040", "stark-onchain.md", NV6, PROVE6, ("NettingProven", {"epoch": "56", "count": "27"}))

out = [{"id": f"C{i + 1}", **c} for i, c in enumerate(claims)]
with open("evidence/claims.json", "w") as f:
    json.dump({"chainId": "qorechain-diana", "rollupId": "setoff-1", "claims": out}, f, indent=1)
    f.write("\n")
print(len(out), "claims")

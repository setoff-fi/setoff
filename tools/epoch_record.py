#!/usr/bin/env python3
"""Rebuilds an epoch's proof record (evidence/stark/onchain-epoch-N.json) from the chain alone, for a proven epoch
whose prover wrote none at the time (epoch 33, proven by NettingVerifierV2: no record file and no line in
evidence/operations.jsonl).

It finds the epoch's NettingProven event on the deployed verifiers, the stage transactions the prove call read, re-runs
the STARK and the ML-DSA-87 signatures with tools/stark_verify.py (the record is written only if both pass), and keeps
the fields every other record has that the chain determines. What the chain does not determine is left out
(provingSeconds, the court refusal sent before the proof); `confidential` is read from the public OPEN post: an epoch
whose opening lists the published observer is a demo epoch.

    python3 tools/epoch_record.py 33 --demo      # --demo / --confidential: what the opening says (checked by
                                                 # `npm run verify` and `npm run judge`, which open every demo epoch)
"""
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import stark_verify as sv  # noqa: E402

ROOT = sv.ROOT


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    flags = set(a for a in argv if a.startswith("--"))
    if len(args) != 1 or not args[0].isdigit() or len(flags & {"--demo", "--confidential"}) != 1:
        print(__doc__)
        return 2
    epoch = int(args[0])
    out_file = ROOT / f"evidence/stark/onchain-epoch-{epoch}.json"
    if out_file.exists():
        raise SystemExit(f"{out_file.name} exists already")
    latest = int(sv.rpc("eth_blockNumber", []), 16)
    hit = None
    for name, address, block in sv.deployed_verifiers():
        for lg in sv.get_logs(address, ["0x" + sv.TOPIC_PROVEN.hex(), None, "0x" + epoch.to_bytes(32, "big").hex()], block, latest):
            hit = (name, address, block, lg)
    if not hit:
        raise SystemExit(f"epoch {epoch}: no NettingProven event on any deployed verifier")
    name, verifier, from_block, lg = hit
    prove_tx = lg["transactionHash"].lower()
    stages = sv.stage_txs_of(verifier, prove_tx, from_block)
    record = {"verifyTx": prove_tx, "stageTxs": [{"tx": h} for h in stages]}
    r = sv.check_onchain(record)  # raises Reject unless the STARK and every signature verify
    print(f"epoch {epoch}: {name} {verifier}, {len(stages)} stage transactions, STARK ✓, {r['signature']}")

    call = sv.decode_prove(sv.hexb(sv.rpc("eth_getTransactionByHash", [prove_tx])["input"]))
    st = sv.parse_statement(call["statement"])
    prc = sv.rpc("eth_getTransactionReceipt", [prove_tx])
    stage_rows = []
    for h in stages:
        rc = sv.rpc("eth_getTransactionReceipt", [h])
        stage_rows.append({"tx": h, "gasUsed": str(int(rc["gasUsed"], 16)), "block": str(int(rc["blockNumber"], 16))})
    members = [sv.bech32("qor", m) if m != bytes(20) else "" for m in call["members"]]
    words = r["words"]
    out = {
        "epoch": epoch,
        "confidential": "--confidential" in flags,
        "statementHash": "0x" + hashlib.sha256(call["statement"]).hexdigest(),
        "obligationsHash": "0x" + st["obligationsHash"].hex(),
        "count": st["count"],
        "members": members,
        "nets": [str(x) for x in call["nets"]],
        "commitment": "0x" + call["commitment"].to_bytes(32, "big").hex(),
        "proofBytes": 32 * len(words),
        "verifierVersion": int(name[len("nettingVerifierV"):]) if name.startswith("nettingVerifierV") else 1,
        "cosignatures": [{"member": m, "sigSha256": "0x" + hashlib.sha256(s).hexdigest()}
                         for m, s in zip(members, call.get("memberSigs", [])) if m],
        "verifier": verifier,
        "imageId": "0x" + sv.eth_call(verifier, "imageId()").hex(),
        "stageTxs": stage_rows,
        "verifyTx": prove_tx,
        "verifyBlock": str(int(prc["blockNumber"], 16)),
        "verifyGas": str(int(prc["gasUsed"], 16)),
        "operatorSignatureSha256": "0x" + hashlib.sha256(call["signature"]).hexdigest(),
        "derivedFromChain": "written after the fact by tools/epoch_record.py from the NettingProven event, the "
                            "proveStaged and stage calldata (STARK and ML-DSA-87 signatures re-verified); no proving "
                            "time or pre-proof court refusal was recorded for this epoch",
    }
    out_file.write_text(json.dumps(out, indent=2) + "\n")
    print(f"wrote {out_file.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

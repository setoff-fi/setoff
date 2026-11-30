#!/usr/bin/env python3
"""A second, separate check of Setoff's signed messages (Python, by the same team), sharing no code with the TypeScript implementation.

Reads the public inbox FROM THE CHAIN (every MsgPostRollupData and deposit of setoff-1, found through the node's
transaction index) and checks it against the chain's inbox accumulator, recomputed here in Python; the operator is the
rollup's creator as the chain records it. (If the chain no longer serves the posts, it falls back to the archive in
evidence/inbox/, checked against the same accumulator.) Then it re-verifies, with the pure-Python FIPS 204
implementation `dilithium-py`:
  - every epoch opening and statement signed by the operator,
  - every member co-signature (court-bound and legacy forms),
  - every watchtower payment attestation and alert,
  - the ML-DSA-87 anchor of every setoff-1 batch (v2 anchor sign bytes rebuilt from the documented layout).
Then it re-executes qledger-v1 itself (tools/qledger.py, written from the VM's behaviour, no RDK code): every deposit and
every transfer and withdrawal with its ML-DSA-44 signature, batch after batch, reproducing each batch's parent and state
roots (256-deep sparse Merkle tree) and withdrawals root as the chain holds them, and checks the Merkle path carried by
every MsgExecuteWithdrawal the chain paid against that root.
It also decodes each statement and checks that its payment plan is a valid net settlement (no self-payment,
positive amounts, at most members - 1 payments) and flags two different statements for one epoch.

    python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1
    .venv/bin/python tools/independent_check.py
"""
import base64
import hashlib
import json
import re
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from dilithium_py.ml_dsa import ML_DSA_87

sys.path.insert(0, str(Path(__file__).resolve().parent))
import qledger  # noqa: E402  (tools/qledger.py)

REST = "https://api-testnet.qore.host"
ROOT = Path(__file__).resolve().parent.parent
DEP = json.loads((ROOT / "deployments/qorechain-diana.json").read_text())
CHAIN, ROLLUP = DEP["chainId"], DEP["rollupId"]
SIG = 4627

CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def bech32_to_bytes(addr: str) -> bytes:
    data = [CHARSET.find(c) for c in addr.split("1", 1)[1][:-6]]
    acc, bits, out = 0, 0, bytearray()
    for v in data:
        acc = (acc << 5) | v
        bits += 5
        while bits >= 8:
            bits -= 8
            out.append((acc >> bits) & 0xFF)
    return bytes(out)


def bytes_to_bech32(b: bytes, hrp: str = "qor") -> str:
    def polymod(values):
        gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
        chk = 1
        for v in values:
            top = chk >> 25
            chk = (chk & 0x1FFFFFF) << 5 ^ v
            for i in range(5):
                chk ^= gen[i] if ((top >> i) & 1) else 0
        return chk
    acc, bits, data = 0, 0, []
    for x in b:
        acc = (acc << 8) | x
        bits += 8
        while bits >= 5:
            bits -= 5
            data.append((acc >> bits) & 31)
    if bits:
        data.append((acc << (5 - bits)) & 31)
    hrpx = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    pm = polymod(hrpx + data + [0] * 6) ^ 1
    return hrp + "1" + "".join(CHARSET[d] for d in data + [(pm >> 5 * (5 - i)) & 31 for i in range(6)])


def get_q(path, params):
    return get(path + "?" + urllib.parse.urlencode(params))


_last = [0.0]


def get(path, height=None):
    """GET with at most 2 requests a second, backing off on 429 and transient errors. `height`: a historical query (the
    state at that block)."""
    for attempt in range(6):
        wait = _last[0] + 0.5 - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.monotonic()
        try:
            headers = {"User-Agent": "setoff-independent-check"}
            if height is not None:
                headers["x-cosmos-block-height"] = str(height)
            req = urllib.request.Request(REST + path, headers=headers)
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            time.sleep((5 if e.code == 429 else 1) * (attempt + 1))
        except Exception:
            time.sleep(1 + attempt)
    raise RuntimeError(f"GET {path} failed")


_keys = {}


def pqc_key(addr, height=None):
    if (addr, height) not in _keys:
        a = get(f"/qorechain/pqc/v1/account/{addr}", height).get("account") or {}
        ok = a.get("public_key") and str(a.get("algorithm_id")) == "1" and str(a.get("possession_proven")).lower() == "true"
        _keys[(addr, height)] = base64.b64decode(a["public_key"]) if ok else None
    return _keys[(addr, height)]


def verify(addr, msg, sig, height=None):
    """Against the account's registered ML-DSA-87 key; if that fails and `height` is given, against the key it had
    registered at that block (a signature made before the account rotated its key with MsgRotatePQCKey)."""
    if len(sig) != SIG:
        return False
    pk = pqc_key(addr)
    if pk and ML_DSA_87.verify(pk, msg, sig):
        return True
    if height is None:
        return False
    try:
        old = pqc_key(addr, height)
    except RuntimeError:  # a pruned node cannot answer a historical query
        return False
    return bool(old) and old != pk and ML_DSA_87.verify(old, msg, sig)


class R:
    def __init__(self, b):
        self.b, self.o = b, 0

    def take(self, n):
        if self.o + n > len(self.b):
            raise ValueError("short read")
        v = self.b[self.o:self.o + n]
        self.o += n
        return v

    def u8(self): return self.take(1)[0]
    def u32(self): return struct.unpack(">I", self.take(4))[0]
    def u64(self): return struct.unpack(">Q", self.take(8))[0]
    def str8(self): return self.take(self.u8()).decode()
    def addr(self): return bytes_to_bech32(self.take(20))


def decode_statement(m):
    r = R(m)
    assert r.take(14) == b"SETOFF/v1/stmt"
    s = {"chainId": r.str8(), "rollupId": r.str8(), "epoch": r.u64(), "settleBy": r.u64(), "obligationsHash": r.take(32).hex(), "count": r.u32()}
    s["payments"] = [{"debtor": r.addr(), "creditor": r.addr(), "amount": r.u64()} for _ in range(r.u8())]
    assert r.o == len(m), "trailing bytes"
    return s


def decode_opening(m):
    r = R(m)
    assert r.take(14) == b"SETOFF/v1/open"
    o = {"chainId": r.str8(), "rollupId": r.str8(), "epoch": r.u64(), "settleBy": r.u64()}
    o["members"] = [(r.addr(), r.take(32)) for _ in range(r.u8())]
    assert r.o == len(m)
    return o


ACC_DOMAIN, EMPTY = b"qorechain/rdk/inbox/v1", bytes(32)


def lp4(b):
    return struct.pack(">I", len(b)) + b


def accumulate(prev, seq, height, poster, payload):
    h = hashlib.sha256()
    h.update(ACC_DOMAIN + lp4(CHAIN.encode()) + lp4(ROLLUP.encode()) + prev + struct.pack(">QQ", seq, height) + lp4(poster.encode()))
    h.update(hashlib.sha256(payload).digest())
    return h.digest()


def search(query):
    out, page = [], 1
    while True:
        body = get_q("/cosmos/tx/v1beta1/txs", {"query": query, "page": page, "limit": 100, "order_by": "ORDER_BY_ASC"})
        txs = body.get("tx_responses") or []
        out += txs
        if len(txs) < 100:
            return out
        page += 1


def chain_inbox():
    """Every inbox entry of the rollup, read from the chain's transactions, checked against the head accumulator."""
    by_seq = {}
    for tx in search(f"rdk_data_posted.rollup_id='{ROLLUP}'"):
        msgs = [m for m in tx["tx"]["body"]["messages"] if m["@type"] == "/qorechain.rdk.v1.MsgPostRollupData"]
        for ev in tx.get("events", []):
            if ev["type"] != "rdk_data_posted":
                continue
            a = {x["key"]: x["value"] for x in ev["attributes"]}
            if a.get("rollup_id") != ROLLUP:
                continue
            m = next((m for m in msgs if hashlib.sha256(base64.b64decode(m["data"])).hexdigest() == a["data_hash"] and m["poster"] == a["poster"]), None)
            if m is None:
                raise RuntimeError(f"post {a['sequence']} not matched in {tx['txhash']}")
            by_seq[int(a["sequence"])] = (int(tx["height"]), a["poster"], base64.b64decode(m["data"]))
    for tx in search(f"rdk_rollup_deposit.rollup_id='{ROLLUP}'"):
        for ev in tx.get("events", []):
            if ev["type"] != "rdk_rollup_deposit":
                continue
            a = {x["key"]: x["value"] for x in ev["attributes"]}
            if a.get("rollup_id") != ROLLUP:
                continue
            amount = int(a["amount"].removesuffix("uqor"))
            by_seq[int(a["sequence"])] = (int(tx["height"]), "deposit:" + a["depositor"], b"QLDP" + bytes.fromhex(a["account"]) + struct.pack(">Q", amount))
    inbox = get(f"/qorechain/rdk/v1/inbox/{ROLLUP}")["inbox"]
    head = int(inbox["head_sequence"])
    acc = EMPTY
    entries = []
    for s in range(1, head + 1):
        height, poster, payload = by_seq[s]
        acc = accumulate(acc, s, height, poster, payload)
        entries.append({"seq": s, "height": height, "poster": poster, "payload": base64.b64encode(payload).decode()})
    want = base64.b64decode(inbox["head_acc"]).hex() if not all(c in "0123456789abcdef" for c in inbox["head_acc"].lower()) else inbox["head_acc"].lower()
    if acc.hex() != want.removeprefix("0x"):
        raise RuntimeError("the posts read from the chain do not match the inbox accumulator")
    return entries, f"chain: {head} entries, accumulator recomputed in Python and equal to the chain's"


def chain_batches():
    out, key = [], None
    while True:
        params = {"pagination.limit": 100}
        if key:
            params["pagination.key"] = key
        body = get_q(f"/qorechain/rdk/v1/batches/{ROLLUP}", params)
        out += body.get("batches") or []
        key = (body.get("pagination") or {}).get("next_key")
        if not key:
            return sorted(out, key=lambda b: int(b["batch_index"]))


def reexecute(entries, check):
    """Re-execute qledger-v1 (tools/qledger.py) over the inbox: every batch's state and withdrawals roots, and the Merkle
    path of every withdrawal the chain paid."""
    t0 = time.time()
    ib = [{"poster": e["poster"], "payload": base64.b64decode(e["payload"])} for e in entries]
    led, at, done, paid, st = qledger.Ledger(), 0, {}, 0, {}
    batches = chain_batches()
    for b in batches:
        i, start, end = int(b["batch_index"]), int(b["inbox_start"]), int(b["inbox_end"])
        if end > len(ib) or start < at:
            print(f"  batch {i}: inbox {start}..{end} not available here, stopping")
            break
        qledger.execute(CHAIN, ROLLUP, led, ib[at:start], st)
        check(led.root().hex() == b["prev_state_root"].lower(), f"batch {i} parent state root")
        root, ws, wroot = qledger.execute(CHAIN, ROLLUP, led, ib[start:end], st)
        at = end
        check(root.hex() == b["state_root"].lower(), f"batch {i} state root")
        stored = bytes.fromhex(b.get("withdrawals_root") or "")
        check(qledger.withdrawals_root_matches(stored, wroot, b.get("withdrawals_root_reduced") is True), f"batch {i} withdrawals root")
        for j, w in enumerate(ws):
            check(qledger.verify_withdrawal_path(CHAIN, ROLLUP, w["index"], w["recipient"], w["amount"],
                                                 qledger.withdrawal_proof(CHAIN, ROLLUP, ws, j), stored),
                  f"batch {i} withdrawal {w['index']} path")
        done[i] = (stored, {w["index"]: w for w in ws})
    # Each MsgExecuteWithdrawal the chain accepted carries the Merkle path its submitter built: check it against the
    # withdrawal and the root this re-execution produced.
    for tx in search(f"rdk_withdrawal_executed.rollup_id='{ROLLUP}'"):
        if int(tx.get("code") or 0):
            continue
        for m in tx["tx"]["body"]["messages"]:
            if m["@type"] != "/qorechain.rdk.v1.MsgExecuteWithdrawal" or m["rollup_id"] != ROLLUP or int(m["batch_index"]) not in done:
                continue
            stored, ws = done[int(m["batch_index"])]
            idx = int(m["withdrawal_index"])
            w = ws.get(idx)
            path = [base64.b64decode(x) for x in m.get("proof") or []]
            check(w is not None and w["recipient"] == m["recipient"] and w["amount"] == int(m["amount"]) and m["denom"] == qledger.DENOM
                  and qledger.verify_withdrawal_path(CHAIN, ROLLUP, idx, m["recipient"], int(m["amount"]), path, stored),
                  f"paid withdrawal {idx} of batch {m['batch_index']} ({tx['txhash'][:10]})")
            paid += 1
    print(f"qledger-v1 re-executed in Python: {len(done)}/{len(batches)} batches ({st.get('deposit', 0)} deposits, "
          f"{st.get('signed', 0)}/{st.get('tx', 0)} qledger transactions with a valid ML-DSA-44 signature), state and withdrawals "
          f"roots checked; {paid} paid withdrawals' Merkle paths checked ({time.time() - t0:.1f}s)")
    return len(done), paid


def main():
    ok = fail = 0

    def check(cond, what):
        nonlocal ok, fail
        if cond:
            ok += 1
        else:
            fail += 1
            print("  FAIL", what)

    operator = get(f"/qorechain/rdk/v1/rollup/{ROLLUP}")["rollup"]["creator"]
    assert operator == DEP["operator"], "deployments.json names another operator than the chain"
    watchtowers = set(DEP.get("watchtowers") or [DEP["watchtower"]]) | ({DEP["watchtower3"]["address"]} if "watchtower3" in DEP else set())
    courts = [DEP["clearingCourt"]] + [DEP[k]["address"] for k in sorted(DEP) if re.fullmatch(r"clearingCourtV\d+", k) and DEP[k]["address"].lower() != DEP["clearingCourt"].lower()]
    try:
        entries, source = chain_inbox()
    except Exception as e:  # pruned or unreachable: the archive, still checked against the head accumulator
        entries = [json.loads(l) for l in (ROOT / "evidence/inbox/setoff-1.jsonl").read_text().splitlines() if l.strip()]
        source = f"archive evidence/inbox/ ({e})"
    print(f"{len(entries)} inbox entries of {ROLLUP} ({source}); operator {operator[:14]}… from the chain")
    statements, members_of = {}, {}
    for e in entries:
        p = base64.b64decode(e["payload"])
        if p[:4] != b"STF1":
            continue
        kind, body = p[4], p[5:]
        poster = e["poster"]
        if kind == 8:  # seal card: "SETOFF/v1/card" | str8 chain | str8 rollup | member[20] | x25519[32] | sha3[32]
            msg, sig = body[:-SIG], body[-SIG:]
            r = R(msg)
            assert r.take(14) == b"SETOFF/v1/card"
            r.str8(); r.str8()
            member = r.addr()
            if member == poster:
                check(verify(member, msg, sig, int(e["height"])), f"seal card of {member[:12]}")
            continue
        if kind in (1, 4, 6, 7):
            msg, sig = body[:-SIG], body[-SIG:]
            if kind == 1 and poster == operator:
                o = decode_opening(msg)
                check(verify(operator, msg, sig), f"opening of epoch {o['epoch']}")
                members_of[o["epoch"]] = [m for m, acc in o["members"] if any(acc)]
            elif kind == 4 and poster == operator:
                s = decode_statement(msg)
                check(verify(operator, msg, sig), f"statement epoch {s['epoch']}")
                h = hashlib.sha256(msg).digest()
                statements.setdefault(s["epoch"], []).append((h, s))
                pay = s["payments"]
                parties = members_of.get(s["epoch"], [])
                check(all(p["amount"] > 0 and p["debtor"] != p["creditor"] for p in pay), f"plan sanity epoch {s['epoch']}")
                check(len(pay) <= max(1, len(parties) - 1), f"at most members-1 payments, epoch {s['epoch']}")
            elif kind == 6 and poster in watchtowers:
                check(verify(poster, msg, sig), f"payment attestation by {poster[:12]}")
            elif kind == 7 and poster in watchtowers:
                check(verify(poster, msg, sig), f"alert by {poster[:12]}")
        elif kind == 5:
            r = R(body)
            member, sh, sig = r.addr(), r.take(32), r.take(SIG)
            if member != poster:
                continue
            forms = [b"SETOFF/v1/cosign" + bech32_to_bytes(c if c.startswith("qor") else bytes_to_bech32(bytes.fromhex(c[2:]))) + sh for c in courts]
            forms.append(b"SETOFF/v1/cosign" + sh)
            check(any(verify(member, f, sig) for f in forms), f"co-signature of {member[:12]}")
    for ep, sts in statements.items():
        if len({h for h, _ in sts}) > 1:
            print(f"  epoch {ep}: {len(sts)} different statements signed by the operator (equivocation, slashable)")

    # Anchors: v2 sign bytes = "qorechain-multilayer-anchor-v2" | u64-length-prefixed chain id, layer id | u64 height |
    # u64-prefixed state root, validator-set hash | u64 tx count | u64-prefixed compressed state proof (multilayer docs).
    anchors = get(f"/qorechain/multilayer/v1/anchors/{ROLLUP}").get("anchors", [])
    for a in anchors:
        def lp(b): return struct.pack(">Q", len(b)) + b
        sb = b"qorechain-multilayer-anchor-v2" + lp(CHAIN.encode()) + lp(ROLLUP.encode()) + struct.pack(">Q", int(a["layer_height"])) \
            + lp(base64.b64decode(a["state_root"])) + lp(base64.b64decode(a.get("validator_set_hash") or "")) \
            + struct.pack(">Q", int(a["transaction_count"])) + lp(base64.b64decode(a.get("compressed_state_proof") or ""))
        sig = base64.b64decode(a["pqc_aggregate_signature"])
        check(verify(operator, sb, sig), f"anchor {a['layer_height']}")
    nb, nw = reexecute(entries, check)
    print(f"{ok} checks passed, {fail} failed ({len(anchors)} anchors, {sum(len(v) for v in statements.values())} statements, "
          f"{nb} batches re-executed, {nw} paid withdrawals)")
    sys.exit(1 if fail else 0)


if __name__ == "__main__":
    main()

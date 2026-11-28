#!/usr/bin/env python3
"""Independent check of Setoff's signed messages, sharing no code with the TypeScript implementation.

Reads the public inbox archive (evidence/inbox/setoff-1.jsonl) and the registered ML-DSA-87 keys from the
qorechain-diana REST API, then re-verifies, with the pure-Python FIPS 204 implementation `dilithium-py`:
  - every epoch opening and statement signed by the operator,
  - every member co-signature (court-bound and legacy forms),
  - every watchtower payment attestation and alert,
  - the ML-DSA-87 anchor of every setoff-1 batch (v2 anchor sign bytes rebuilt from the documented layout).
It also decodes each statement and checks that its payment plan is a valid net settlement (no self-payment,
positive amounts, at most members - 1 payments) and flags two different statements for one epoch.

    python3 -m venv .venv && .venv/bin/pip install dilithium-py==1.5.1
    .venv/bin/python tools/independent_check.py
"""
import base64
import hashlib
import json
import struct
import sys
import time
import urllib.request
from pathlib import Path

from dilithium_py.ml_dsa import ML_DSA_87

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


def get(path):
    for attempt in range(5):
        try:
            req = urllib.request.Request(REST + path, headers={"User-Agent": "setoff-independent-check"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read())
        except Exception:
            time.sleep(1 + attempt)
    raise RuntimeError(f"GET {path} failed")


_keys = {}


def pqc_key(addr):
    if addr not in _keys:
        a = get(f"/qorechain/pqc/v1/account/{addr}").get("account") or {}
        ok = a.get("public_key") and str(a.get("algorithm_id")) == "1" and str(a.get("possession_proven")).lower() == "true"
        _keys[addr] = base64.b64decode(a["public_key"]) if ok else None
    return _keys[addr]


def verify(addr, msg, sig):
    pk = pqc_key(addr)
    return bool(pk) and len(sig) == SIG and ML_DSA_87.verify(pk, msg, sig)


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


def main():
    ok = fail = 0

    def check(cond, what):
        nonlocal ok, fail
        if cond:
            ok += 1
        else:
            fail += 1
            print("  FAIL", what)

    operator, watchtowers = DEP["operator"], set(DEP.get("watchtowers") or [DEP["watchtower"]])
    courts = [DEP["clearingCourt"]] + [DEP[k]["address"] for k in ("clearingCourtV3", "clearingCourtV2") if k in DEP]
    entries = [json.loads(l) for l in (ROOT / "evidence/inbox/setoff-1.jsonl").read_text().splitlines() if l.strip()]
    print(f"{len(entries)} archived inbox entries of {ROLLUP}; courts {', '.join(c[:10] + '…' for c in courts)}")
    statements, members_of = {}, {}
    for e in entries:
        p = base64.b64decode(e["payload"])
        if p[:4] != b"STF1":
            continue
        kind, body = p[4], p[5:]
        poster = e["poster"]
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
    print(f"{ok} checks passed, {fail} failed ({len(anchors)} anchors, {sum(len(v) for v in statements.values())} statements)")
    sys.exit(1 if fail else 0)


if __name__ == "__main__":
    main()

"""qledger-v1, the execution VM of setoff-1, written again in Python from its published behaviour.

Shares no code with the TypeScript RDK (@qorechain/rdk): the transaction codec, the ML-DSA-44 check (dilithium-py,
FIPS 204 with the context "qledger/v1"), the state machine, the 256-deep sparse Merkle state root and the withdrawals
tree are all rebuilt here. Python 3.9+.

Layout (all integers big-endian):
  tx        = 0x01 version | 0x01 scheme (ML-DSA-44) | public key[1312] | kind u8 | nonce u64 | body | amount u64 | sig[2420]
              body = to[32] (kind 1, transfer)  or  len u8 | recipient (kind 2, withdrawal, 1..90 bytes)
  signed    = sha256("qledger/v1/tx" | u32 len | chain id | u32 len | rollup id | tx without signature)
  deposit   = "QLDP" | account[32] | amount u64, posted by "deposit:<depositor>"
  account   = sha256("qledger/v1/account" | scheme u8 | public key)
  leaf      = sha256(0x00 | id[32] | balance u64 | nonce u64), or the empty leaf sha256(0x00 | "qledger/v1/empty") when 0/0
  node      = sha256(0x01 | left | right); the path of an id is its 256 bits, most significant first
  wleaf     = shake256/32(lp4 "qorechain-rdk-withdrawal/v2" | lp4 chain | lp4 rollup | index u64 | lp4 recipient | lp4 "uqor" | amount u64)
  wnode     = shake256/32(left | right); leaves at index mod n in a tree of n = next power of two, zero-filled
"""
import hashlib
import struct

from dilithium_py.ml_dsa import ML_DSA_44

SCHEME_MLDSA44 = 1
KIND_TRANSFER = 1
KIND_WITHDRAW = 2
TX_VERSION = 1
PK_SIZE = 1312
SIG_SIZE = 2420
MAX_RECIPIENT_LEN = 90
CONTEXT = b"qledger/v1"
DEPOSIT_MAGIC = b"QLDP"
DEPOSIT_PREFIX = "deposit:"
DENOM = "uqor"
DEPTH = 256
MAX_U64 = (1 << 64) - 1
MAX_I64 = (1 << 63) - 1
BLS12_381_R = 0x73EDA753299D7D483339D80809A1D80553BDA402FFFE5BFEFFFFFFFF00000001

WITHDRAWAL_COUNTER_ID = hashlib.sha256(b"qledger/v1/withdrawal-counter").digest()


def sha256(b):
    return hashlib.sha256(b).digest()


def qorehash(*parts):
    h = hashlib.shake_256()
    for p in parts:
        h.update(p)
    return h.digest(32)


def u64(v):
    return struct.pack(">Q", v)


def lp4(b):
    return struct.pack(">I", len(b)) + b


# ---- bech32 (BIP 173, not bech32m), as the chain checks a withdrawal recipient --------------------------------------

_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
_GEN = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)


def _polymod(values):
    chk = 1
    for v in values:
        top = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            if (top >> i) & 1:
                chk ^= _GEN[i]
    return chk


def _hrp_expand(hrp):
    return [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]


def bech32_decode(s, limit=1023):
    """(hrp, 5-bit words) or None."""
    if len(s) < 8 or len(s) > limit:
        return None
    if s.lower() != s and s.upper() != s:
        return None
    s = s.lower()
    sep = s.rfind("1")
    if sep < 1 or len(s) - sep - 1 < 6:
        return None
    hrp = s[:sep]
    if any(ord(c) < 33 or ord(c) > 126 for c in hrp):
        return None
    words = []
    for c in s[sep + 1:]:
        v = _CHARSET.find(c)
        if v < 0:
            return None
        words.append(v)
    if _polymod(_hrp_expand(hrp) + words) != 1:
        return None
    return hrp, words[:-6]


def bech32_encode(hrp, words):
    pm = _polymod(_hrp_expand(hrp) + list(words) + [0] * 6) ^ 1
    return hrp + "1" + "".join(_CHARSET[w] for w in list(words) + [(pm >> 5 * (5 - i)) & 31 for i in range(6)])


def _from_words(words):
    acc, bits, out = 0, 0, bytearray()
    for w in words:
        acc = (acc << 5) | w
        bits += 5
        while bits >= 8:
            bits -= 8
            out.append((acc >> bits) & 0xFF)
    if bits >= 5 or (acc << (8 - bits)) & 0xFF:
        return None  # excess or non-zero padding
    return bytes(out)


def is_canonical_qor_address(s):
    d = bech32_decode(s)
    if d is None or d[0] != "qor":
        return False
    data = _from_words(d[1])
    if data is None or not 0 < len(data) <= 255:
        return False
    return bech32_encode("qor", d[1]) == s


# ---- transactions -----------------------------------------------------------------------------------------------------

def account_id(public_key, scheme=SCHEME_MLDSA44):
    return sha256(b"qledger/v1/account" + bytes([scheme]) + public_key)


def tx_unsigned(tx):
    out = bytes([TX_VERSION, tx["scheme"]]) + tx["public_key"] + bytes([tx["kind"]]) + u64(tx["nonce"])
    if tx["kind"] == KIND_TRANSFER:
        out += tx["to"]
    else:
        out += bytes([len(tx["recipient_bytes"])]) + tx["recipient_bytes"]
    return out + u64(tx["amount"])


def signing_message(chain_id, rollup_id, unsigned):
    c, r = chain_id.encode(), rollup_id.encode()
    return sha256(b"qledger/v1/tx" + lp4(c) + lp4(r) + unsigned)


def decode_tx(b):
    """The transaction, or None when the payload is not a well-formed qledger-v1 transaction."""
    if len(b) < 2 or b[0] != TX_VERSION or b[1] != SCHEME_MLDSA44:
        return None
    p = 2
    if len(b) < p + PK_SIZE + 1 + 8:
        return None
    tx = {"scheme": SCHEME_MLDSA44, "public_key": bytes(b[p:p + PK_SIZE])}
    p += PK_SIZE
    tx["kind"] = b[p]
    p += 1
    tx["nonce"] = struct.unpack(">Q", b[p:p + 8])[0]
    p += 8
    if tx["kind"] == KIND_TRANSFER:
        if len(b) < p + 32:
            return None
        tx["to"] = bytes(b[p:p + 32])
        p += 32
    elif tx["kind"] == KIND_WITHDRAW:
        if len(b) < p + 1:
            return None
        n = b[p]
        p += 1
        if n == 0 or n > MAX_RECIPIENT_LEN or len(b) < p + n:
            return None
        tx["recipient_bytes"] = bytes(b[p:p + n])
        p += n
    else:
        return None
    if len(b) != p + 8 + SIG_SIZE:
        return None
    tx["amount"] = struct.unpack(">Q", b[p:p + 8])[0]
    tx["signature"] = bytes(b[p + 8:])
    return tx


def verify_tx(tx, chain_id, rollup_id):
    if tx["scheme"] != SCHEME_MLDSA44 or len(tx["public_key"]) != PK_SIZE or len(tx["signature"]) != SIG_SIZE:
        return False
    msg = signing_message(chain_id, rollup_id, tx_unsigned(tx))
    try:
        return bool(ML_DSA_44.verify(tx["public_key"], msg, tx["signature"], ctx=CONTEXT))
    except Exception:
        return False


def decode_deposit(b):
    if len(b) != 44 or b[:4] != DEPOSIT_MAGIC:
        return None
    return bytes(b[4:36]), struct.unpack(">Q", b[36:44])[0]


# ---- state: a 256-deep sparse Merkle tree over sha256 ----------------------------------------------------------------

def _node(left, right):
    return sha256(b"\x01" + left + right)


EMPTY = [sha256(b"\x00qledger/v1/empty")]
for _ in range(DEPTH):
    EMPTY.append(_node(EMPTY[-1], EMPTY[-1]))
EMPTY_ROOT = EMPTY[DEPTH]


def leaf_hash(id_, balance, nonce):
    if balance == 0 and nonce == 0:
        return EMPTY[0]
    return sha256(b"\x00" + id_ + u64(balance) + u64(nonce))


def _bit(id_, i):
    return (id_[i >> 3] >> (7 - (i & 7))) & 1


class Ledger:
    def __init__(self):
        self.accts = {}  # id -> (balance, nonce), only non-zero accounts

    def get(self, id_):
        return self.accts.get(id_, (0, 0))

    def set(self, id_, balance, nonce):
        if balance == 0 and nonce == 0:
            self.accts.pop(id_, None)
        else:
            self.accts[id_] = (balance, nonce)

    def _subtree(self, d, ids):
        if not ids:
            return EMPTY[DEPTH - d]
        if len(ids) == 1:
            id_ = ids[0]
            cur = leaf_hash(id_, *self.get(id_))
            for dd in range(DEPTH, d, -1):
                e = EMPTY[DEPTH - dd]
                cur = _node(cur, e) if _bit(id_, dd - 1) == 0 else _node(e, cur)
            return cur
        left = [i for i in ids if _bit(i, d) == 0]
        right = [i for i in ids if _bit(i, d) == 1]
        return _node(self._subtree(d + 1, left), self._subtree(d + 1, right))

    def root(self):
        return self._subtree(0, sorted(self.accts))


# ---- withdrawals tree -------------------------------------------------------------------------------------------------

def withdrawal_leaf(chain_id, rollup_id, index, recipient, amount):
    return qorehash(lp4(b"qorechain-rdk-withdrawal/v2"), lp4(chain_id.encode()), lp4(rollup_id.encode()), u64(index),
                    lp4(recipient.encode()), lp4(DENOM.encode()), u64(amount))


def _levels(chain_id, rollup_id, ws):
    n = 1
    while n < len(ws):
        n *= 2
    level = [bytes(32)] * n
    for w in ws:
        level[w["index"] % n] = withdrawal_leaf(chain_id, rollup_id, w["index"], w["recipient"], w["amount"])
    out = [level]
    while len(level) > 1:
        level = [qorehash(level[2 * i], level[2 * i + 1]) for i in range(len(level) // 2)]
        out.append(level)
    return out


def withdrawals_root(chain_id, rollup_id, ws):
    """The root over a batch's withdrawals; b"" when the batch has none."""
    return _levels(chain_id, rollup_id, ws)[-1][0] if ws else b""


def withdrawal_proof(chain_id, rollup_id, ws, i):
    lv = _levels(chain_id, rollup_id, ws)
    idx = ws[i]["index"] % len(lv[0])
    path = []
    for level in lv[:-1]:
        path.append(level[idx ^ 1])
        idx >>= 1
    return path


def verify_withdrawal_path(chain_id, rollup_id, index, recipient, amount, path, root):
    cur = withdrawal_leaf(chain_id, rollup_id, index, recipient, amount)
    idx = index % (1 << len(path))
    for sib in path:
        cur = qorehash(cur, sib) if idx & 1 == 0 else qorehash(sib, cur)
        idx >>= 1
    return cur == root


def withdrawals_root_matches(stored, tree, reduced=False):
    if reduced:
        return int.from_bytes(stored, "big") % BLS12_381_R == int.from_bytes(tree, "big") % BLS12_381_R
    return stored == tree


# ---- execution --------------------------------------------------------------------------------------------------------

def execute(chain_id, rollup_id, ledger, entries, stats=None):
    """Apply inbox entries [{"poster": str, "payload": bytes}] to `ledger` in place.

    Returns (state root, withdrawals, withdrawals root). Invalid entries are skipped, as on the chain. `stats`, when
    given, counts "deposit" entries, well-formed "tx" entries and the "signed" ones whose ML-DSA-44 signature holds."""
    withdrawals = []
    stats = {} if stats is None else stats
    for e in entries:
        payload = e["payload"]
        if e["poster"].startswith(DEPOSIT_PREFIX):
            dep = decode_deposit(payload)
            if dep is None or dep[0] == WITHDRAWAL_COUNTER_ID:
                continue
            bal, non = ledger.get(dep[0])
            if bal > MAX_U64 - dep[1]:
                continue
            ledger.set(dep[0], bal + dep[1], non)
            stats["deposit"] = stats.get("deposit", 0) + 1
            continue
        tx = decode_tx(payload)
        if tx is None:
            continue
        stats["tx"] = stats.get("tx", 0) + 1
        if not verify_tx(tx, chain_id, rollup_id):
            continue
        stats["signed"] = stats.get("signed", 0) + 1
        frm = account_id(tx["public_key"], tx["scheme"])
        balance, nonce = ledger.get(frm)
        amt = tx["amount"]
        if tx["nonce"] != nonce or amt == 0 or balance < amt or nonce == MAX_U64:
            continue
        if tx["kind"] == KIND_TRANSFER:
            to = tx["to"]
            if to == WITHDRAWAL_COUNTER_ID:
                continue
            if to == frm:
                ledger.set(frm, balance, nonce + 1)
                continue
            tb, tn = ledger.get(to)
            if tb > MAX_U64 - amt:
                continue
            ledger.set(frm, balance - amt, nonce + 1)
            ledger.set(to, tb + amt, tn)
        else:
            try:
                recipient = tx["recipient_bytes"].decode("utf-8")
            except UnicodeDecodeError:
                continue
            if amt > MAX_I64 or not is_canonical_qor_address(recipient):
                continue
            nxt = ledger.get(WITHDRAWAL_COUNTER_ID)[0]
            if nxt == MAX_U64:
                continue
            ledger.set(frm, balance - amt, nonce + 1)
            ledger.set(WITHDRAWAL_COUNTER_ID, nxt + 1, 0)
            withdrawals.append({"index": nxt, "recipient": recipient, "amount": amt})
    return ledger.root(), withdrawals, withdrawals_root(chain_id, rollup_id, withdrawals)

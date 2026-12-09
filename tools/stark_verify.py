#!/usr/bin/env python3
"""A second, separate implementation (Python, by the same team) of the verifier of Setoff's netting STARK (docs/PROTOCOL.md §3.13), sharing no code with the
TypeScript prover/verifier (core/src/stark/) or the Solidity one (contracts/src/NettingStark.sol).

It reads a proof exactly as NettingVerifier verified it on chain: the staged chunks are decoded from the calldata of
the `stage` transactions (their ProofStaged events must chain up from an empty slot to the full proof), the public
inputs and the operator's signature from the `proveStaged` (or ProofProbe `probe`) calldata. A committed vector
(contracts/test/vectors/*.json) can be checked offline instead. Then it re-runs everything:

  * the statement binding: scope, sha256(statement), count, members/nets sanity, and the deterministic plan (§3.3)
    recomputed from the nets and compared with the statement's payments;
  * the Fiat–Shamir transcript (Keccak-256, implemented here: hashlib's sha3_256 is not Keccak);
  * the AIR's transition and boundary constraints at the out-of-domain point z (v1/v2: 4 member and 16 obligation
    slots, 78 + 13 constraints; v3/v4: 8 and 64 slots, 114 + 23, with the two-length commitment; v5 and v6 below), Poseidon/Hades round
    constants recomputed from SHA-256("Hades" ‖ i), periodic columns by Lagrange on ⟨ω_128⟩, against H(z);
  * the DEEP composition at every query, every Merkle path, every FRI fold, the remainder and the proof of work;
  * for every on-chain proof (dilithium-py required; without it the run fails unless --no-signatures), the ML-DSA-87 signatures under the keys whose keccak256 the
    verifier pinned: v1 the operator's over "SETOFF/v1/netproof" | H(statement) | C | imageId; v2 / v3 the operator's
    over the statement and every listed member's cosign2 / cosign3 over (court, H(statement), C, members, imageId);
    v5 (NettingVerifierV5, court v10) the same under the keys MemberKeys assigns for the epoch (keyHashFor), plus every
    obligation slot's debtor signature over "SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch u64 | L, read
    from the attestLeaves transactions its DebtorSignatures contract recorded (LeafAttested events); v6
    (NettingVerifierV6, court v11) the operator's over the statement and every listed member's cosign6 over
    "SETOFF/v6/cosign" | court | H(statement) | C0 | C1 | members[8] | roots[16] | imageId (836 bytes), under the keys
    MemberKeys assigns (keyHashFor), and nothing per obligation (no attestLeaves, no LeafAttested).
  * v5's AIR adds a leaf permutation per obligation slot (78 columns, 142 + 27 constraints) and 4 leaf constraints on
    the rows b·128 + 91, against the Lagrange interpolants of the public leaves and debtors.
  * v6's AIR hides the debtors: one obligation slot per 128-row block (2^14 trace with the random rows, LDE 2^18, 10 FRI
    layers, 72 columns, 108 + 49 constraints), rate-1 capacity-2 Poseidon sponges, so C = (C0, C1) is two elements, and
    a selected-member permutation that absorbs each slot into its debtor's debt-set state; the public inputs are H, C0,
    C1, count, nets, members and the 16 root elements R_m = (acc_m1, acc_m2), with no per-slot input (who owes in
    which slot is not on chain). Its NettingProven event also carries C1, its proveStaged takes uint256[2] C and
    uint256[16] roots; it is read once deployments/qorechain-diana.json has `nettingVerifierV6`.
  * NettingVerifierV7 (court v12) checks V6's proof (same AIR, transcript and parameters; the seed binds V7's address)
    over several transactions under the chain's 16,777,216-gas cap: the public inputs and signatures are in its
    `begin` (or `beginFrom`) calldata, V6's proveStaged arguments; the `queries` transactions that follow carry only
    (id, from, to), and the last one emits NettingProven. A V7 epoch is rebuilt from its stage and begin transactions,
    and its verdict read from the NettingProven transaction (found from the begin by the session's VerificationBegun).

The proof-system parameters (blowup, FRI layers, queries, grinding) are those of the verifier contract the proof was
sent to (PARAMS below), never the ones a proof file claims; a file with no verifier is matched by its length.

    python3 tools/stark_verify.py 19                 # epoch 19, rebuilt from the chain's calldata
    python3 tools/stark_verify.py --all              # every NettingProven event of every verifier in the deployments
                                                     # file, read from the chain at run time (an epoch with no evidence
                                                     # record, such as 47, is found by its event), plus the tampered
                                                     # copies of evidence/stark/onchain-epoch-*.json, the malicious
                                                     # proofs and the committed vectors; it ends with the epochs covered
    python3 tools/stark_verify.py contracts/test/vectors/stark.json   # offline
    … --no-signatures (skip the ML-DSA-87 check, said so in the output)  --params=blowup=8,friLayers=7,queries=36,grindingBits=22
Exit status 0 iff every honest proof is accepted and every tampered/malicious one is rejected.
"""
import base64
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EVM_RPC = "https://evm-testnet.qore.host"
REST = "https://api-testnet.qore.host"

# ===================================================================================================== Keccak-256

_M64 = (1 << 64) - 1


def _keccak_tables():
    rc, r = [], 1
    for _ in range(24):
        c = 0
        for j in range(7):
            if r & 1:
                c |= 1 << ((1 << j) - 1)
            r = ((r << 1) ^ 0x71) & 0xFF if r & 0x80 else r << 1
        rc.append(c)
    rot = [0] * 25
    x, y = 1, 0
    for t in range(24):
        rot[x + 5 * y] = ((t + 1) * (t + 2) // 2) % 64
        x, y = y, (2 * x + 3 * y) % 5
    # rho + pi: lane (x, y) moves to (y, 2x + 3y)
    pi = [(x + 5 * y, y + 5 * ((2 * x + 3 * y) % 5), rot[x + 5 * y]) for y in range(5) for x in range(5)]
    return rc, pi


_RC, _PI = _keccak_tables()


def _keccak_f(a):
    b = [0] * 25
    for rc in _RC:
        c = [a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20] for x in range(5)]
        d = [c[(x - 1) % 5] ^ (((c[(x + 1) % 5] << 1) | (c[(x + 1) % 5] >> 63)) & _M64) for x in range(5)]
        for src, dst, r in _PI:
            v = a[src] ^ d[src % 5]
            b[dst] = ((v << r) | (v >> (64 - r))) & _M64 if r else v
        for y in (0, 5, 10, 15, 20):
            b0, b1, b2, b3, b4 = b[y], b[y + 1], b[y + 2], b[y + 3], b[y + 4]
            a[y] = b0 ^ (~b1 & b2)
            a[y + 1] = b1 ^ (~b2 & b3)
            a[y + 2] = b2 ^ (~b3 & b4)
            a[y + 3] = b3 ^ (~b4 & b0)
            a[y + 4] = b4 ^ (~b0 & b1)
        a[0] ^= rc


def keccak256(data: bytes) -> bytes:
    """Keccak-256 as the EVM computes it (original Keccak padding 0x01 … 0x80, rate 136 bytes)."""
    rate = 136
    msg = bytearray(data)
    msg.append(0x01)
    msg.extend(b"\x00" * ((-len(msg)) % rate))
    msg[-1] |= 0x80
    a = [0] * 25
    for off in range(0, len(msg), rate):
        for i in range(rate // 8):
            a[i] ^= int.from_bytes(msg[off + 8 * i:off + 8 * i + 8], "little")
        _keccak_f(a)
    return b"".join(a[i].to_bytes(8, "little") for i in range(4))


def selector(sig: str) -> bytes:
    return keccak256(sig.encode())[:4]


# ===================================================================================================== the field

P = 2**251 + 17 * 2**192 + 1  # Stark252
GEN = 3
MASK_251 = (1 << 251) - 1


def inv(a):
    a %= P
    if a == 0:
        raise Reject("inverse of zero")
    return pow(a, P - 2, P)


def root_of_unity(log_n):
    return pow(GEN, (P - 1) >> log_n, P)


def be32(v: int) -> bytes:
    return v.to_bytes(32, "big")


# ===================================================================================================== parameters


class Reject(Exception):
    """The proof (or its statement binding) is not valid; the message says where it failed."""


class Shape:
    """The AIR's shape (§3.13): M member slots and S obligation slots. Per obligation slot x: amount, M debtor flags, M
    creditor flags, two bits and two accumulators; then M balances, the count, the Poseidon state and its powers. v1/v2:
    M = 4, S = 16 (2048 × 40 trace); v3: M = 8, S = 64 (8192 × 60), with the two-length commitment (C after 16 slots
    when count ≤ 16, after all S slots otherwise)."""

    v6 = False

    def __init__(self, members, slots, leaves=False):
        self.members, self.slots, self.leaves = members, slots, leaves
        self.blocks = slots // 2
        self.rows = BLOCK * self.blocks
        self.log_rows = self.rows.bit_length() - 1
        self.log_trace = self.log_rows + 1
        self.sw = 1 + 2 * members + 4
        self.bal = 2 * self.sw
        self.cnt = self.bal + members
        self.s = self.cnt + 1
        self.q = self.s + 3
        self.w = self.s + 6
        self.width = self.s + 9 + (18 if leaves else 0)
        self.ls0 = self.s + 9  # v5: slot x's leaf lanes at ls0 + 9x, squares at + 3, cubes at + 6
        self.commit_row = (self.blocks - 1) * BLOCK + ROUNDS
        self.two_length = slots > SMALL_SLOTS
        self.small_commit_row = (SMALL_SLOTS // 2 - 1) * BLOCK + ROUNDS
        self.small_end_row = (SMALL_SLOTS // 2) * BLOCK - 1
        self.n_transition = 2 * (2 * members + 4 + 8 + 2 * members + 1) + 15 + members + 1 + (28 if leaves else 0)
        self.n_boundary = 3 + members + 1 + (2 if self.two_length else 0) + members + 1 + (4 if leaves else 0)
        k = -(-members // 4)
        top = 1 << 54
        self.d_coef = [4 * (m % 4) + top * k * (m // 4) for m in range(members)]
        self.c_coef = [(m % 4) + top * (m // 4) for m in range(members)]

    def amount(self, x): return self.sw * x
    def debtor(self, x, m): return self.sw * x + 1 + m
    def creditor(self, x, m): return self.sw * x + 1 + self.members + m
    def bit(self, x, j): return self.sw * x + 1 + 2 * self.members + j  # j = 0: amount − 1, j = 1: 10^15 − amount
    def acc(self, x, j): return self.sw * x + 3 + 2 * self.members + j
    def ls(self, x, j): return self.ls0 + 9 * x + j
    def lq(self, x, j): return self.ls0 + 9 * x + 3 + j
    def lw(self, x, j): return self.ls0 + 9 * x + 6 + j


class ShapeV6:
    """v6's AIR (NettingVerifierV6): one obligation slot per 128-row block (S blocks, ROWS = 128·S). Columns: the slot
    (amount, M debtor and M creditor flags, two bits, two accumulators), M balances, the count, the commitment sponge
    (s, its squares q, its cubes w; rate 1, capacity 2, C = (s0, s1)), the selected-member permutation (ms, mq, mw) and
    M debt-set states acc[m][0..2] (rate 1, capacity 2, root R_m = (acc_m1, acc_m2)). 8 / 64: 8192 × 72, 108 + 49."""
    v6 = True
    leaves = False
    two_length = False

    def __init__(self, members, slots):
        self.members, self.slots = members, slots
        self.blocks = slots
        self.rows = BLOCK * slots
        self.log_rows = self.rows.bit_length() - 1
        self.log_trace = self.log_rows + 1
        self.sw = 1 + 2 * members + 4
        self.bal = self.sw
        self.cnt = self.bal + members
        self.s = self.cnt + 1
        self.q = self.s + 3
        self.w = self.s + 6
        self.ms = self.s + 9
        self.mq = self.s + 12
        self.mw = self.s + 15
        self.acc0 = self.s + 18
        self.width = self.acc0 + 3 * members
        self.n_transition = 8 * members + 44
        self.n_boundary = 5 * members + 9
        k = -(-members // 4)
        top = 1 << 54
        self.d_coef = [4 * (m % 4) + top * k * (m // 4) for m in range(members)]
        self.c_coef = [(m % 4) + top * (m // 4) for m in range(members)]

    def debtor(self, m): return 1 + m
    def creditor(self, m): return 1 + self.members + m
    def acc(self, m, j): return self.acc0 + 3 * m + j


class Params:
    """A STARK parameter set: the AIR's shape (Shape) and the proof system around it."""

    def __init__(self, name, log_trace, log_blowup, fri_layers, queries, grinding_bits, seed_tag, shift=3, param_digest=False, version=1,
                 shape=None):
        self.shape = shape or SHAPE_V2
        if log_trace != self.shape.log_trace:
            raise ValueError(f"log_trace {log_trace} does not fit the AIR ({self.shape.log_trace})")
        self.name, self.log_trace, self.log_blowup = name, log_trace, log_blowup
        self.fri_layers, self.queries, self.grinding_bits = fri_layers, queries, grinding_bits
        self.seed_tag, self.shift = seed_tag, shift
        # v2: the seed carries keccak256 of the fixed parameters after the tag (core paramDigest, NettingStarkV2)
        self.param_digest, self.version = param_digest, version
        # v4: salted trace and (H, R) leaves, distinct query positions, the verifier's chain id and address in the seed
        self.hardened = version >= 4
        self.log_fri = log_trace + 1  # the DEEP polynomial f has degree < 2 · trace length
        self.log_lde = self.log_fri + log_blowup
        self.log_rem = self.log_fri - fri_layers
        if self.log_rem < 0:
            raise ValueError("more FRI layers than the degree allows")
        # word layout
        self.n_roots = 2 + fri_layers
        self.ood = self.n_roots
        width = self.shape.width
        self.rem = self.ood + 2 * width + 1
        self.nonce = self.rem + (1 << self.log_rem)
        self.q0 = self.nonce + 1
        self.q_stride = width + self.log_lde + 2 + self.log_lde + sum(2 + self.log_lde - 1 - l for l in range(fri_layers))
        if self.hardened:
            self.q_stride += 2  # the two leaf salts
        self.words = self.q0 + queries * self.q_stride

    @property
    def conjectured_bits(self):
        return self.queries * self.log_blowup + self.grinding_bits

    def __repr__(self):
        return (f"{self.name}: {self.shape.members} members, {self.shape.slots} obligations, blowup {1 << self.log_blowup}, LDE {1 << self.log_lde}, {self.fri_layers} FRI layers, "
                f"remainder < {1 << self.log_rem}, {self.queries} queries, {self.grinding_bits}-bit grinding "
                f"({self.conjectured_bits} bits conjectured), {self.words} words")


# The AIR (§3.13): what every shape shares.
BLOCK = 128
ROUNDS_FULL, ROUNDS_PARTIAL = 8, 83
ROUNDS = ROUNDS_FULL + ROUNDS_PARTIAL
AMOUNT_BITS = 50
MAX_AMOUNT = 10**15
SMALL_SLOTS = 16
SHAPE_V2 = Shape(4, 16)  # v1 and v2
SHAPE_V3 = Shape(8, 64)  # v3 (NettingVerifierV3, court v8)
SHAPE_V5 = Shape(8, 64, leaves=True)  # v5 (NettingVerifierV5, court v10): a leaf permutation per obligation slot
SHAPE_V6 = ShapeV6(8, 64)  # v6 (NettingVerifierV6, court v11): one slot per block, debtors hidden, debt-set roots
assert (SHAPE_V2.width, SHAPE_V2.n_transition, SHAPE_V2.n_boundary) == (40, 78, 13)
assert (SHAPE_V3.width, SHAPE_V3.n_transition, SHAPE_V3.n_boundary) == (60, 114, 23)
assert (SHAPE_V5.width, SHAPE_V5.n_transition, SHAPE_V5.n_boundary) == (78, 142, 27)
assert (SHAPE_V6.width, SHAPE_V6.n_transition, SHAPE_V6.n_boundary, SHAPE_V6.log_trace) == (72, 108, 49, 14)

V1 = Params("v1", log_trace=11, log_blowup=3, fri_layers=7, queries=36, grinding_bits=22, seed_tag=b"SETOFF/v1/stark-netting")
# NettingVerifierV2 (court v7): 80 queries, 26 bits, its own seed tag and the parameter digest; the operator signs the
# statement and every listed member signs cosign2 (checked by check_signatures).
V2 = Params("v2", log_trace=11, log_blowup=3, fri_layers=7, queries=80, grinding_bits=26, seed_tag=b"SETOFF/v2/stark-netting",
            param_digest=True, version=2)
# NettingVerifierV3 (court v8): v2's knobs on the 8-member, 64-obligation AIR (LDE 2^17, 9 FRI layers); the members sign
# cosign3 (eight slots).
V3 = Params("v3", log_trace=13, log_blowup=3, fri_layers=9, queries=80, grinding_bits=26, seed_tag=b"SETOFF/v3/stark-netting",
            param_digest=True, version=3, shape=SHAPE_V3)
# Parameter sets by the verifier contract that checks them (lower-case address). New verifiers are added here or as a
# `starkParams` entry of deployments/qorechain-diana.json.
VERIFIER_PARAMS = {"0x49e3f5bddb228d510a94b7311426dc5302b9d4b1": V1}
# NettingVerifierV4 (court v9): v3's AIR and knobs, salted leaves, distinct queries, the deployment in the seed.
V4 = Params("v4", log_trace=13, log_blowup=3, fri_layers=9, queries=120, grinding_bits=26, seed_tag=b"SETOFF/v4/stark-netting",
            param_digest=True, version=4, shape=SHAPE_V3)
# NettingVerifierV5 (court v10): v4's transcript on the leaf AIR; every slot's leaf and debtor are public inputs.
V5 = Params("v5", log_trace=13, log_blowup=3, fri_layers=9, queries=120, grinding_bits=26, seed_tag=b"SETOFF/v5/stark-netting",
            param_digest=True, version=5, shape=SHAPE_V5)
# NettingVerifierV6 (court v11): v5's knobs on the v6 AIR (2^14 trace, LDE 2^18, 10 FRI layers); no per-slot input,
# C = (C0, C1) and the 16 root elements public; the members sign cosign6.
V6 = Params("v6", log_trace=14, log_blowup=3, fri_layers=10, queries=120, grinding_bits=26, seed_tag=b"SETOFF/v6/stark-netting",
            param_digest=True, version=6, shape=SHAPE_V6)
assert V6.words == 31030
KNOWN_PARAMS = [V1, V2, V3, V4, V5, V6]
# The tests' verifier for the v4 vectors (core/scripts/stark-vectors.ts VECTOR_VERIFIER) on Foundry's chain 31337.
VECTOR_DOMAIN = (31337, bytes.fromhex("7e57000000000000000000000000000000000004"))
VECTOR_DOMAIN_V5 = (31337, bytes.fromhex("7e57000000000000000000000000000000000005"))
VECTOR_DOMAIN_V6 = (31337, bytes.fromhex("7e57000000000000000000000000000000000006"))
EVM_CHAIN_ID = 9800


def params_from(d, name):
    """A parameter set from a dict: blowup (or logBlowup), friLayers, queries, grindingBits, optional seedTag,
    paramDigest (true: the v2/v3 seed) and version (2: statement + member cosign2; 3: the v3 AIR and cosign3; 5: the
    leaf AIR; 6: the v6 AIR, 2^14 trace)."""
    log_blowup = d["logBlowup"] if "logBlowup" in d else int(d["blowup"]).bit_length() - 1
    flag = d.get("paramDigest", False)
    version = int(d.get("version", 1))
    shape = SHAPE_V6 if version == 6 else SHAPE_V5 if version == 5 else SHAPE_V3 if version >= 3 else SHAPE_V2
    return Params(name, int(d.get("logTrace", shape.log_trace)), int(log_blowup), int(d["friLayers"]), int(d["queries"]),
                  int(d["grindingBits"]), d.get("seedTag", "SETOFF/v1/stark-netting").encode(),
                  param_digest=flag is True or str(flag).lower() == "true", version=version, shape=shape)


def _deployed_params(verifier):
    """`starkParams` of the deployments entry whose address is `verifier` (pinned in the repository, like PARAMS)."""
    try:
        dep = json.loads((ROOT / "deployments/qorechain-diana.json").read_text())
    except (OSError, ValueError):
        return None
    for k, v in dep.items():
        if isinstance(v, dict) and str(v.get("address", "")).lower() == verifier and isinstance(v.get("starkParams"), dict):
            return params_from(v["starkParams"], k)
    return None


OVERRIDE = []  # --params blowup=8,friLayers=7,queries=36,grindingBits=22 (for a verifier not registered yet)


def params_for(verifier=None, words=None):
    if OVERRIDE:
        return OVERRIDE[0]
    if verifier:
        p = VERIFIER_PARAMS.get(verifier.lower()) or _deployed_params(verifier.lower())
        if p is None:
            raise Reject(f"no parameter set registered for verifier {verifier} (add it to VERIFIER_PARAMS or use --params)")
        return p
    matches = [p for p in KNOWN_PARAMS if p.words == words]
    if len(matches) != 1:
        raise Reject(f"no single known parameter set has {words} proof words")
    return matches[0]


# ===================================================================================================== transcript


class Transcript:
    """s = keccak(seed); absorb x: s = keccak(s ‖ x); draw: s = keccak(s)."""

    def __init__(self, seed: bytes):
        self.s = keccak256(seed)

    def absorb(self, b: bytes):
        self.s = keccak256(self.s + b)

    def absorb_words(self, ws):
        self.absorb(b"".join(be32(w) for w in ws))

    def draw(self) -> int:
        self.s = keccak256(self.s)
        return int.from_bytes(self.s, "big")

    def challenge(self) -> int:
        return self.draw() & MASK_251

    def proof_of_work(self, nonce: int, bits: int) -> bool:
        h = keccak256(self.s + nonce.to_bytes(8, "big"))
        if int.from_bytes(h, "big") >> (256 - bits):
            return False
        self.s = h
        return True


def param_digest(params):
    """keccak256 of 13 uint256 words: WIDTH, LOG_TRACE, LOG_BLOWUP, LOG_LDE, FRI_LAYERS, remainder size, queries,
    grinding bits, Poseidon rounds, AMOUNT_BITS, MAX_AMOUNT, SLOTS, MEMBERS (core paramDigest, NettingStarkV2/V3)."""
    sh = params.shape
    ws = [sh.width, params.log_trace, params.log_blowup, params.log_lde, params.fri_layers, 1 << params.log_rem,
          params.queries, params.grinding_bits, ROUNDS, AMOUNT_BITS, MAX_AMOUNT, sh.slots, sh.members]
    return keccak256(b"".join(be32(w) for w in ws))


def seed_bytes(params, pub):
    """tag [‖ paramDigest] [‖ chain id ‖ verifier] ‖ H(statement) ‖ C [‖ C1] ‖ count ‖ int256 nets[M] ‖ uint256(address)
    members[M] [‖ v5 leaves, debtors | v6 roots], 32-byte words."""
    out = params.seed_tag + (param_digest(params) if params.param_digest else b"")
    if params.hardened:
        if not pub.get("domain"):
            raise Reject("a v4 proof is bound to a verifier: its chain id and address are needed")
        chain, verifier = pub["domain"]
        out += be32(chain) + bytes(12) + verifier
    out += pub["statementHash"] + be32(pub["commitment"])
    if params.shape.v6:
        out += be32(pub.get("commitment1") or 0)
    out += be32(pub["count"])
    out += b"".join(be32(n % (1 << 256)) for n in pub["nets"])
    out += b"".join(bytes(12) + m for m in pub["members"])
    if params.shape.leaves:  # v5: the 64 leaves, then the 64 debtor values, as uint256 words
        if len(pub.get("leaves") or []) != params.shape.slots or len(pub.get("debtors") or []) != params.shape.slots:
            raise Reject("a v5 proof has a leaf and a debtor per obligation slot")
        out += b"".join(be32(v) for v in pub["leaves"]) + b"".join(be32(v) for v in pub["debtors"])
    if params.shape.v6:  # v6: the 2M root elements R_0,1, R_0,2, R_1,1, …
        if len(pub.get("roots") or []) != 2 * params.shape.members:
            raise Reject("a v6 proof has two root elements per member slot")
        out += b"".join(be32(v) for v in pub["roots"])
    return out


# ===================================================================================================== AIR at z

_HADES = None


def hades_constants():
    """Round constant i of Starknet's Poseidon: SHA-256("Hades" ‖ decimal i) mod p; three per round."""
    global _HADES
    if _HADES is None:
        flat = [int.from_bytes(hashlib.sha256(b"Hades" + str(i).encode()).digest(), "big") % P for i in range(3 * ROUNDS)]
        _HADES = [flat[3 * r:3 * r + 3] for r in range(ROUNDS)]
    return _HADES


def full_round(r):
    return r < ROUNDS_FULL // 2 or r >= ROUNDS_FULL // 2 + ROUNDS_PARTIAL


def periodic_values(r):
    """(k0, k1, k2, full, partial, idle, last, start, acc, chk) at row r of a 128-row block."""
    k = hades_constants()[r] if r < ROUNDS else [0, 0, 0]
    return [k[0], k[1], k[2], int(r < ROUNDS and full_round(r)), int(r < ROUNDS and not full_round(r)),
            int(ROUNDS <= r < BLOCK - 1), int(r == BLOCK - 1), int(r == 0), int(r < AMOUNT_BITS - 1),
            int(r == AMOUNT_BITS - 1)]


def periodic_at(x, sh):
    """The periodic columns at x: each is q(x^(ROWS/BLOCK)), q interpolating its 128 values on ⟨ω_128⟩."""
    y = pow(x, sh.rows // BLOCK, P)
    w = root_of_unity(7)
    scale = (pow(y, BLOCK, P) - 1) * inv(BLOCK) % P
    out = [0] * 10
    wr = 1
    for r in range(BLOCK):
        lag = scale * wr % P * inv(y - wr) % P  # L_r(y) = (y^128 − 1)/128 · ω^r/(y − ω^r)
        for k, v in enumerate(periodic_values(r)):
            if v:
                out[k] = (out[k] + v * lag) % P
        wr = wr * w % P
    return out


def mds(a, b, c):
    return (3 * a + b + c) % P, (a - b + c) % P, (a + b - 2 * c) % P


def _packed(sh, row, x):
    v = 16 * row[sh.amount(x)]
    for m in range(sh.members):
        v += sh.d_coef[m] * row[sh.debtor(x, m)] + sh.c_coef[m] * row[sh.creditor(x, m)]
    return v % P


def _active(sh, row, x):
    return sum(row[sh.debtor(x, m)] for m in range(sh.members)) % P


def _balance_step(sh, row, m):
    inv128 = inv(BLOCK)
    s = sum(row[sh.amount(x)] * (row[sh.creditor(x, m)] - row[sh.debtor(x, m)]) for x in (0, 1))
    return s * inv128 % P


def _count_step(sh, row):
    return (_active(sh, row, 0) + _active(sh, row, 1)) * inv(BLOCK) % P


def transition_values(sh, cur, nxt, per, valid):
    """The transition constraints, in the protocol's order (this order fixes the α powers)."""
    k0, k1, k2, rf, rp, idle, last, start, acc, chk = per
    out = []
    boolean = lambda v: v * (v - 1) % P  # noqa: E731
    inner = (1 - last) % P
    for x in (0, 1):
        sd = sc = dc = bad = 0
        for m in range(sh.members):
            d, c = cur[sh.debtor(x, m)], cur[sh.creditor(x, m)]
            out += [boolean(d), boolean(c)]
            sd, sc, dc = sd + d, sc + c, dc + d * c
            bad += (1 - valid[m]) * (d + c)
        out += [boolean(sd % P), (sc - sd) % P, dc % P, bad % P]
        amt = cur[sh.amount(x)]
        bx, by, ax, ay = sh.bit(x, 0), sh.bit(x, 1), sh.acc(x, 0), sh.acc(x, 1)
        out += [boolean(cur[bx]), boolean(cur[by])]
        out += [start * (cur[ax] - cur[bx]) % P, start * (cur[ay] - cur[by]) % P]
        out += [acc * (nxt[ax] - 2 * cur[ax] - nxt[bx]) % P, acc * (nxt[ay] - 2 * cur[ay] - nxt[by]) % P]
        out += [chk * (cur[ax] - (amt - sd)) % P, chk * (cur[ay] - (sd * MAX_AMOUNT - amt)) % P]
        for k in range(1 + 2 * sh.members):  # amount, debtor flags, creditor flags stay constant inside a block
            out.append(inner * (nxt[sh.sw * x + k] - cur[sh.sw * x + k]) % P)
    S, Q, W = sh.s, sh.q, sh.w
    y = [(cur[S + j] + kj) % P for j, kj in enumerate((k0, k1, k2))]
    out += [(cur[Q + j] - y[j] * y[j]) % P for j in range(3)]
    out += [(cur[W + j] - cur[Q + j] * y[j]) % P for j in range(3)]
    sel = (rf + rp) % P
    u = ((rf * cur[W] + rp * y[0]) % P, (rf * cur[W + 1] + rp * y[1]) % P, sel * cur[W + 2] % P)
    mixed = mds(*u)
    out += [(sel * nxt[S + j] - mixed[j]) % P for j in range(3)]
    out += [idle * (nxt[S + j] - cur[S + j]) % P for j in range(3)]
    out.append(last * (nxt[S] - cur[S] - _packed(sh, nxt, 0)) % P)
    out.append(last * (nxt[S + 1] - cur[S + 1] - _packed(sh, nxt, 1)) % P)
    out.append(last * (nxt[S + 2] - cur[S + 2]) % P)
    out += [(nxt[sh.bal + m] - cur[sh.bal + m] - _balance_step(sh, cur, m)) % P for m in range(sh.members)]
    out.append((nxt[sh.cnt] - cur[sh.cnt] - _count_step(sh, cur)) % P)
    if sh.leaves:  # v5: per slot, the leaf permutation hades(v, x, 0), held on idle rows, restarted per block
        for x in (0, 1):
            ly = [(cur[sh.ls(x, j)] + kj) % P for j, kj in enumerate((k0, k1, k2))]
            out += [(cur[sh.lq(x, j)] - ly[j] * ly[j]) % P for j in range(3)]
            out += [(cur[sh.lw(x, j)] - cur[sh.lq(x, j)] * ly[j]) % P for j in range(3)]
            lu = ((rf * cur[sh.lw(x, 0)] + rp * ly[0]) % P, (rf * cur[sh.lw(x, 1)] + rp * ly[1]) % P, sel * cur[sh.lw(x, 2)] % P)
            lm = mds(*lu)
            out += [(sel * nxt[sh.ls(x, j)] - lm[j]) % P for j in range(3)]
            out += [idle * (nxt[sh.ls(x, j)] - cur[sh.ls(x, j)]) % P for j in range(3)]
            out.append(last * (nxt[sh.ls(x, 0)] - _packed(sh, nxt, x)) % P)
            out.append(last * nxt[sh.ls(x, 2)] % P)
    assert len(out) == sh.n_transition
    return out


def _debtor_value(sh, row, x):
    return sum((m + 1) * row[sh.debtor(x, m)] for m in range(sh.members)) % P


def leaf_group_at(sh, z, cur, leaves, debtors):
    """v5: (constraints, 1 / Z_leaf(z)) of the leaf group: on the rows b·128 + 91 = LEAF_SHIFT·LEAF_GEN^b, for slot
    parity x the interpolants IL_x, ID_x of the public leaves / debtors of slots 2b + x; active·(ls0 − IL) and
    debtor − ID, divided by Z(z) = (z / LEAF_SHIFT)^blocks − 1."""
    w_rows = root_of_unity(sh.log_rows)
    shift, gen, n = pow(w_rows, ROUNDS, P), pow(w_rows, BLOCK, P), sh.blocks
    u = z * inv(shift) % P
    zl = (pow(u, n, P) - 1) % P
    scale = zl * inv(n) % P
    ip = [0, 0, 0, 0]
    wb = 1
    for b in range(n):
        lag = scale * wb % P * inv(u - wb) % P
        vals = (leaves[2 * b], debtors[2 * b], leaves[2 * b + 1], debtors[2 * b + 1])
        for c in range(4):
            ip[c] = (ip[c] + vals[c] * lag) % P
        wb = wb * gen % P
    out = []
    for x in (0, 1):
        out.append(_active(sh, cur, x) * (cur[sh.ls(x, 0)] - ip[2 * x]) % P)
        out.append((_debtor_value(sh, cur, x) - ip[2 * x + 1]) % P)
    return out, inv(zl)


def boundary_groups(sh, cur, commitment, nets_fe, count):
    """(row, constraints) — first row: sponge input and zero sums; commit row: s0 = C; last row: the public sums. v3
    (two-length): s0 = C at the last block's commit row only when count > 16, at block 7's when count ≤ 16, where also
    the count is already complete at the end of block 7 (the slots after the 16th are empty)."""
    S = sh.s
    first = [(cur[S] - _packed(sh, cur, 0)) % P, (cur[S + 1] - _packed(sh, cur, 1)) % P]
    first += [cur[sh.bal + m] for m in range(sh.members)] + [cur[sh.cnt]]
    if sh.leaves:
        for x in (0, 1):
            first += [(cur[sh.ls(x, 0)] - _packed(sh, cur, x)) % P, cur[sh.ls(x, 2)]]
    lastrow = [(cur[sh.bal + m] + _balance_step(sh, cur, m) - nets_fe[m]) % P for m in range(sh.members)]
    count_end = (cur[sh.cnt] + _count_step(sh, cur) - count) % P
    lastrow.append(count_end)
    dc = (cur[S] - commitment) % P
    if not sh.two_length:
        return [(0, first), (sh.commit_row, [dc]), (sh.rows - 1, lastrow)]
    small = 1 if count <= SMALL_SLOTS else 0
    return [(0, first), (sh.commit_row, [(1 - small) * dc % P]), (sh.small_commit_row, [small * dc % P]),
            (sh.small_end_row, [small * count_end % P]), (sh.rows - 1, lastrow)]


def _v6_packed(sh, row):
    v = 16 * row[0]
    for m in range(sh.members):
        v += sh.d_coef[m] * row[sh.debtor(m)] + sh.c_coef[m] * row[sh.creditor(m)]
    return v % P


def _v6_selected(sh, row, j):
    """Σ_m d_m·acc_m,j, plus the slot value in lane 0: what the selected-member permutation starts a block from."""
    v = _v6_packed(sh, row) if j == 0 else 0
    for m in range(sh.members):
        v += row[sh.debtor(m)] * row[sh.acc(m, j)]
    return v % P


def _v6_acc_after(sh, row, m, j):
    """acc_m,j after a block's last row: acc + d_m·(ms_j − acc)."""
    return (row[sh.acc(m, j)] + row[sh.debtor(m)] * (row[sh.ms + j] - row[sh.acc(m, j)])) % P


def _hades_rows(out, cur, nxt, per, S, Q, W):
    """One Hades instance on lanes (S, Q, W): squares, cubes, the round on round rows, held on idle rows."""
    k0, k1, k2, rf, rp, idle = per[:6]
    y = [(cur[S + j] + kj) % P for j, kj in enumerate((k0, k1, k2))]
    out += [(cur[Q + j] - y[j] * y[j]) % P for j in range(3)]
    out += [(cur[W + j] - cur[Q + j] * y[j]) % P for j in range(3)]
    sel = (rf + rp) % P
    u = ((rf * cur[W] + rp * y[0]) % P, (rf * cur[W + 1] + rp * y[1]) % P, sel * cur[W + 2] % P)
    mixed = mds(*u)
    out += [(sel * nxt[S + j] - mixed[j]) % P for j in range(3)]
    out += [idle * (nxt[S + j] - cur[S + j]) % P for j in range(3)]


def transition_values_v6(sh, cur, nxt, per, valid):
    """v6's transition constraints, in the protocol's order: the slot (one per block), the commitment sponge and its
    rate-1 absorption on the block's last row, balances and count, the selected-member permutation and its restart from
    the next block's debtor's state, then every debt-set state (held, or updated by its debtor's block)."""
    _, _, _, _, _, _, last, start, acc, chk = per
    out = []
    boolean = lambda v: v * (v - 1) % P  # noqa: E731
    inner = (1 - last) % P
    M = sh.members
    sd = sc = dc = bad = 0
    for m in range(M):
        d, c = cur[sh.debtor(m)], cur[sh.creditor(m)]
        out += [boolean(d), boolean(c)]
        sd, sc, dc = sd + d, sc + c, dc + d * c
        bad += (1 - valid[m]) * (d + c)
    out += [boolean(sd % P), (sc - sd) % P, dc % P, bad % P]
    amt = cur[0]
    bx, by, ax, ay = 1 + 2 * M, 2 + 2 * M, 3 + 2 * M, 4 + 2 * M
    out += [boolean(cur[bx]), boolean(cur[by])]
    out += [start * (cur[ax] - cur[bx]) % P, start * (cur[ay] - cur[by]) % P]
    out += [acc * (nxt[ax] - 2 * cur[ax] - nxt[bx]) % P, acc * (nxt[ay] - 2 * cur[ay] - nxt[by]) % P]
    out += [chk * (cur[ax] - (amt - sd)) % P, chk * (cur[ay] - (sd * MAX_AMOUNT - amt)) % P]
    for k in range(1 + 2 * M):  # amount, debtor flags, creditor flags stay constant inside a block
        out.append(inner * (nxt[k] - cur[k]) % P)
    S = sh.s
    _hades_rows(out, cur, nxt, per, S, sh.q, sh.w)
    out.append(last * (nxt[S] - cur[S] - _v6_packed(sh, nxt)) % P)
    out.append(last * (nxt[S + 1] - cur[S + 1]) % P)
    out.append(last * (nxt[S + 2] - cur[S + 2]) % P)
    inv128 = inv(BLOCK)
    for m in range(M):
        step = amt * (cur[sh.creditor(m)] - cur[sh.debtor(m)]) * inv128
        out.append((nxt[sh.bal + m] - cur[sh.bal + m] - step) % P)
    out.append((nxt[sh.cnt] - cur[sh.cnt] - sd * inv128) % P)
    _hades_rows(out, cur, nxt, per, sh.ms, sh.mq, sh.mw)
    out += [last * (nxt[sh.ms + j] - _v6_selected(sh, nxt, j)) % P for j in range(3)]
    for m in range(M):
        for j in range(3):
            a = sh.acc(m, j)
            out.append((nxt[a] - cur[a] - last * cur[sh.debtor(m)] % P * (cur[sh.ms + j] - cur[a])) % P)
    assert len(out) == sh.n_transition
    return out


def boundary_groups_v6(sh, cur, pub, nets_fe, count):
    """v6: row 0 — s = (v_0, 0, ·), ms = the selected state + v_0, acc_m0 = 0, zero sums; last row — the nets, the count,
    C0, C1 and the 2M root elements (each after the last block's update)."""
    M = sh.members
    S = sh.s
    first = [(cur[S] - _v6_packed(sh, cur)) % P, cur[S + 1]]
    first += [(cur[sh.ms + j] - _v6_selected(sh, cur, j)) % P for j in range(3)]
    first += [cur[sh.acc(m, 0)] for m in range(M)]
    first += [cur[sh.bal + m] for m in range(M)] + [cur[sh.cnt]]
    inv128 = inv(BLOCK)
    lastrow = [(cur[sh.bal + m] + cur[0] * (cur[sh.creditor(m)] - cur[sh.debtor(m)]) * inv128 - nets_fe[m]) % P for m in range(M)]
    sd = sum(cur[sh.debtor(m)] for m in range(M))
    lastrow.append((cur[sh.cnt] + sd * inv128 - count) % P)
    lastrow += [(cur[S] - pub["commitment"]) % P, (cur[S + 1] - pub["commitment1"]) % P]
    roots = pub["roots"]
    for m in range(M):
        for j in (1, 2):
            lastrow.append((_v6_acc_after(sh, cur, m, j) - roots[2 * m + j - 1]) % P)
    return [(0, first), (sh.rows - 1, lastrow)]


def composition_at_z(sh, z, ood_z, ood_zw, alpha, pub):
    """Σ α^k C_k(z) / Z_k(z) over the transition constraints (vanishing on rows 0..ROWS−2) and the boundary groups."""
    w_rows = root_of_unity(sh.log_rows)
    valid = [0 if m == bytes(20) else 1 for m in pub["members"]]
    nets_fe = [n % P for n in pub["nets"]]
    terms = (transition_values_v6 if sh.v6 else transition_values)(sh, ood_z, ood_zw, periodic_at(z, sh), valid)
    a_pow, acc = 1, 0
    for t in terms:
        acc = (acc + a_pow * t) % P
        a_pow = a_pow * alpha % P
    last_point = pow(w_rows, sh.rows - 1, P)
    h = acc * (z - last_point) % P * inv(pow(z, sh.rows, P) - 1) % P
    n_bd = 0
    groups = (boundary_groups_v6(sh, ood_z, pub, nets_fe, pub["count"] % P) if sh.v6
              else boundary_groups(sh, ood_z, pub["commitment"], nets_fe, pub["count"] % P))
    for row, group in groups:
        s = 0
        for v in group:
            s = (s + a_pow * v) % P
            a_pow = a_pow * alpha % P
            n_bd += 1
        h = (h + s * inv(z - pow(w_rows, row, P))) % P
    assert n_bd == sh.n_boundary
    if sh.leaves:
        group, inv_z = leaf_group_at(sh, z, ood_z, pub["leaves"], pub["debtors"])
        s = 0
        for v in group:
            s = (s + a_pow * v) % P
            a_pow = a_pow * alpha % P
        h = (h + s * inv_z) % P
    return h


# ===================================================================================================== the STARK


def merkle_root(leaf: bytes, index: int, path):
    h = leaf
    for sib in path:
        h = keccak256(be32(sib) + h) if index & 1 else keccak256(h + be32(sib))
        index >>= 1
    return h


def leaf_of(values):
    return keccak256(b"".join(be32(v) for v in values))


def verify_stark(pub, words, params):
    """Raises Reject unless `words` is a valid proof for `pub` under `params`. Returns the query positions."""
    pr = params
    sh = pr.shape
    WIDTH = sh.width
    if len(pub["members"]) != sh.members or len(pub["nets"]) != sh.members:
        raise Reject(f"{pr.name} takes {sh.members} member slots")
    if not 0 <= pub["count"] <= sh.slots:
        raise Reject(f"count {pub['count']} is outside 0..{sh.slots}")
    if any(not -(1 << 128) < n < 1 << 128 for n in pub["nets"]):
        raise Reject("a net is outside ±2^128")
    if len(words) != pr.words:
        raise Reject(f"proof has {len(words)} words, {pr.name} expects {pr.words}")
    if any(not 0 <= w < 1 << 256 for w in words):
        raise Reject("a word is not a uint256")
    if pub["commitment"] >= P:
        raise Reject("commitment is not a field element")
    if sh.leaves:  # v5's public inputs: field-element leaves, debtor values 0..M, an inactive slot has leaf 0
        lv, db = pub.get("leaves") or [], pub.get("debtors") or []
        if len(lv) != sh.slots or len(db) != sh.slots:
            raise Reject(f"{pr.name} takes a leaf and a debtor per obligation slot ({sh.slots})")
        if any(not 0 <= v < P for v in lv) or any(not 0 <= d <= sh.members for d in db):
            raise Reject("a leaf or debtor value is out of range")
        if any(d == 0 and v != 0 for v, d in zip(lv, db)):
            raise Reject("an inactive slot (debtor 0) has a non-zero leaf")
    if sh.v6:  # v6's public inputs: C1 and the 2M root elements, field elements
        roots = pub.get("roots") or []
        if pub.get("commitment1") is None or len(roots) != 2 * sh.members:
            raise Reject(f"{pr.name} takes C1 and two root elements per member slot ({2 * sh.members})")
        if not 0 <= pub["commitment1"] < P or any(not 0 <= r < P for r in roots):
            raise Reject("C1 or a root element is not a field element")

    def fe(i):
        if words[i] >= P:
            raise Reject(f"word {i} is not a canonical field element")
        return words[i]

    lde, log_lde = 1 << pr.log_lde, pr.log_lde
    tx = Transcript(seed_bytes(pr, pub))
    trace_root, hr_root = be32(words[0]), be32(words[1])
    fri_roots = [be32(words[2 + l]) for l in range(pr.fri_layers)]
    tx.absorb(trace_root)
    alpha = tx.challenge()
    tx.absorb(hr_root)
    z = tx.challenge()
    if pow(z, sh.rows, P) == 1:
        raise Reject("z lies in the trace domain")
    zw = z * root_of_unity(sh.log_rows) % P
    ood_z = [fe(pr.ood + k) for k in range(WIDTH)]
    ood_zw = [fe(pr.ood + WIDTH + k) for k in range(WIDTH)]
    ood_h = fe(pr.ood + 2 * WIDTH)
    tx.absorb_words(ood_z + ood_zw + [ood_h])
    gamma = tx.challenge()
    if composition_at_z(sh, z, ood_z, ood_zw, alpha, pub) != ood_h:
        raise Reject("out-of-domain: H(z) differs from the AIR's composition at z")
    betas = []
    for r in fri_roots:
        tx.absorb(r)
        betas.append(tx.challenge())
    remainder = [fe(pr.rem + i) for i in range(1 << pr.log_rem)]
    tx.absorb_words(remainder)
    nonce = words[pr.nonce]
    if nonce >= 1 << 64:
        raise Reject("nonce wider than 64 bits")
    if not tx.proof_of_work(nonce, pr.grinding_bits):
        raise Reject(f"proof of work: fewer than {pr.grinding_bits} leading zero bits")

    g = [1]
    for _ in range(2 * WIDTH):
        g.append(g[-1] * gamma % P)
    cz = sum(g[2 * k] * ood_z[k] for k in range(WIDTH)) % P
    czw = sum(g[2 * k + 1] * ood_zw[k] for k in range(WIDTH)) % P
    w_lde = root_of_unity(log_lde)
    positions = []
    for q in range(pr.queries):
        idx = tx.draw() & (lde - 1)
        while pr.hardened and idx in positions:  # v4: distinct positions, a repeat is redrawn
            idx = tx.draw() & (lde - 1)
        positions.append(idx)
        o = pr.q0 + q * pr.q_stride
        salt = []
        if pr.hardened:  # v4: leaf = keccak256(salt ‖ values), the salt the word before them
            salt, o = [words[o]], o + 1
        trace = [fe(o + k) for k in range(WIDTH)]
        o += WIDTH
        if merkle_root(leaf_of(salt + trace), idx, words[o:o + log_lde]) != trace_root:
            raise Reject(f"query {q}: trace Merkle path")
        o += log_lde
        if pr.hardened:
            salt, o = [words[o]], o + 1
        hx, rx = fe(o), fe(o + 1)
        o += 2
        if merkle_root(leaf_of(salt + [hx, rx]), idx, words[o:o + log_lde]) != hr_root:
            raise Reject(f"query {q}: (H, R) Merkle path")
        o += log_lde
        x = pr.shift * pow(w_lde, idx, P) % P
        left = (sum(g[2 * k] * trace[k] for k in range(WIDTH)) - cz + g[2 * WIDTH] * (hx - ood_h)) % P
        right = (sum(g[2 * k + 1] * trace[k] for k in range(WIDTH)) - czw) % P
        f = (left * inv(x - z) + right * inv(x - zw) + rx) % P  # DEEP value, masked by R
        n_log, shift, i = log_lde, pr.shift, idx
        for l in range(pr.fri_layers):
            half = 1 << (n_log - 1)
            leaf = i % half
            lo, hi = fe(o), fe(o + 1)
            o += 2
            if merkle_root(leaf_of([lo, hi]), leaf, words[o:o + n_log - 1]) != fri_roots[l]:
                raise Reject(f"query {q}: FRI layer {l} Merkle path")
            o += n_log - 1
            if (hi if i >= half else lo) != f:
                raise Reject(f"query {q}: FRI layer {l} value differs from the previous fold")
            xl = shift * pow(root_of_unity(n_log), leaf, P) % P
            # g(x²) = (f(x) + f(−x))/2 + β (f(x) − f(−x))/(2x)
            f = (lo + hi + betas[l] * (lo - hi) % P * inv(xl)) * inv(2) % P
            i, n_log, shift = leaf, n_log - 1, shift * shift % P
        xr = shift * pow(root_of_unity(n_log), i, P) % P
        v = 0
        for c in reversed(remainder):
            v = (v * xr + c) % P
        if v != f:
            raise Reject(f"query {q}: remainder polynomial differs from the last fold")
        assert o == pr.q0 + (q + 1) * pr.q_stride
    return positions


# ===================================================================================================== statement binding


def parse_statement(b: bytes):
    """"SETOFF/v1/stmt" | str8 chainId | str8 rollupId | epoch u64 | settleBy u64 | obligationsHash | count u32 |
    u8 n | n × (debtor 20 | creditor 20 | amount u64), with no trailing byte."""
    o = 0

    def take(n):
        nonlocal o
        if o + n > len(b):
            raise Reject("statement: short")
        o += n
        return b[o - n:o]
    if take(14) != b"SETOFF/v1/stmt":
        raise Reject("statement: prefix")
    st = {"chainId": take(take(1)[0]).decode(), "rollupId": take(take(1)[0]).decode()}
    st["epoch"] = int.from_bytes(take(8), "big")
    st["settleBy"] = int.from_bytes(take(8), "big")
    st["obligationsHash"] = take(32)
    st["count"] = int.from_bytes(take(4), "big")
    n = take(1)[0]
    st["payments"] = [(take(20), take(20), int.from_bytes(take(8), "big")) for _ in range(n)]
    if o != len(b):
        raise Reject("statement: trailing bytes")
    return st


def plan_of(members, nets):
    """§3.3: debtors and creditors by address ascending; pay min(debt, credit) from the first debtor still owing to the
    first creditor still owed."""
    debt = sorted((m, -n) for m, n in zip(members, nets) if n < 0)
    cred = sorted((m, n) for m, n in zip(members, nets) if n > 0)
    debt, cred = [list(x) for x in debt], [list(x) for x in cred]
    out, i, j = [], 0, 0
    while i < len(debt) and j < len(cred):
        amt = min(debt[i][1], cred[j][1])
        out.append((debt[i][0], cred[j][0], amt))
        debt[i][1] -= amt
        cred[j][1] -= amt
        i += debt[i][1] == 0
        j += cred[j][1] == 0
    return out


def check_binding(statement: bytes, pub, scope):
    st = parse_statement(statement)
    if (st["chainId"], st["rollupId"]) != scope:
        raise Reject(f"statement scope {st['chainId']}/{st['rollupId']} is not {scope[0]}/{scope[1]}")
    if hashlib.sha256(statement).digest() != pub["statementHash"]:
        raise Reject("statementHash is not sha256(statement)")
    if pub["count"] != st["count"]:
        raise Reject("the proof's count is not the statement's")
    u64 = (1 << 64) - 1
    seen = set()
    for m, n in zip(pub["members"], pub["nets"]):
        if abs(n) > u64:
            raise Reject("a net does not fit u64")
        if m == bytes(20):
            if n:
                raise Reject("an unused member slot has a non-zero net")
            continue
        if m in seen:
            raise Reject("a member is listed twice")
        seen.add(m)
    if plan_of(pub["members"], pub["nets"]) != st["payments"]:
        raise Reject("the statement's payments are not the deterministic plan of the proven nets")
    return st


def netproof_message(statement_hash, commitment, image_id):
    return b"SETOFF/v1/netproof" + statement_hash + be32(commitment) + image_id


# ===================================================================================================== chain access

_last_request = [0.0]


def _throttled(fn, what):
    """At most 2 requests a second, with back-off on 429 and transient errors."""
    for attempt in range(7):
        wait = _last_request[0] + 0.5 - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        _last_request[0] = time.monotonic()
        try:
            return fn()
        except urllib.error.HTTPError as e:
            time.sleep((5 if e.code == 429 else 1) * (attempt + 1))
        except (urllib.error.URLError, TimeoutError, ConnectionError, json.JSONDecodeError):
            time.sleep(1 + attempt)
    raise RuntimeError(f"{what} failed after retries")


def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()

    def go():
        req = urllib.request.Request(EVM_RPC, data=body, headers={"content-type": "application/json", "User-Agent": "setoff-stark-verify"})
        with urllib.request.urlopen(req, timeout=60) as r:
            out = json.loads(r.read())
        if "error" in out:
            raise RuntimeError(f"{method}: {out['error']}")
        return out["result"]
    return _throttled(go, method)


def rest(path):
    def go():
        req = urllib.request.Request(REST + path, headers={"User-Agent": "setoff-stark-verify"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    return _throttled(go, path)


def hexb(s: str) -> bytes:
    return bytes.fromhex(s[2:] if s.startswith("0x") else s)


def _word(data, i):
    return int.from_bytes(data[32 * i:32 * i + 32], "big")


def _dyn_bytes(args, offset):
    n = int.from_bytes(args[offset:offset + 32], "big")
    return args[offset + 32:offset + 32 + n]


SEL_STAGE = selector("stage(bytes32,uint256[])")
PROVE_SIG = "(bytes,address[4],int256[4],uint256,bytes,bytes32)"
PROVE_SIG_V2 = "(bytes,address[4],int256[4],uint256,bytes,bytes[4],bytes32)"  # + every member's cosign2
SEL_PROVE_STAGED = selector("proveStaged" + PROVE_SIG)
SEL_PROBE = selector("probe" + PROVE_SIG)
SEL_PROVE_STAGED_V2 = selector("proveStaged" + PROVE_SIG_V2)
SEL_PROBE_V2 = selector("probe" + PROVE_SIG_V2)
PROVE_SIG_V3 = "(bytes,address[8],int256[8],uint256,bytes,bytes[8],bytes32)"  # eight slots, every member's cosign3
SEL_PROVE_STAGED_V3 = selector("proveStaged" + PROVE_SIG_V3)
SEL_PROBE_V3 = selector("probe" + PROVE_SIG_V3)
SLOTS_T = "(uint256[64],uint256[64])"
PROVE_SIG_V5 = "(bytes,address[8],int256[8],uint256,bytes,bytes[8]," + SLOTS_T + ",bytes32)"  # + every slot's leaf and debtor
SEL_PROVE_STAGED_V5 = selector("proveStaged" + PROVE_SIG_V5)
SEL_PROVE_STAGED_FROM_V5 = selector("proveStagedFrom(address," + PROVE_SIG_V5[1:])
PROVE_SIG_V6 = "(bytes,address[8],int256[8],uint256[2],bytes,bytes[8],uint256[16],bytes32)"  # C0, C1; the 16 root elements
SEL_PROVE_STAGED_V6 = selector("proveStaged" + PROVE_SIG_V6)
SEL_PROVE_STAGED_FROM_V6 = selector("proveStagedFrom(address," + PROVE_SIG_V6[1:])
# NettingVerifierV7: V6's arguments in begin / beginFrom, then queries(id, from, to) / queriesFrom(uploader, id, from, to)
SEL_BEGIN_V7 = selector("begin" + PROVE_SIG_V6)
SEL_BEGIN_FROM_V7 = selector("beginFrom(address," + PROVE_SIG_V6[1:])
SEL_QUERIES_V7 = selector("queries(bytes32,uint256,uint256)")
SEL_QUERIES_FROM_V7 = selector("queriesFrom(address,bytes32,uint256,uint256)")
TOPIC_BEGUN = keccak256(b"VerificationBegun(bytes32,address,bytes32,address)")
SEL_REVERT_PROBE = selector("probe(address,bytes,uint256)")
SEL_ATTEST = selector("attestLeaves(uint64,address[],uint256[],bytes[])")
TOPIC_LEAF_ATTESTED = keccak256(b"LeafAttested(uint64,address,uint256,bytes32)")
TOPIC_CALL_REFUSED = keccak256(b"CallRefused(address,bytes4,bytes4,bytes,uint256)")
TOPIC_STAGED = keccak256(b"ProofStaged(address,bytes32,uint256)")
TOPIC_PROVEN = keccak256(b"NettingProven(bytes32,uint64,uint256,uint32,address)")
TOPIC_PROVEN_V6 = keccak256(b"NettingProven(bytes32,uint64,uint256,uint256,uint32,address)")  # + C1
TOPIC_REFUSED = keccak256(b"ProveRefused(bytes32,bytes4,bytes)")
TOPIC_REFUSED_V2 = keccak256(b"ProveRefused(bytes32,bytes4,bytes,uint256)")
SEL_INVALID_PROOF = selector("InvalidProof()")


def _decode_revert_probe(inp: bytes):
    """RevertProbe.probe(target, data, minGas) around a V5 / V6 proveStaged or proveStagedFrom."""
    a = inp[4:]
    target, inner = a[12:32], _dyn_bytes(a, _word(a, 1))
    if inner[:4] == SEL_REVERT_PROBE:
        raise Reject("a probe inside a probe")
    out = decode_prove(inner)
    out["via"], out["target"] = "revertProbe", target
    return out


def _decode_prove_v6(inp: bytes):
    """NettingVerifierV6.proveStaged / proveStagedFrom: (statement, members[8], nets[8], C[2], opSig, memberSigs[8],
    roots[16], id); head words 0 statement, 1-8 members, 9-16 nets, 17-18 C, 19 opSig, 20 memberSigs, 21-36 roots, 37 id."""
    sel, a = inp[:4], inp[4:]
    uploader, via, k = None, "proveStaged", 0
    if sel in (SEL_PROVE_STAGED_FROM_V6, SEL_BEGIN_FROM_V7):
        # the uploader is head word 0; the dynamic offsets stay relative to the start of the arguments
        uploader, via, k = a[12:32], "proveStagedFrom" if sel == SEL_PROVE_STAGED_FROM_V6 else "beginFrom", 1
    elif sel == SEL_BEGIN_V7:
        via = "begin"  # NettingVerifierV7: V6's arguments, the queries follow in other transactions
    elif sel != SEL_PROVE_STAGED_V6:
        raise Reject(f"unknown prove selector 0x{sel.hex()}")
    w = lambda i: _word(a, k + i)  # noqa: E731
    members = [a[32 * (k + i) + 12:32 * (k + i) + 32] for i in range(1, 9)]
    nets = [w(i) - (1 << 256) if w(i) >> 255 else w(i) for i in range(9, 17)]
    base = w(20)
    return {"via": via, "uploader": uploader, "statement": _dyn_bytes(a, w(0)), "members": members, "nets": nets,
            "commitment": w(17), "commitment1": w(18), "signature": _dyn_bytes(a, w(19)),
            "memberSigs": [_dyn_bytes(a, base + _word(a[base:], i)) for i in range(8)],
            "roots": [w(21 + i) for i in range(16)], "id": a[32 * (k + 37):32 * (k + 38)], "version": 6}


def _decode_prove_v5(inp: bytes):
    """NettingVerifierV5.proveStaged / proveStagedFrom."""
    sel, a = inp[:4], inp[4:]
    args = a  # dynamic offsets are relative to the start of the arguments (the uploader word included)
    via = "proveStaged"
    uploader = None
    if sel == SEL_PROVE_STAGED_FROM_V5:
        uploader, a, via = a[12:32], a[32:], "proveStagedFrom"
    elif sel != SEL_PROVE_STAGED_V5:
        raise Reject(f"unknown prove selector 0x{sel.hex()}")
    members = [a[32 * i + 12:32 * i + 32] for i in range(1, 9)]
    nets = [_word(a, i) - (1 << 256) if _word(a, i) >> 255 else _word(a, i) for i in range(9, 17)]
    base = _word(a, 19)
    return {"via": via, "uploader": uploader, "statement": _dyn_bytes(args, _word(a, 0)), "members": members, "nets": nets,
            "commitment": _word(a, 17), "signature": _dyn_bytes(args, _word(a, 18)),
            "memberSigs": [_dyn_bytes(args, base + _word(args[base:], i)) for i in range(8)],
            "leaves": [_word(a, 20 + i) for i in range(64)], "debtors": [_word(a, 84 + i) for i in range(64)],
            "id": a[32 * 148:32 * 149], "version": 5}


def decode_prove(inp: bytes):
    sel, a = inp[:4], inp[4:]
    if sel == SEL_REVERT_PROBE:
        return _decode_revert_probe(inp)
    if sel in (SEL_PROVE_STAGED_V6, SEL_PROVE_STAGED_FROM_V6, SEL_BEGIN_V7, SEL_BEGIN_FROM_V7):
        return _decode_prove_v6(inp)
    if sel in (SEL_PROVE_STAGED_V5, SEL_PROVE_STAGED_FROM_V5):
        return _decode_prove_v5(inp)
    if sel not in (SEL_PROVE_STAGED, SEL_PROBE, SEL_PROVE_STAGED_V2, SEL_PROBE_V2, SEL_PROVE_STAGED_V3, SEL_PROBE_V3):
        raise Reject(f"unknown prove selector 0x{sel.hex()}")
    version = 3 if sel in (SEL_PROVE_STAGED_V3, SEL_PROBE_V3) else 2 if sel in (SEL_PROVE_STAGED_V2, SEL_PROBE_V2) else 1
    m = 8 if version == 3 else 4
    members = [a[32 * i + 12:32 * i + 32] for i in range(1, 1 + m)]
    nets = [_word(a, i) - (1 << 256) if _word(a, i) >> 255 else _word(a, i) for i in range(1 + m, 1 + 2 * m)]
    c = 1 + 2 * m  # word of the commitment
    out = {"via": "probe" if sel in (SEL_PROBE, SEL_PROBE_V2, SEL_PROBE_V3) else "proveStaged", "statement": _dyn_bytes(a, _word(a, 0)),
           "members": members, "nets": nets, "commitment": _word(a, c), "signature": _dyn_bytes(a, _word(a, c + 1)),
           "version": version}
    if version >= 2:
        base = _word(a, c + 2)  # bytes[m]: m offsets relative to `base`, then the bytes
        out["memberSigs"] = [_dyn_bytes(a, base + _word(a[base:], i)) for i in range(m)]
        out["id"] = a[32 * (c + 3):32 * (c + 4)]
    else:
        out["id"] = a[32 * (c + 2):32 * (c + 3)]
    return out


def eth_call(to, sig, ret="bytes32"):
    data = rpc("eth_call", [{"to": to, "data": "0x" + selector(sig).hex()}, "latest"])
    b = hexb(data)
    if ret == "string":
        return _dyn_bytes(b, _word(b, 0)).decode()
    if ret == "address":
        return b[12:32]
    return b[:32]


def proof_from_chain(stage_txs, prove_tx):
    """Rebuilds the proof exactly as the verifier read it from storage, from the transactions' calldata and events."""
    ptx = rpc("eth_getTransactionByHash", [prove_tx])
    prc = rpc("eth_getTransactionReceipt", [prove_tx])
    call = decode_prove(hexb(ptx["input"]))
    sender = hexb(ptx["from"])
    stage_to = hexb(ptx["to"])
    if call["via"] == "probe":
        probe = hexb(ptx["to"])
        verifier = None
        uploader, key = probe, keccak256(bytes(12) + sender + call["id"])  # ProofProbe.stagingKey
    elif call["via"] in ("proveStagedFrom", "beginFrom", "revertProbe"):  # v5 to v7: the proof `uploader` staged, read by anyone
        verifier = "0x" + call["target"].hex() if call["via"] == "revertProbe" else ptx["to"].lower()
        uploader = call["uploader"] or (hexb(ptx["to"]) if call["via"] == "revertProbe" else sender)
        key, sender, stage_to = call["id"], uploader, hexb(verifier)
    else:
        verifier = ptx["to"].lower()
        uploader, key = sender, call["id"]
    words, length = [], 0
    for h in stage_txs:
        tx = rpc("eth_getTransactionByHash", [h])
        rc = rpc("eth_getTransactionReceipt", [h])
        if int(rc["status"], 16) != 1:
            raise Reject(f"stage {h} reverted")
        if hexb(tx["from"]) != sender or hexb(tx["to"]) != stage_to:
            raise Reject(f"stage {h} was not sent by the prover's sender to the same contract")
        inp = hexb(tx["input"])
        if inp[:4] != SEL_STAGE or inp[4:36] != call["id"]:
            raise Reject(f"stage {h}: not stage(id, …) for this proof")
        a = inp[4:]
        n = _word(a, _word(a, 1) // 32)
        chunk = [_word(a, _word(a, 1) // 32 + 1 + i) for i in range(n)]
        logs = [lg for lg in rc["logs"] if lg["topics"][0] == "0x" + TOPIC_STAGED.hex()]
        if len(logs) != 1:
            raise Reject(f"stage {h}: expected one ProofStaged event")
        lg = logs[0]
        if verifier is None:
            verifier = lg["address"].lower()
        if lg["address"].lower() != verifier or hexb(lg["topics"][1])[12:] != uploader or hexb(lg["topics"][2]) != key:
            raise Reject(f"stage {h}: staged under another (uploader, id) than the prove call reads")
        length += n
        if int(lg["data"], 16) != length:
            raise Reject(f"stage {h}: staged length {int(lg['data'], 16)}, expected {length} (chunks missing or extra)")
        if (int(rc["blockNumber"], 16), int(rc["transactionIndex"], 16)) >= (int(prc["blockNumber"], 16), int(prc["transactionIndex"], 16)):
            raise Reject(f"stage {h} comes after the prove transaction")
        words += chunk
    verdict = "reverted"
    if int(prc["status"], 16) == 1:
        verdict = "success"
        for lg in prc["logs"]:
            if lg["topics"][0] in ("0x" + TOPIC_PROVEN.hex(), "0x" + TOPIC_PROVEN_V6.hex()) and lg["address"].lower() == verifier:
                verdict = "NettingProven"
            if lg["topics"][0] in ("0x" + TOPIC_REFUSED.hex(), "0x" + TOPIC_REFUSED_V2.hex()):
                verdict = "ProveRefused(" + ("InvalidProof" if hexb(lg["topics"][2])[:4] == SEL_INVALID_PROOF else lg["topics"][2][:10]) + ")"
            if lg["topics"][0] == "0x" + TOPIC_CALL_REFUSED.hex():  # RevertProbe: topics[3] = the revert reason
                verdict = "CallRefused(" + ("InvalidProof" if hexb(lg["topics"][3])[:4] == SEL_INVALID_PROOF else lg["topics"][3][:10]) + ")"
    return call, words, verifier, verdict, int(prc["blockNumber"], 16)


_bech = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def bech32(hrp, data: bytes):
    acc, bits, five = 0, 0, []
    for b in data:
        acc, bits = (acc << 8) | b, bits + 8
        while bits >= 5:
            bits -= 5
            five.append((acc >> bits) & 31)
    if bits:
        five.append((acc << (5 - bits)) & 31)

    def polymod(vs):
        gen, chk = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3], 1
        for v in vs:
            top = chk >> 25
            chk = (chk & 0x1FFFFFF) << 5 ^ v
            for i in range(5):
                chk ^= gen[i] if (top >> i) & 1 else 0
        return chk
    exp = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    pm = polymod(exp + five + [0] * 6) ^ 1
    return hrp + "1" + "".join(_bech[v] for v in five + [(pm >> 5 * (5 - i)) & 31 for i in range(6)])


def eth_call_args(to, sig, args: bytes):
    return hexb(rpc("eth_call", [{"to": to, "data": "0x" + (selector(sig) + args).hex()}, "latest"]))


def _registered_key(addr20):
    acct = rest(f"/qorechain/pqc/v1/account/{bech32('qor', addr20)}").get("account") or {}
    return base64.b64decode(acct.get("public_key") or "")


def cosign2_message(court, statement_hash, commitment, members, image_id):
    """cosign2 (four slots, court v7) or, with eight member slots, cosign3 (court v8)."""
    tag = b"SETOFF/v1/cosign3" if len(members) == 8 else b"SETOFF/v1/cosign2"
    return tag + court + statement_hash + be32(commitment) + b"".join(members) + image_id


def check_operator_signature(verifier, call):
    """v1: ML-DSA-87 over the netproof message, under the operator key the verifier pinned (keccak256 of it).
    v2 / v3: the operator's ML-DSA-87 over the statement bytes, and every listed member's cosign2 / cosign3 under its
    pinned key."""
    from dilithium_py.ml_dsa import ML_DSA_87  # main() refuses to start without it unless --no-signatures
    if call.get("version") == 5:
        return check_signatures_v5(verifier, call, ML_DSA_87)
    if call.get("version") == 6:
        return check_signatures_v6(verifier, call, ML_DSA_87)
    image_id = eth_call(verifier, "imageId()")
    op = eth_call(verifier, "operator()", "address")
    pinned = eth_call(verifier, "operatorKeyHash()")
    pk = _registered_key(op)
    if keccak256(pk) != pinned:
        raise Reject("the operator's registered key is not the one the verifier pinned")
    h = hashlib.sha256(call["statement"]).digest()
    if call.get("version") in (2, 3):
        if not ML_DSA_87.verify(pk, call["statement"], call["signature"]):
            raise Reject("the operator's ML-DSA-87 statement signature does not verify")
        court = eth_call(verifier, "court()", "address")
        msg = cosign2_message(court, h, call["commitment"], call["members"], image_id)
        form = "cosign3" if call["version"] == 3 else "cosign2"
        n = 0
        for m, sig in zip(call["members"], call["memberSigs"]):
            if m == bytes(20):
                if sig:
                    raise Reject("a signature for an unused member slot")
                continue
            mk = _registered_key(m)
            if keccak256(mk) != eth_call_args(verifier, "keyHashOf(address)", bytes(12) + m)[:32]:
                raise Reject(f"member {bech32('qor', m)}: registered key is not the one the verifier pinned")
            if not ML_DSA_87.verify(mk, msg, sig):
                raise Reject(f"member {bech32('qor', m)}: {form} does not verify")
            n += 1
        return f"ML-DSA-87 ok (operator over the statement, {n} member {form} over C and the member order, court 0x{court.hex()[:10]}…)"
    msg = netproof_message(h, call["commitment"], image_id)
    if not ML_DSA_87.verify(pk, msg, call["signature"]):
        raise Reject("the operator's ML-DSA-87 netproof signature does not verify")
    return f"ML-DSA-87 ok (operator {bech32('qor', op)}, image 0x{image_id.hex()[:12]}…)"


def leaf_message(chain_id: str, rollup_id: str, epoch: int, leaf: int) -> bytes:
    """"SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch u64 | L (32 bytes): what a v2 obligation's debtor signs."""
    c, r = chain_id.encode(), rollup_id.encode()
    return b"SETOFF/v2/leaf" + bytes([len(c)]) + c + bytes([len(r)]) + r + epoch.to_bytes(8, "big") + be32(leaf)


def _decode_attest(inp: bytes):
    """attestLeaves(uint64 epoch, address[] debtors, uint256[] leaves, bytes[] sigs) → (epoch, [(debtor, leaf, sig)])."""
    if inp[:4] != SEL_ATTEST:
        raise Reject(f"not an attestLeaves call (0x{inp[:4].hex()})")
    a = inp[4:]
    epoch = _word(a, 0)
    def arr(off):
        n = _word(a, off // 32)
        return off + 32, n
    od, nd = arr(_word(a, 1))
    ol, nl = arr(_word(a, 2))
    os_, ns = arr(_word(a, 3))
    if not nd == nl == ns:
        raise Reject("attestLeaves: lengths differ")
    debtors = [a[od + 32 * i + 12:od + 32 * i + 32] for i in range(nd)]
    leaves = [int.from_bytes(a[ol + 32 * i:ol + 32 * i + 32], "big") for i in range(nl)]
    sigs = [_dyn_bytes(a, os_ + int.from_bytes(a[os_ + 32 * i:os_ + 32 * i + 32], "big")) for i in range(ns)]
    return epoch, list(zip(debtors, leaves, sigs))


def _key_for(verifier, member_keys, court, account, epoch, proven_at):
    """The key MemberKeys assigned `account` for `epoch` in `court`, judged at `proven_at` (keyHashFor), as bytes: the
    registry's key if it is that one, else the verifier's key store (keyOfHash)."""
    args = bytes(12) + court + bytes(12) + account + be32(epoch) + be32(proven_at)
    h = eth_call_args("0x" + member_keys.hex(), "keyHashFor(address,address,uint64,uint64)", args)[:32]
    if h == bytes(32):
        raise Reject(f"{bech32('qor', account)}: MemberKeys knows no key for this court")
    pk = _registered_key(account)
    if keccak256(pk) == h:
        return pk
    b = eth_call_args(verifier, "keyOfHash(bytes32)", h)
    pk = _dyn_bytes(b, _word(b, 0))
    if keccak256(pk) != h:
        raise Reject(f"{bech32('qor', account)}: the key MemberKeys assigns is neither the registry's nor in the key store")
    return pk


def check_signatures_v5(verifier, call, ML_DSA_87):
    """v5: the operator's statement signature, every listed member's cosign3 and every active slot's debtor signature
    over its leaf, each under the key MemberKeys assigns for the statement's epoch at the time it was proven."""
    image_id = eth_call(verifier, "imageId()")
    op = eth_call(verifier, "operator()", "address")
    court = eth_call(verifier, "court()", "address")
    mk = eth_call(verifier, "memberKeys()", "address")
    h = hashlib.sha256(call["statement"]).digest()
    st = parse_statement(call["statement"])
    epoch = st["epoch"]
    rec = eth_call_args(verifier, "proven(bytes32)", h)
    proven_at = _word(rec, 4) if _word(rec, 0) else 0
    if not ML_DSA_87.verify(_key_for(verifier, mk, court, op, epoch, proven_at), call["statement"], call["signature"]):
        raise Reject("the operator's ML-DSA-87 statement signature does not verify")
    msg = cosign2_message(court, h, call["commitment"], call["members"], image_id)
    n = 0
    for m, sig in zip(call["members"], call["memberSigs"]):
        if m == bytes(20):
            if sig:
                raise Reject("a signature for an unused member slot")
            continue
        if not ML_DSA_87.verify(_key_for(verifier, mk, court, m, epoch, proven_at), msg, sig):
            raise Reject(f"member {bech32('qor', m)}: cosign3 does not verify")
        n += 1
    # the debtors' signatures, from the attestLeaves transactions behind the LeafAttested events of this epoch
    latest = int(rpc("eth_blockNumber", []), 16)
    start = next((b for name, a, b in deployed_verifiers() if a == verifier.lower()), max(0, latest - 200_000))
    recorder = "0x" + eth_call(verifier, "signatures()", "address").hex()  # DebtorSignatures, where attestLeaves runs
    logs = get_logs(recorder, ["0x" + TOPIC_LEAF_ATTESTED.hex(), "0x" + be32(epoch).hex()], start, latest)
    sigs = {}
    for tx in dict.fromkeys(lg["transactionHash"] for lg in logs):
        t = rpc("eth_getTransactionByHash", [tx])
        if (t.get("to") or "").lower() != recorder:
            continue  # e.g. relayed through a probe: only direct attestLeaves calls are decoded
        e, items = _decode_attest(hexb(t["input"]))
        if e == epoch:
            for d, leaf, sig in items:
                sigs[(d, leaf)] = sig
    scope = (st["chainId"], st["rollupId"])
    keys, k = {}, 0
    for i, (leaf, d) in enumerate(zip(call["leaves"], call["debtors"])):
        if d == 0:
            continue
        m = call["members"][d - 1]
        sig = sigs.get((m, leaf))
        if sig is None:
            raise Reject(f"slot {i}: no attested signature of its debtor {bech32('qor', m)} over its leaf")
        if m not in keys:
            keys[m] = _key_for(verifier, mk, court, m, epoch, proven_at)
        if not ML_DSA_87.verify(keys[m], leaf_message(*scope, epoch, leaf), sig):
            raise Reject(f"slot {i}: the debtor's ML-DSA-87 signature over its leaf does not verify")
        k += 1
    return (f"ML-DSA-87 ok (operator over the statement, {n} member cosign3, {k} debtor signatures over their leaves; "
            f"keys from MemberKeys 0x{mk.hex()[:10]}…, court 0x{court.hex()[:10]}…)")


def cosign6_message(court, statement_hash, c0, c1, members, roots, image_id):
    """"SETOFF/v6/cosign" | court (20) | H(statement) | C0 | C1 | members[8] (8 × 20) | roots[16] (16 × 32) | imageId
    (16 + 20 + 32 + 32 + 32 + 160 + 512 + 32 = 836 bytes): what every listed member signs in v6
    (NettingVerifierV6.cosignMessage, abi.encodePacked)."""
    if len(court) != 20 or len(statement_hash) != 32 or len(image_id) != 32 or len(members) != 8 or len(roots) != 16:
        raise Reject("cosign6: sizes")
    return (b"SETOFF/v6/cosign" + court + statement_hash + be32(c0) + be32(c1) + b"".join(members)
            + b"".join(be32(r) for r in roots) + image_id)


def check_signatures_v6(verifier, call, ML_DSA_87):
    """v6: the operator's statement signature and every listed member's cosign6 (over C0, C1, the members and the 16
    root elements, so each member's signature covers its own debt set), each under the key MemberKeys assigns for the
    statement's epoch at the time it was proven. v6 has no per-obligation signature (no attestLeaves, no LeafAttested)."""
    image_id = eth_call(verifier, "imageId()")
    op = eth_call(verifier, "operator()", "address")
    court = eth_call(verifier, "court()", "address")
    mk = eth_call(verifier, "memberKeys()", "address")
    h = hashlib.sha256(call["statement"]).digest()
    epoch = parse_statement(call["statement"])["epoch"]
    rec = eth_call_args(verifier, "proven(bytes32)", h)
    proven_at = _word(rec, 4) if _word(rec, 0) else 0
    if not ML_DSA_87.verify(_key_for(verifier, mk, court, op, epoch, proven_at), call["statement"], call["signature"]):
        raise Reject("the operator's ML-DSA-87 statement signature does not verify")
    msg = cosign6_message(court, h, call["commitment"], call["commitment1"], call["members"], call["roots"], image_id)
    n = 0
    for m, sig in zip(call["members"], call["memberSigs"]):
        if m == bytes(20):
            if sig:
                raise Reject("a signature for an unused member slot")
            continue
        if not sig:
            raise Reject(f"member {bech32('qor', m)}: no cosign6")
        if not ML_DSA_87.verify(_key_for(verifier, mk, court, m, epoch, proven_at), msg, sig):
            raise Reject(f"member {bech32('qor', m)}: cosign6 does not verify")
        n += 1
    return (f"ML-DSA-87 ok (operator over the statement, {n} member cosign6 over C and the debt-set roots; "
            f"keys from MemberKeys 0x{mk.hex()[:10]}…, court 0x{court.hex()[:10]}…)")


# ===================================================================================================== front end


def _int(v):
    return int(v, 0) if isinstance(v, str) else int(v)


def pub_of(statement, members, nets, commitment, count=None, leaves=None, debtors=None, commitment1=None, roots=None):
    st_count = parse_statement(statement)["count"]
    out = {"statementHash": hashlib.sha256(statement).digest(), "commitment": commitment,
           "count": st_count if count is None else count, "members": members, "nets": nets}
    if leaves is not None:
        out["leaves"], out["debtors"] = list(leaves), list(debtors)
    if roots is not None:  # v6
        out["commitment1"], out["roots"] = commitment1, list(roots)
    return out


def pub_of_call(call):
    """The public inputs of a decoded prove call (v1–v6)."""
    return pub_of(call["statement"], call["members"], call["nets"], call["commitment"], None, call.get("leaves"),
                  call.get("debtors"), call.get("commitment1"), call.get("roots"))


def deployment_scope():
    d = json.loads((ROOT / "deployments/qorechain-diana.json").read_text())
    return d["chainId"], d["rollupId"]


def verify_all(statement, pub, words, params, scope):
    """Statement binding, then the STARK. Returns a short summary or raises Reject."""
    check_binding(statement, pub, scope)
    t0 = time.monotonic()
    verify_stark(pub, words, params)
    return time.monotonic() - t0


def check_vector_file(path: Path, scope=None):
    v = json.loads(path.read_text())
    statement = hexb(v["statement"])
    members = [hexb(m) for m in v["members"]]
    nets = [int(n) for n in v["nets"]]
    words = [_int(w) for w in v["proof"]]
    lv = [_int(x) for x in v["leaves"]] if "leaves" in v else None
    pub = pub_of(statement, members, nets, _int(v["commitment"]), v.get("count"), lv, [int(x) for x in v["debtors"]] if lv is not None else None,
                 _int(v["commitment1"]) if "commitment1" in v else None, [_int(x) for x in v["roots"]] if "roots" in v else None)
    params = params_for(words=len(words))
    if params.hardened:
        d = v.get("domain")
        pub["domain"] = (int(d["chainId"]), hexb(d["verifier"])) if d else VECTOR_DOMAIN
    if v.get("statementHash") and hexb(v["statementHash"]) != pub["statementHash"]:
        raise Reject("the file's statementHash is not sha256(statement)")
    return verify_all(statement, pub, words, params, scope or deployment_scope()), v


def _tx_hash(x):
    return x["tx"] if isinstance(x, dict) else x


def split_verdict(verifier, call, begin_tx, final_tx):
    """NettingVerifierV7: what the chain concluded about the session `begin_tx` opened, from `final_tx` (the last
    queries transaction, or a RevertProbe call of queriesFrom): it must name the same (uploader, id)."""
    btx = rpc("eth_getTransactionByHash", [begin_tx])
    uploader = call["uploader"] or hexb(btx["from"])
    ftx = rpc("eth_getTransactionByHash", [final_tx])
    frc = rpc("eth_getTransactionReceipt", [final_tx])
    inp = hexb(ftx["input"])
    if inp[:4] == SEL_REVERT_PROBE:
        a = inp[4:]
        inp = _dyn_bytes(a, _word(a, 1))
    a = inp[4:]
    if inp[:4] == SEL_QUERIES_V7:
        u, key, rng = hexb(ftx["from"]), a[:32], (_word(a, 1), _word(a, 2))
    elif inp[:4] == SEL_QUERIES_FROM_V7:
        u, key, rng = a[12:32], a[32:64], (_word(a, 2), _word(a, 3))
    else:
        raise Reject(f"{final_tx} is not NettingVerifierV7.queries")
    if u != uploader or key != call["id"]:
        raise Reject(f"{final_tx} checks another session than the begin transaction opened")
    verdict = "reverted"
    if int(frc["status"], 16) == 1:
        verdict = "success"
        for lg in frc["logs"]:
            if lg["topics"][0] == "0x" + TOPIC_PROVEN_V6.hex() and lg["address"].lower() == verifier:
                if hexb(lg["topics"][1]) != hashlib.sha256(call["statement"]).digest():
                    raise Reject(f"{final_tx}: NettingProven names another statement")
                verdict = f"NettingProven after queries {rng[0]}..{rng[1]}"
            if lg["topics"][0] == "0x" + TOPIC_CALL_REFUSED.hex():
                verdict = f"CallRefused(queries {rng[0]}..{rng[1]}: " + ("InvalidProof" if hexb(lg["topics"][3])[:4] == SEL_INVALID_PROOF else lg["topics"][3][:10]) + ")"
    return verdict


def check_onchain(record, tampered=False, signature=True):
    """One epoch record (evidence/stark/onchain-epoch-N.json): the honest proof, or its tampered copy. A V7 record
    names its begin transaction (`beginTx`): the proof is rebuilt from it and the verdict read from the last one."""
    rec = record["tampered"] if tampered else record
    final = rec["tx"] if tampered else rec["verifyTx"]
    begin = _tx_hash(rec["beginTx"]) if rec.get("beginTx") else None
    stage, prove_tx = [s["tx"] for s in rec["stageTxs"]], begin or final
    call, words, verifier, chain_verdict, block = proof_from_chain(stage, prove_tx)
    if begin:
        chain_verdict = split_verdict(verifier, call, begin, final)
    scope = (eth_call(verifier, "chainId()", "string"), eth_call(verifier, "rollupId()", "string"))
    params = params_for(verifier=verifier)
    pub = pub_of_call(call)
    pub["domain"] = (int(rpc("eth_chainId", []), 16), hexb(verifier))  # v4 binds the deployment (ignored before)
    sig = None
    try:
        seconds = verify_all(call["statement"], pub, words, params, scope)
    except Reject as e:
        raise Reject(f"{e}; on chain: {chain_verdict}, block {block}") from None
    if signature:
        sig = check_operator_signature(verifier, call)
    return {"words": words, "verifier": verifier, "chainVerdict": chain_verdict, "block": block, "params": params,
            "seconds": seconds, "signature": sig, "pub": pub, "statement": call["statement"]}


def deployed_verifiers():
    """(name, address, deployment block) of every netting verifier in the deployments file."""
    d = json.loads((ROOT / "deployments/qorechain-diana.json").read_text())
    out = []
    for k, v in d.items():
        if re.fullmatch(r"nettingVerifier(V\d+)?", k) and isinstance(v, dict) and v.get("address"):
            block = v.get("block")
            if block is None and v.get("deployTx"):
                block = int(rpc("eth_getTransactionReceipt", [v["deployTx"]])["blockNumber"], 16)
            out.append((k, v["address"].lower(), int(block or 0)))
    return out


LOG_WINDOW = 10_000


def get_logs(address, topics, start, end):
    out = []
    b = start
    while b <= end:
        e = min(end, b + LOG_WINDOW - 1)
        out += rpc("eth_getLogs", [{"address": address, "topics": topics, "fromBlock": hex(b), "toBlock": hex(e)}])
        b = e + 1
    return out


def _pos(lg):
    return int(lg["blockNumber"], 16), int(lg["transactionIndex"], 16), int(lg["logIndex"], 16)


def stage_txs_of(verifier, prove_tx, from_block):
    """The stage transactions a prove transaction read, found by their ProofStaged events: the last run of events under
    its (uploader, id) before it whose staged lengths grow from the first chunk (proof_from_chain then re-checks them)."""
    ptx = rpc("eth_getTransactionByHash", [prove_tx])
    prc = rpc("eth_getTransactionReceipt", [prove_tx])
    call = decode_prove(hexb(ptx["input"]))
    sender = hexb(ptx["from"])
    if call["via"] == "probe":
        uploader, key = hexb(ptx["to"]), keccak256(bytes(12) + sender + call["id"])
    elif call["via"] in ("proveStagedFrom", "beginFrom", "revertProbe"):
        uploader = call["uploader"] or (hexb(ptx["to"]) if call["via"] == "revertProbe" else sender)
        key = call["id"]
    else:
        uploader, key = sender, call["id"]
    at =(int(prc["blockNumber"], 16), int(prc["transactionIndex"], 16))
    logs = get_logs(verifier, ["0x" + TOPIC_STAGED.hex(), "0x" + (bytes(12) + uploader).hex(), "0x" + key.hex()], from_block, at[0])
    logs = sorted((lg for lg in logs if _pos(lg)[:2] < at), key=_pos)
    run, last = [], 0
    for lg in logs:
        n = int(lg["data"], 16)
        if n <= last:
            run = []
        run.append(lg["transactionHash"])
        last = n
    return list(dict.fromkeys(run))


def begin_tx_of(verifier, proven_tx, statement_topic, from_block):
    """NettingVerifierV7: the begin transaction of the session whose last queries transaction is `proven_tx` (its
    VerificationBegun event under the same statement, uploader and id, the latest before it), or None for a one-transaction
    proveStaged."""
    ptx = rpc("eth_getTransactionByHash", [proven_tx])
    inp = hexb(ptx["input"])
    a = inp[4:]
    if inp[:4] == SEL_QUERIES_V7:
        uploader, key = hexb(ptx["from"]), a[:32]
    elif inp[:4] == SEL_QUERIES_FROM_V7:
        uploader, key = a[12:32], a[32:64]
    else:
        return None
    prc = rpc("eth_getTransactionReceipt", [proven_tx])
    at = (int(prc["blockNumber"], 16), int(prc["transactionIndex"], 16))
    logs = get_logs(verifier, ["0x" + TOPIC_BEGUN.hex(), statement_topic, "0x" + (bytes(12) + uploader).hex(), "0x" + key.hex()], from_block, at[0])
    logs = sorted((lg for lg in logs if _pos(lg)[:2] < at), key=_pos)
    if not logs:
        raise Reject(f"{proven_tx}: no VerificationBegun for its session")
    return logs[-1]["transactionHash"]


def chain_proven_records(known_txs):
    """Every NettingProven event of every deployed verifier whose transaction no evidence record covers, as a record
    (epoch, {"verifyTx", "stageTxs"}) for check_onchain."""
    out = []
    latest = int(rpc("eth_blockNumber", []), 16)
    for name, address, block in deployed_verifiers():
        p = _deployed_params(address)
        topic = TOPIC_PROVEN_V6 if p is not None and p.shape.v6 else TOPIC_PROVEN  # v6's event also carries C1
        for lg in get_logs(address, ["0x" + topic.hex()], block, latest):
            tx = lg["transactionHash"].lower()
            if tx in known_txs:
                continue
            known_txs.add(tx)
            epoch = int(lg["topics"][2], 16)
            begin = begin_tx_of(address, tx, lg["topics"][1], block)
            stages = stage_txs_of(address, begin or tx, block)
            out.append((epoch, {"verifyTx": tx, "stageTxs": [{"tx": h} for h in stages], "foundOnChain": name, **({"beginTx": begin} if begin else {})}))
    return out


def evidence_records():
    """Every proven epoch on record: evidence/stark/onchain-epoch-N.json, and every epoch the daemon proved in its
    cycle (the `nettingProof` of each line of evidence/operations.jsonl: its stage and proveStaged transactions), for
    the epochs that have no file. Either way the proof itself is rebuilt from the chain's calldata."""
    out = {}
    for f in sorted((ROOT / "evidence/stark").glob("onchain-epoch-*.json")):
        stem = f.stem.replace("onchain-epoch-", "")
        if stem.isdigit():
            out[int(stem)] = json.loads(f.read_text())
    ops = ROOT / "evidence/operations.jsonl"
    if ops.exists():
        for line in ops.read_text().splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            n = r.get("nettingProof") or {}
            if n.get("ok") and n.get("verifyTx") and n.get("stageTxs") and r.get("epoch") not in out:
                out[int(r["epoch"])] = {"verifyTx": n["verifyTx"], "stageTxs": [{"tx": t} for t in n["stageTxs"]], "fromDaemonLog": True,
                                        **({"beginTx": n["beginTx"]} if n.get("beginTx") else {})}
    return sorted(out.items(), key=lambda x: x[0])


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    flags = {a for a in argv if a.startswith("--")}
    if not args and "--all" not in flags:
        print(__doc__)
        return 2
    signature = not ({"--no-signature", "--no-signatures"} & flags)
    for a in argv:
        if a.startswith("--params="):
            kv = dict(x.split("=", 1) for x in a[len("--params="):].split(","))
            OVERRIDE.append(params_from(kv, "override"))
            print(f"parameters overridden: {OVERRIDE[0]}")
    if "--all" in flags or any(a.isdigit() for a in args):  # on-chain proofs: their ML-DSA-87 signatures too
        if signature:
            try:
                import dilithium_py.ml_dsa  # noqa: F401
            except ImportError:
                print("dilithium-py is not installed, so the ML-DSA-87 signatures cannot be checked: "
                      "pip install dilithium-py==1.5.1, or pass --no-signatures to check the STARKs only")
                return 2
        else:
            print("--no-signatures: the ML-DSA-87 signatures of the on-chain proofs are NOT checked in this run")
    ok = True

    def report(label, expect_ok, fn):
        nonlocal ok
        t0 = time.monotonic()
        try:
            detail = fn()
            good = expect_ok
            print(f"{'✓' if good else '✗'} {label}: ACCEPTED {detail} ({time.monotonic() - t0:.1f} s)")
        except Reject as e:
            good = not expect_ok
            print(f"{'✓' if good else '✗'} {label}: REJECTED ({e}) ({time.monotonic() - t0:.1f} s)")
        ok = ok and good

    targets = []
    if "--all" in flags:
        recs = evidence_records()
        known = {str(r.get("verifyTx", "")).lower() for _, r in recs}
        found = chain_proven_records(known)
        print(f"{len(found)} NettingProven epoch(s) found on chain beyond the evidence records: "
              f"{', '.join(str(n) for n, _ in sorted(found, key=lambda x: x[0])) or 'none'}")
        targets += [("epoch", n, r) for n, r in sorted(recs + found, key=lambda x: x[0])]
        targets += [("file", ROOT / "contracts/test/vectors" / f, None)
                    for f in ("stark.json", "stark-malicious.json", "stark-v2.json", "stark-malicious-v2.json",
                              "stark-v3.json", "stark-v3-small.json", "stark-malicious-v3.json",
                              "stark-v4.json", "stark-v4-small.json", "stark-malicious-v4.json",
                              "stark-v5.json", "stark-v5-small.json",
                              "stark-v6.json", "stark-v6-small.json", "stark-v6-wrong-member.json")
                    if (ROOT / "contracts/test/vectors" / f).exists()]
    for a in args:
        if a.isdigit():
            recs = dict(evidence_records())
            if int(a) not in recs:  # not in evidence/: look for its NettingProven event on chain
                recs = dict(chain_proven_records({str(r.get("verifyTx", "")).lower() for r in recs.values()}))
            if int(a) not in recs:
                raise SystemExit(f"epoch {a}: no evidence/stark/onchain-epoch-{a}.json and no NettingProven event on chain")
            targets.append(("epoch", int(a), recs[int(a)]))
        else:
            targets.append(("file", Path(a), None))
    # --latest=N (CI): keep the N most recent proven epochs and the first one, so the run stays short as the daemon
    # proves an epoch every 30 minutes; the tampered and malicious checks are always kept.
    latest = next((int(f.split("=", 1)[1]) for f in flags if f.startswith("--latest=")), None)
    if latest:
        epochs = sorted({x for k, x, _ in targets if k == "epoch"})
        keep = set(epochs[-latest:]) | set(epochs[:1])
        targets = [t for t in targets if t[0] != "epoch" or t[1] in keep]
        print(f"--latest={latest}: verifying epochs {sorted(keep)} of {len(epochs)} proven")
    for name in ("onchain-malicious-v2.json", "onchain-malicious-v3.json", "onchain-malicious-v4.json"):
        mal = ROOT / "evidence/stark" / name
        if "--all" in flags and mal.exists():
            targets.append(("malicious", mal, json.loads(mal.read_text())))
    for kind, x, rec in targets:
        if kind == "malicious":
            def malicious(rec=rec):
                call, words, verifier, verdict, block = proof_from_chain([s["tx"] for s in rec["stageTxs"]], rec["tx"])
                scope = (eth_call(verifier, "chainId()", "string"), eth_call(verifier, "rollupId()", "string"))
                pub = pub_of_call(call)
                pub["domain"] = (int(rpc("eth_chainId", []), 16), hexb(verifier))
                try:
                    verify_all(call["statement"], pub, words, params_for(verifier=verifier), scope)
                except Reject as e:
                    raise Reject(f"{e}; on chain: {verdict}, block {block}") from None
                return f"chain said {verdict}"
            ver = "v4" if "v4" in x.name else "v3" if "v3" in x.name else "v2"
            report(f"malicious prover's {ver} proof on chain (must be rejected)", False, malicious)
            continue
        if kind == "file":
            malicious = any(w in x.name for w in ("malicious", "tampered", "wrong-member"))
            report(f"{x.name}{' (must be rejected)' if malicious else ''}", not malicious,
                   lambda x=x: "verified in %.1f s" % check_vector_file(x)[0])
            continue

        def honest(n=x, rec=rec):
            r = check_onchain(rec, signature=signature)
            extra = ""
            committed = ROOT / f"contracts/test/vectors/onchain-epoch-{n}.json"
            if committed.exists():
                same = [_int(w) for w in json.loads(committed.read_text())["proof"]] == r["words"]
                extra = ", committed vector " + ("identical" if same else "DIFFERS")
                if not same:
                    raise Reject("the committed vector differs from the chain's calldata")
            return (f"{len(r['words'])} words from {len(rec['stageTxs'])} stage txs, chain: {r['chainVerdict']} "
                    f"(block {r['block']}), STARK {r['seconds']:.1f} s, {r['params'].name}; signature {r['signature']}{extra}")
        report(f"epoch {x} (on chain{', found by its NettingProven event, ' + rec['foundOnChain'] if rec.get('foundOnChain') else ''})", True, honest)
        if rec.get("tampered", {}).get("stageTxs"):
            def bad(rec=rec):
                r = check_onchain(rec, tampered=True, signature=False)
                return f"chain said {r['chainVerdict']}"
            report(f"epoch {x} tampered copy (word {rec['tampered'].get('word')}, must be rejected)", False, bad)
    if "--all" in flags:
        epochs = sorted({n for k, n, _ in targets if k == "epoch"})
        print(f"covered: every NettingProven event on chain, {len(epochs)} epoch(s): {', '.join(map(str, epochs))}")
    print("all as expected" if ok else "UNEXPECTED RESULT")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

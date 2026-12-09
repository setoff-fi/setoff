"""Tests of tools/stark_verify.py (the second, separate Python verifier of the netting STARK, same team) on the committed vectors: the honest proofs
verified on chain must pass, the malicious one and every tampered copy must fail.

    python3 -m unittest discover -s tools -p 'test_*.py'
"""
import hashlib
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import stark_verify as sv  # noqa: E402

VEC = Path(__file__).resolve().parent.parent / "contracts/test/vectors"
SCOPE = ("qorechain-diana", "setoff-1")


def load(name):
    v = json.loads((VEC / name).read_text())
    statement = sv.hexb(v["statement"])
    pub = sv.pub_of(statement, [sv.hexb(m) for m in v["members"]], [int(n) for n in v["nets"]], sv._int(v["commitment"]))
    return statement, pub, [sv._int(w) for w in v["proof"]]


HONEST = load("stark.json")


def rejects(test, pub, words, contains=None):
    with test.assertRaises(sv.Reject) as cm:
        sv.verify_stark(pub, words, sv.V1)
    if contains:
        test.assertIn(contains, str(cm.exception))


class Keccak(unittest.TestCase):
    def test_known_digests(self):
        self.assertEqual(sv.keccak256(b"").hex(), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470")
        self.assertEqual(sv.keccak256(b"abc").hex(), "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45")
        self.assertNotEqual(sv.keccak256(b"").hex(), hashlib.sha3_256(b"").hexdigest())  # SHA3 pads differently

    def test_rate_boundaries(self):
        # 135 bytes: padding fits in one block (0x81); 136: a whole padding block; 272: two full blocks + padding
        self.assertEqual(sv.keccak256(b"a" * 135).hex(), "34367dc248bbd832f4e3e69dfaac2f92638bd0bbd18f2912ba4ef454919cf446")
        self.assertEqual(sv.keccak256(b"a" * 136).hex(), "a6c4d403279fe3e0af03729caada8374b5ca54d8065329a3ebcaeb4b60aa386e")
        self.assertEqual(sv.keccak256(b"a" * 272).hex(), "cf7fcd4f705ee749930d19ca84561a9bf62516bd90a471545fa2f49fdc7e63c8")

    def test_selectors(self):
        self.assertEqual(sv.selector("InvalidProof()").hex(), "09bde339")  # as recorded on chain (epoch 24)
        self.assertEqual(sv.selector("transfer(address,uint256)").hex(), "a9059cbb")


class Field(unittest.TestCase):
    def test_roots_of_unity(self):
        for log_n in (7, 10, 15):
            w = sv.root_of_unity(log_n)
            self.assertEqual(pow(w, 1 << log_n, sv.P), 1)
            self.assertNotEqual(pow(w, 1 << (log_n - 1), sv.P), 1)

    def test_parameter_layout(self):
        p = sv.V1
        self.assertEqual((p.q0, p.q_stride, p.words, p.log_lde, p.log_rem, p.conjectured_bits), (123, 163, 5991, 15, 5, 130))
        self.assertIs(sv.params_for(words=5991), sv.V1)
        self.assertIs(sv.params_for(verifier="0x49E3F5BDDB228D510A94B7311426DC5302B9D4B1"), sv.V1)
        with self.assertRaises(sv.Reject):
            sv.params_for(words=5990)
        with self.assertRaises(sv.Reject):
            sv.params_for(verifier="0x" + "00" * 20)
        more = sv.Params("x", 11, 3, 7, 40, 22, b"t")
        self.assertEqual(more.words, 123 + 40 * 163)
        d = sv.params_from({"blowup": 16, "friLayers": 8, "queries": 30, "grindingBits": 24}, "d")
        self.assertEqual((d.log_lde, d.log_rem, d.conjectured_bits), (16, 4, 144))
        self.assertEqual(d.words, 2 + 8 + 81 + 16 + 1 + 30 * (40 + 16 + 2 + 16 + sum(2 + 15 - l for l in range(8))))

    def test_hades_constants(self):
        c = sv.hades_constants()
        self.assertEqual(len(c), 91)
        self.assertEqual(c[0][0], int.from_bytes(hashlib.sha256(b"Hades0").digest(), "big") % sv.P)
        self.assertEqual(c[90][2], int.from_bytes(hashlib.sha256(b"Hades272").digest(), "big") % sv.P)

    def test_bech32(self):
        self.assertEqual(sv.bech32("qor", sv.hexb("0x833fd3c33f2be2eddd747c75e9577a71cc6e1345")),
                         "qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5")


class Binding(unittest.TestCase):
    def test_statement_and_plan(self):
        statement, pub, _ = HONEST
        st = sv.check_binding(statement, pub, SCOPE)
        self.assertEqual(st["count"], pub["count"])
        self.assertEqual(sv.plan_of(pub["members"], pub["nets"]), st["payments"])

    def test_plan_order(self):
        a, b, c = bytes([1] * 20), bytes([2] * 20), bytes([3] * 20)
        self.assertEqual(sv.plan_of([c, a, b, bytes(20)], [-5, 3, 2, 0]), [(c, a, 3), (c, b, 2)])
        self.assertEqual(sv.plan_of([b, a, c, bytes(20)], [-4, -1, 5, 0]), [(a, c, 1), (b, c, 4)])

    def test_rejects_a_plan_that_is_not_the_netting(self):
        statement, pub, _ = HONEST
        bad = bytearray(statement)
        bad[-1] ^= 1  # last payment's amount
        p2 = dict(pub, statementHash=hashlib.sha256(bytes(bad)).digest())
        with self.assertRaisesRegex(sv.Reject, "deterministic plan"):
            sv.check_binding(bytes(bad), p2, SCOPE)

    def test_rejects_scope_count_hash_and_members(self):
        statement, pub, _ = HONEST
        with self.assertRaisesRegex(sv.Reject, "scope"):
            sv.check_binding(statement, pub, ("other-chain", "setoff-1"))
        with self.assertRaisesRegex(sv.Reject, "count"):
            sv.check_binding(statement, dict(pub, count=pub["count"] + 1), SCOPE)
        with self.assertRaisesRegex(sv.Reject, "sha256"):
            sv.check_binding(statement, dict(pub, statementHash=bytes(32)), SCOPE)
        m = list(pub["members"])
        m[1] = m[0]
        with self.assertRaisesRegex(sv.Reject, "twice"):
            sv.check_binding(statement, dict(pub, members=m), SCOPE)
        with self.assertRaisesRegex(sv.Reject, "unused"):
            sv.check_binding(statement, dict(pub, nets=pub["nets"][:3] + [1]), SCOPE)
        with self.assertRaisesRegex(sv.Reject, "trailing"):
            sv.parse_statement(statement + b"\x00")


class HonestProofs(unittest.TestCase):
    def test_vector_and_the_proofs_verified_on_chain(self):
        for name in ("stark.json", "onchain-epoch-19.json", "onchain-epoch-20.json", "onchain-epoch-25.json"):
            with self.subTest(name):
                statement, pub, words = load(name)
                sv.check_binding(statement, pub, SCOPE)
                self.assertEqual(len(sv.verify_stark(pub, words, sv.V1)), 36)


class Rejections(unittest.TestCase):
    def test_malicious_prover(self):
        statement, pub, words = load("stark-malicious.json")
        sv.check_binding(statement, pub, SCOPE)  # the plan matches the forged nets: only the STARK can refuse it
        rejects(self, pub, words, "out-of-domain")

    def test_the_tampered_copy_sent_on_chain(self):
        _, pub, words = load("onchain-epoch-19.json")
        w = list(words)
        w[135] ^= 1  # what stark:onchain --tamper staged (epochs 19 and 24)
        rejects(self, pub, w, "query 0: trace Merkle path")

    def test_each_region(self):
        _, pub, words = HONEST
        p = sv.V1
        q_last = p.q0 + 35 * p.q_stride
        spots = {
            "trace root": 0, "(H, R) root": 1, "FRI root 0": 2, "FRI root 6": 8, "T(z)": p.ood + 3,
            "T(ωz)": p.ood + 40 + 7, "H(z)": p.ood + 80, "remainder": p.rem + 31, "nonce": p.nonce,
            "trace value": p.q0 + 39, "trace path": p.q0 + 40 + 14, "H value": p.q0 + 55, "R value": p.q0 + 56,
            "(H, R) path": p.q0 + 57, "FRI pair": p.q0 + 72, "FRI path": p.q0 + 74, "last FRI path word": q_last + 162,
            "last query trace": q_last,
        }
        for what, i in spots.items():
            with self.subTest(what):
                w = list(words)
                w[i] = (w[i] + 1) % sv.P if w[i] < sv.P else w[i] ^ 1
                rejects(self, pub, w)

    def test_non_canonical_and_shape(self):
        _, pub, words = HONEST
        for i in (sv.V1.ood, sv.V1.rem, sv.V1.q0):
            with self.subTest(i):
                w = list(words)
                w[i] += sv.P  # same residue, not canonical
                rejects(self, pub, w, "canonical")
        rejects(self, pub, words[:-1], "words")
        rejects(self, pub, words + [0], "words")
        w = list(words)
        w[sv.V1.nonce] += 1 << 64
        rejects(self, pub, w, "64 bits")

    def test_wrong_public_inputs(self):
        _, pub, words = HONEST
        nets = list(pub["nets"])
        nets[0], nets[1] = nets[0] + 1, nets[1] - 1
        m = list(pub["members"])
        m[3] = bytes([9] * 20)
        for what, p in {
            "nets": dict(pub, nets=nets), "count": dict(pub, count=pub["count"] - 1),
            "commitment": dict(pub, commitment=pub["commitment"] + 1), "statement": dict(pub, statementHash=bytes(32)),
            "members": dict(pub, members=m), "commitment ≥ p": dict(pub, commitment=pub["commitment"] + sv.P),
        }.items():
            with self.subTest(what):
                rejects(self, p, words)

    def test_other_parameters(self):
        # The same words under another parameter set (more grinding) are refused.
        _, pub, words = HONEST
        strict = sv.Params("strict", 11, 3, 7, 36, 40, sv.V1.seed_tag)
        with self.assertRaises(sv.Reject):
            sv.verify_stark(pub, words, strict)


if __name__ == "__main__":
    unittest.main()


class V2(unittest.TestCase):
    """NettingVerifierV2's parameters (80 queries, 26 bits, v2 seed with the parameter digest)."""

    def test_layout_and_digest(self):
        self.assertEqual(sv.V2.words, 123 + 80 * 163)
        self.assertNotEqual(sv.param_digest(sv.V2), sv.param_digest(sv.V1))
        _, pub, _ = load("stark-v2.json")
        seed = sv.seed_bytes(sv.V2, pub)
        self.assertEqual(seed[:23], b"SETOFF/v2/stark-netting")
        self.assertEqual(seed[23:55], sv.param_digest(sv.V2))

    def test_honest_and_malicious(self):
        statement, pub, words = load("stark-v2.json")
        sv.check_binding(statement, pub, SCOPE)
        sv.verify_stark(pub, words, sv.V2)
        _, bad, bad_words = load("stark-malicious-v2.json")
        with self.assertRaises(sv.Reject):
            sv.verify_stark(bad, bad_words, sv.V2)
        with self.assertRaises(sv.Reject):  # a v2 proof is no v1 proof
            sv.verify_stark(pub, words[:sv.V1.words], sv.V1)

    def test_relabelled_members_keep_a_valid_stark(self):
        # audit H-1: the STARK alone accepts the relabelling; the members' cosign2 (over the order) is what refuses it
        statement, pub, words = load("stark-relabel-v2.json")
        sv.verify_stark(pub, words, sv.V2)
        _, honest, _ = load("stark-v2.json")
        self.assertEqual(pub["commitment"], honest["commitment"])
        court, img = bytes(20), bytes(32)
        self.assertNotEqual(sv.cosign2_message(court, honest["statementHash"], honest["commitment"], honest["members"], img),
                            sv.cosign2_message(court, honest["statementHash"], honest["commitment"], pub["members"], img))


class V3(unittest.TestCase):
    """NettingVerifierV3's parameters: 8 member and 64 obligation slots (60 columns, LDE 2^17, 9 FRI layers), v2's knobs,
    the two-length commitment and cosign3."""

    def test_shape_layout_and_digest(self):
        sh = sv.SHAPE_V3
        self.assertEqual((sh.width, sh.rows, sh.n_transition, sh.n_boundary), (60, 4096, 114, 23))
        self.assertEqual(sv.V3.words, 165 + 80 * 222)
        self.assertNotEqual(sv.param_digest(sv.V3), sv.param_digest(sv.V2))
        _, pub, _ = load("stark-v3.json")
        seed = sv.seed_bytes(sv.V3, pub)
        self.assertEqual(seed[:23], b"SETOFF/v3/stark-netting")
        self.assertEqual(seed[23:55], sv.param_digest(sv.V3))
        self.assertEqual(len(seed), 23 + 32 * 4 + 32 * 16)

    def test_full_capacity_small_epoch_and_malicious(self):
        statement, pub, words = load("stark-v3.json")
        self.assertEqual((pub["count"], len(pub["members"])), (64, 8))
        sv.check_binding(statement, pub, SCOPE)
        sv.verify_stark(pub, words, sv.V3)
        st_small, small, small_words = load("stark-v3-small.json")
        sv.verify_stark(small, small_words, sv.V3)
        _, v2, _ = load("stark-v2.json")
        self.assertEqual(small["commitment"], v2["commitment"])  # count ≤ 16: v2's 16-slot C
        with self.assertRaises(sv.Reject):  # the same proof for a count over 16 (another commitment row)
            sv.verify_stark(dict(small, count=17), small_words, sv.V3)
        with self.assertRaises(sv.Reject):
            sv.verify_stark(dict(pub, count=65), words, sv.V3)
        _, bad, bad_words = load("stark-malicious-v3.json")
        with self.assertRaises(sv.Reject) as cm:
            sv.verify_stark(bad, bad_words, sv.V3)
        self.assertIn("out-of-domain", str(cm.exception))
        tampered = list(words)
        tampered[sv.V3.q0 + 12] ^= 1
        with self.assertRaises(sv.Reject):
            sv.verify_stark(pub, tampered, sv.V3)

    def test_relabel_and_cosign3(self):
        _, pub, words = load("stark-relabel-v3.json")
        sv.verify_stark(pub, words, sv.V3)  # audit H-1: the STARK alone accepts it
        _, honest, _ = load("stark-v3.json")
        court, img = bytes(20), bytes(32)
        m = sv.cosign2_message(court, honest["statementHash"], honest["commitment"], honest["members"], img)
        self.assertEqual(m[:17], b"SETOFF/v1/cosign3")
        self.assertEqual(len(m), 293)
        self.assertNotEqual(m, sv.cosign2_message(court, honest["statementHash"], honest["commitment"], pub["members"], img))


class V4(unittest.TestCase):
    """NettingVerifierV4: v3's AIR with salted leaves, distinct query positions and the deployment in the seed."""

    def test_layout_seed_and_domain(self):
        self.assertEqual(sv.V4.words, 165 + 120 * 224)
        _, pub, _ = load("stark-v4.json")
        pub["domain"] = sv.VECTOR_DOMAIN
        seed = sv.seed_bytes(sv.V4, pub)
        self.assertEqual(seed[:23], b"SETOFF/v4/stark-netting")
        self.assertEqual(int.from_bytes(seed[55:87], "big"), 31337)
        self.assertEqual(seed[99:119], sv.VECTOR_DOMAIN[1])
        with self.assertRaises(sv.Reject):
            sv.seed_bytes(sv.V4, dict(pub, domain=None))

    def test_honest_bound_salted_distinct(self):
        statement, pub, words = load("stark-v4.json")
        pub["domain"] = sv.VECTOR_DOMAIN
        sv.check_binding(statement, pub, SCOPE)
        positions = sv.verify_stark(pub, words, sv.V4)
        self.assertEqual(len(set(positions)), 120)  # distinct
        for chain, addr in ((9800, sv.VECTOR_DOMAIN[1]), (31337, bytes(19) + b"\x05")):
            with self.assertRaises(sv.Reject):  # another chain, another verifier
                sv.verify_stark(dict(pub, domain=(chain, addr)), words, sv.V4)
        for i in (sv.V4.q0, sv.V4.q0 + 78):  # the trace and (H, R) salts of query 0
            bad = list(words)
            bad[i] ^= 1
            with self.assertRaises(sv.Reject) as cm:
                sv.verify_stark(pub, bad, sv.V4)
            self.assertIn("Merkle path", str(cm.exception))
        _, mal, mal_words = load("stark-malicious-v4.json")
        mal["domain"] = sv.VECTOR_DOMAIN
        with self.assertRaises(sv.Reject):
            sv.verify_stark(mal, mal_words, sv.V4)

    def test_daemon_epochs_are_on_record(self):
        recs = dict(sv.evidence_records())
        self.assertIn(35, recs)
        self.assertTrue(any(r.get("fromDaemonLog") for r in recs.values()))  # e.g. epochs 27 and 31, from the daemon's log


def load_v5(name):
    v = json.loads((VEC / name).read_text())
    statement = sv.hexb(v["statement"])
    pub = sv.pub_of(statement, [sv.hexb(m) for m in v["members"]], [int(n) for n in v["nets"]], sv._int(v["commitment"]),
                    None, [sv._int(x) for x in v["leaves"]], [int(x) for x in v["debtors"]])
    pub["domain"] = sv.VECTOR_DOMAIN_V5
    return statement, pub, [sv._int(w) for w in v["proof"]]


class V5(unittest.TestCase):
    """NettingVerifierV5: v4's transcript on the leaf AIR (78 columns); every obligation slot's leaf and debtor public."""

    def test_layout_and_seed(self):
        self.assertEqual(sv.V5.words, 201 + 120 * 242)
        self.assertEqual(sv.SHAPE_V5.width, 78)
        _, pub, _ = load_v5("stark-v5-small.json")
        seed = sv.seed_bytes(sv.V5, pub)
        self.assertEqual(seed[:23], b"SETOFF/v5/stark-netting")
        self.assertEqual(len(seed), 23 + 32 * (1 + 2 + 3 + 16 + 128))  # digest, domain, H, C, count, nets, members, leaves, debtors
        with self.assertRaises(sv.Reject):
            sv.seed_bytes(sv.V5, dict(pub, leaves=pub["leaves"][:63]))
        msg = sv.leaf_message("qorechain-diana", "setoff-1", 97, 5)
        self.assertEqual(msg[:14], b"SETOFF/v2/leaf")
        self.assertEqual(len(msg), 14 + 16 + 9 + 8 + 32)

    def check(self, name):
        statement, pub, words = load_v5(name)
        sv.check_binding(statement, pub, SCOPE)
        sv.verify_stark(pub, words, sv.V5)
        i = next(k for k, d in enumerate(pub["debtors"]) if d)
        for change in ("leaf", "debtor", "swap", "inactive", "domain"):
            p = dict(pub, leaves=list(pub["leaves"]), debtors=list(pub["debtors"]))
            if change == "leaf":
                p["leaves"][i] = (p["leaves"][i] + 1) % sv.P
            elif change == "debtor":
                p["debtors"][i] = p["debtors"][i] % 3 + 1 if p["debtors"][i] != p["debtors"][i] % 3 + 1 else p["debtors"][i] % 3 + 2
            elif change == "swap":
                j = next(k for k, d in enumerate(p["debtors"]) if d and k != i and p["leaves"][k] != p["leaves"][i])
                p["leaves"][i], p["leaves"][j] = p["leaves"][j], p["leaves"][i]
            elif change == "inactive":
                p["leaves"][63] = 7 if p["debtors"][63] == 0 else p["leaves"][63]
                if p["debtors"][63] != 0:
                    continue
            else:
                p["domain"] = sv.VECTOR_DOMAIN
            with self.assertRaises(sv.Reject, msg=change):
                sv.verify_stark(p, words, sv.V5)

    def test_small_epoch(self):
        self.check("stark-v5-small.json")

    @unittest.skipUnless((VEC / "stark-v5.json").exists(), "stark-v5.json not generated yet")
    def test_full_capacity(self):
        self.check("stark-v5.json")


def load_v6(name):
    v = json.loads((VEC / name).read_text())
    statement = sv.hexb(v["statement"])
    pub = sv.pub_of(statement, [sv.hexb(m) for m in v["members"]], [int(n) for n in v["nets"]], sv._int(v["commitment"]),
                    None, None, None, sv._int(v["commitment1"]), [sv._int(x) for x in v["roots"]])
    pub["domain"] = sv.VECTOR_DOMAIN_V6
    return statement, pub, [sv._int(w) for w in v["proof"]]


class V6(unittest.TestCase):
    """NettingVerifierV6: one slot per block (72 columns, 2^14 trace, LDE 2^18, 10 FRI layers), debtors hidden, C two
    elements and the 16 debt-set root elements public."""

    @classmethod
    def setUpClass(cls):
        cls.full = load_v6("stark-v6.json")

    def test_layout_seed_and_cosign6(self):
        self.assertEqual(sv.V6.words, 31030)
        self.assertEqual((sv.SHAPE_V6.width, sv.SHAPE_V6.n_transition, sv.SHAPE_V6.n_boundary), (72, 108, 49))
        self.assertIs(sv.params_for(words=31030), sv.V6)
        _, pub, _ = self.full
        seed = sv.seed_bytes(sv.V6, pub)
        self.assertEqual(seed[:23], b"SETOFF/v6/stark-netting")
        self.assertEqual(len(seed), 23 + 32 * (1 + 2 + 1 + 2 + 1 + 8 + 8 + 16))  # digest, domain, H, C0, C1, count, nets, members, roots
        with self.assertRaises(sv.Reject):
            sv.seed_bytes(sv.V6, dict(pub, roots=pub["roots"][:15]))
        msg = sv.cosign6_message(bytes(20), pub["statementHash"], pub["commitment"], pub["commitment1"], pub["members"], pub["roots"], bytes(32))
        self.assertEqual(msg[:16], b"SETOFF/v6/cosign")
        self.assertEqual(len(msg), 16 + 20 + 32 + 32 + 32 + 8 * 20 + 16 * 32 + 32)  # 836
        p = sv.params_from({"blowup": 8, "friLayers": 10, "queries": 120, "grindingBits": 26, "seedTag": "SETOFF/v6/stark-netting",
                            "paramDigest": True, "version": 6}, "deployed")
        self.assertEqual((p.words, p.shape.v6, sv.param_digest(p)), (31030, True, sv.param_digest(sv.V6)))

    def test_honest_full_and_small(self):
        for name in ("stark-v6.json", "stark-v6-small.json"):
            with self.subTest(name):
                statement, pub, words = self.full if name == "stark-v6.json" else load_v6(name)
                sv.check_binding(statement, pub, SCOPE)
                self.assertEqual(len(set(sv.verify_stark(pub, words, sv.V6))), 120)

    def test_wrong_member_rejected(self):
        statement, pub, words = load_v6("stark-v6-wrong-member.json")
        sv.check_binding(statement, pub, SCOPE)  # honest nets and roots: only the STARK can refuse it
        with self.assertRaises(sv.Reject) as cm:
            sv.verify_stark(pub, words, sv.V6)
        self.assertIn("out-of-domain", str(cm.exception))

    def test_tampered_word(self):
        _, pub, words = self.full
        for i in (sv.V6.ood + 50, sv.V6.q0 + 10, sv.V6.nonce):
            with self.subTest(i):
                bad = list(words)
                bad[i] ^= 1
                with self.assertRaises(sv.Reject):
                    sv.verify_stark(pub, bad, sv.V6)

    def test_tampered_public_inputs(self):
        _, pub, words = self.full
        swapped = list(pub["roots"])
        swapped[0:2], swapped[2:4] = swapped[2:4], swapped[0:2]
        for what, p in {
            "root": dict(pub, roots=[(pub["roots"][0] + 1) % sv.P] + pub["roots"][1:]),
            "last root": dict(pub, roots=pub["roots"][:15] + [(pub["roots"][15] + 1) % sv.P]),
            "swapped roots": dict(pub, roots=swapped),
            "C1": dict(pub, commitment1=(pub["commitment1"] + 1) % sv.P),
            "C0": dict(pub, commitment=(pub["commitment"] + 1) % sv.P),
            "root ≥ p": dict(pub, roots=[pub["roots"][0] + sv.P] + pub["roots"][1:]),
            "domain": dict(pub, domain=sv.VECTOR_DOMAIN_V5),
        }.items():
            with self.subTest(what), self.assertRaises(sv.Reject):
                sv.verify_stark(p, words, sv.V6)


class V7(unittest.TestCase):
    """NettingVerifierV7: V6's proof and arguments, its begin / beginFrom calldata decoded like V6's proveStaged /
    proveStagedFrom; the queries transactions carry (uploader,) id, from, to."""

    def test_begin_decodes_as_proveStaged(self):
        def w(x):
            return x.to_bytes(32, "big")
        statement = b"\x01" * 70
        members = [bytes([i + 1]) * 20 for i in range(6)] + [bytes(20)] * 2
        nets = [5, -5, 0, 0, 0, 0, 0, 0]
        roots = list(range(100, 116))
        sigs = [bytes([i]) * 3 if i < 6 else b"" for i in range(8)]
        key = b"\x07" * 32
        def encode(extra):  # extra head words before the arguments (beginFrom's uploader): offsets count them
            so = 32 * (38 + extra)
            tail = bytearray()
            tail += w(len(statement)) + statement + bytes(-len(statement) % 32)
            op_off = so + len(tail)
            tail += w(4) + b"opsg" + bytes(28)
            ms_off = so + len(tail)
            inner, offs = bytearray(), []
            for sg in sigs:
                offs.append(32 * 8 + len(inner))
                inner += w(len(sg)) + sg + bytes(-len(sg) % 32)
            tail += b"".join(w(o) for o in offs) + inner
            head = w(so) + b"".join(bytes(12) + m for m in members) + b"".join(w(n % (1 << 256)) for n in nets) + w(11) + w(12)
            head += w(op_off) + w(ms_off) + b"".join(w(r) for r in roots) + key
            return head + bytes(tail)
        args = encode(0)
        v6 = sv.decode_prove(sv.SEL_PROVE_STAGED_V6 + args)
        v7 = sv.decode_prove(sv.SEL_BEGIN_V7 + args)
        self.assertEqual(v7["via"], "begin")
        for k in ("statement", "members", "nets", "commitment", "commitment1", "signature", "memberSigs", "roots", "id", "version"):
            self.assertEqual(v7[k], v6[k], k)
        self.assertEqual((v7["statement"], v7["nets"][1], v7["commitment1"], v7["roots"][15], v7["id"]), (statement, -5, 12, 115, key))
        frm = sv.decode_prove(sv.SEL_BEGIN_FROM_V7 + bytes(12) + b"\xaa" * 20 + encode(1))
        self.assertEqual((frm["via"], frm["uploader"]), ("beginFrom", b"\xaa" * 20))
        self.assertEqual(frm["memberSigs"], v6["memberSigs"])

    def test_selectors(self):
        self.assertEqual(sv.SEL_QUERIES_V7, sv.selector("queries(bytes32,uint256,uint256)"))
        self.assertNotEqual(sv.SEL_BEGIN_V7, sv.SEL_PROVE_STAGED_V6)

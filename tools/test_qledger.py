"""Tests of tools/qledger.py against vectors produced by the TypeScript RDK (tools/qledger_vectors.mjs).

    python3 -m unittest discover -s tools -p 'test_*.py'
"""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import qledger as q  # noqa: E402

V = json.loads((Path(__file__).resolve().parent / "qledger_vectors.json").read_text())
CH, RO = V["chainId"], V["rollupId"]


def entries(batch):
    return [{"poster": e["poster"], "payload": bytes.fromhex(e["payload"])} for e in batch["entries"]]


class Primitives(unittest.TestCase):
    def test_empty_root_and_counter(self):
        self.assertEqual(q.EMPTY_ROOT.hex(), V["emptyRoot"])
        self.assertEqual(q.Ledger().root().hex(), V["emptyRoot"])
        self.assertEqual(q.WITHDRAWAL_COUNTER_ID.hex(), V["counterId"])

    def test_account_id(self):
        for a in V["accounts"]:
            self.assertEqual(q.account_id(bytes.fromhex(a["publicKey"])).hex(), a["accountId"])

    def test_leaf_hash(self):
        lf = V["leaf"]
        self.assertEqual(q.leaf_hash(bytes.fromhex(lf["id"]), lf["balance"], lf["nonce"]).hex(), lf["hash"])
        self.assertEqual(q.leaf_hash(bytes(32), 0, 0), q.EMPTY[0])

    def test_withdrawal_leaf(self):
        w = V["withdrawalLeaf"]
        self.assertEqual(q.withdrawal_leaf(CH, RO, w["index"], w["recipient"], w["amount"]).hex(), w["hash"])

    def test_canonical_address(self):
        for a in V["addresses"]:
            self.assertEqual(q.is_canonical_qor_address(a["s"]), a["ok"], a["s"])


class Codec(unittest.TestCase):
    def test_roundtrip_and_signature(self):
        n = 0
        for b in V["batches"]:
            for e in entries(b):
                tx = q.decode_tx(e["payload"])
                if tx is None:
                    continue
                n += 1
                self.assertEqual(q.tx_unsigned(tx) + tx["signature"], e["payload"])
        self.assertGreater(n, 10)

    def test_ml_dsa_44(self):
        tx = q.decode_tx(entries(V["batches"][1])[0]["payload"])
        self.assertTrue(q.verify_tx(tx, CH, RO))
        self.assertFalse(q.verify_tx(tx, "other", RO))
        self.assertFalse(q.verify_tx(tx, CH, "setoff-2"))
        bad = dict(tx, amount=tx["amount"] + 1)
        self.assertFalse(q.verify_tx(bad, CH, RO))
        forged = q.decode_tx(entries(V["batches"][1])[1]["payload"])
        self.assertFalse(q.verify_tx(forged, CH, RO))

    def test_malformed(self):
        p = entries(V["batches"][1])[0]["payload"]
        self.assertIsNone(q.decode_tx(p[:-1]))
        self.assertIsNone(q.decode_tx(p + b"\x00"))
        self.assertIsNone(q.decode_tx(b"\x02" + p[1:]))
        self.assertIsNone(q.decode_tx(p[:1314] + b"\x03" + p[1315:]))
        self.assertIsNone(q.decode_deposit(b"QLDP" + bytes(39)))


class Execution(unittest.TestCase):
    def test_batches(self):
        led = q.Ledger()
        for i, b in enumerate(V["batches"]):
            root, ws, wroot = q.execute(CH, RO, led, entries(b))
            self.assertEqual(root.hex(), b["stateRoot"], f"state root of batch {i}")
            self.assertEqual(wroot.hex(), b["withdrawalsRoot"], f"withdrawals root of batch {i}")
            self.assertEqual([(w["index"], w["recipient"], w["amount"]) for w in ws],
                             [(w["index"], w["recipient"], w["amount"]) for w in b["withdrawals"]])
            for j, w in enumerate(b["withdrawals"]):
                path = q.withdrawal_proof(CH, RO, ws, j)
                self.assertEqual([p.hex() for p in path], w["proof"])
                self.assertTrue(q.verify_withdrawal_path(CH, RO, w["index"], w["recipient"], w["amount"], path, wroot))
                self.assertFalse(q.verify_withdrawal_path(CH, RO, w["index"], w["recipient"], w["amount"] + 1, path, wroot))

    def test_skipped_entries_do_not_move_the_root(self):
        led = q.Ledger()
        q.execute(CH, RO, led, entries(V["batches"][0]))
        before = led.root()
        root, ws, wroot = q.execute(CH, RO, led, entries(V["batches"][1])[1:6])  # forged, other chain, nonce, balance, empty
        self.assertEqual(root, before)
        self.assertEqual((ws, wroot), ([], b""))

    def test_reduced_root(self):
        r = bytes.fromhex(V["batches"][2]["withdrawalsRoot"])
        red = (int.from_bytes(r, "big") % q.BLS12_381_R).to_bytes(32, "big")
        self.assertTrue(q.withdrawals_root_matches(red, r, reduced=True))
        self.assertEqual(q.withdrawals_root_matches(red, r), red == r)


if __name__ == "__main__":
    unittest.main()

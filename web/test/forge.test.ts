import { describe, expect, it } from "vitest";
import type { ReceiptVerification, SettlementReceipt } from "@qorechain/rdk";
import { bytesToHex, encodeStatement, sha256, type EpochView, type SeenStatement, type Statement } from "@setoff/core";
import { failedChecks, flipByte, forgeStatement, receiptForgeries } from "../src/forge.ts";
import { anchorArgs, flipLastByte } from "../src/anchors.ts";

const receipt = {
  version: 2, chainId: "qorechain-diana", rollupId: "setoff-1", layerId: "setoff-1", batchIndex: 0, creator: "qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5",
  algorithm: "ML-DSA-87", stateRoot: "3b".repeat(32), layerHeight: 0, validatorSetHash: "", mainChainHeight: 10, anchoredAt: 1, pqcSignature: "ab".repeat(4627),
  batchStateRoot: "3b".repeat(32),
} as unknown as SettlementReceipt;

describe("receipt forgeries", () => {
  it("flips exactly one byte", () => {
    expect(flipByte("0x0000", 1)).toBe("0x0001");
    expect(flipByte("ff00", 0)).toBe("fe00");
    expect(() => flipByte("00", 2)).toThrow();
    expect(flipLastByte("0xabcd")).toBe("abcc");
  });

  it("builds five forgeries, each changing one field of the real receipt", () => {
    const f = receiptForgeries(receipt, "qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp");
    expect(f.map((x) => x.id)).toEqual(["root", "sig", "creator", "height", "chain"]);
    const diff = (r: SettlementReceipt) => (Object.keys(receipt) as (keyof SettlementReceipt)[]).filter((k) => r[k] !== receipt[k]);
    expect(f.map((x) => diff(x.receipt))).toEqual([["stateRoot"], ["pqcSignature"], ["creator"], ["layerHeight"], ["chainId"]]);
  });

  it("lists the failed checks", () => {
    const v = { valid: false, checks: { rollupLayerBinding: true, batchStateRoot: false, anchorOnChain: false, creatorAuthority: true, pqcSignature: true, chainBinding: true } } as unknown as ReceiptVerification;
    expect(failedChecks(v)).toEqual(["batchStateRoot", "anchorOnChain"]);
  });

  it("passes anchor fields to verifyAnchor as 0x-hex and integers", () => {
    const a = anchorArgs({ layerHeight: 3, stateRoot: "aa", validatorSetHash: "", transactionCount: 20, compressedStateProof: "", pqcSignature: "bb" });
    expect(a).toEqual([3n, "0xaa", "0x", 20n, "0x", "0xbb"]);
  });
});

describe("statement forgery", () => {
  const st: Statement = {
    chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 2n, settleBy: 9n, obligationsHash: new Uint8Array(32), count: 4,
    payments: [{ debtor: "qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue", creditor: "qor1rega5keerdjfqr7rguvf2e80nenp5k8m6ppp7f", amount: 5_000_000n }],
  };
  const hash = sha256(encodeStatement(st));
  const seen = { seq: 35n, statement: st, bytes: encodeStatement(st), hash, sig: new Uint8Array(), validSig: true } as SeenStatement;
  const v = {
    epoch: 2n, statements: [seen], agreed: seen, expected: { statement: st, bytes: seen.bytes, hash },
    cosigns: new Map([["qor1a", { seq: 36n, valid: true, statementHash: bytesToHex(hash), sig: new Uint8Array(), form: "court" }]]),
  } as unknown as EpochView;

  it("a one-QOR change gives a hash the obligations do not imply and nobody co-signed", () => {
    const f = forgeStatement(v)!;
    expect(f.forged.payments[0].amount).toBe(6_000_000n);
    expect(f.agreedHash).toBe(bytesToHex(hash));
    expect(f.forgedHash).not.toBe(f.agreedHash);
    expect(f.matchesObligations).toBe(false);
    expect(f.cosignatures).toBe(0);
  });

  it("returns nothing for an epoch without a statement", () => {
    expect(forgeStatement({ ...v, statements: [], agreed: undefined } as unknown as EpochView)).toBeUndefined();
  });
});

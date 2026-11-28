import { describe, expect, it } from "vitest";
import { claimsFrom, countdown, hashKey, qorOf, slashesFrom, weiToUqor, type CourtLog } from "../src/courtModel.ts";
import { evmKey } from "../src/net.ts";

const B = "0x971baba8f4fe400091475629ff4385d18786679c"; // member-b
const C = "0x1e51da5b391b64900fc347189564ef9e661a58fb"; // member-c
const log = (eventName: string, args: Record<string, unknown>, tx: string): CourtLog => ({ eventName, args, transactionHash: tx, blockNumber: 1n });

describe("court model", () => {
  it("maps EVM addresses to the qor1 address of the same 20 bytes", () => {
    expect(qorOf(B)).toBe("qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue");
    expect(qorOf(B.toUpperCase().replace("0X", "0x"))).toBe("qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue");
  });

  it("converts wei to uqor", () => {
    expect(weiToUqor(5_000_000_000_000_000_000n)).toBe(5_000_000n);
    expect(weiToUqor(1n)).toBe(0n);
  });

  it("formats countdowns", () => {
    expect(countdown(4200, 0)).toBe("1 h 10 min");
    expect(countdown(100, 25)).toBe("1 min 15 s");
    expect(countdown(10, 5)).toBe("5 s");
    expect(countdown(10, 20)).toBe("now");
  });

  it("follows each claim from opened to disproved or executed", () => {
    const base = { statementHash: "0xAB", epoch: 2n, debtor: B, creditor: C, amountWei: 5_000_000_000_000_000_000n };
    const logs = [
      log("ClaimOpened", { ...base, claimId: "0x01", index: 0, unlockAt: 5000n }, "0xopen1"),
      log("ClaimOpened", { ...base, claimId: "0x02", index: 1, unlockAt: 6000n }, "0xopen2"),
      log("ClaimOpened", { ...base, claimId: "0x03", index: 2, unlockAt: 7000n }, "0xopen3"),
      log("ClaimDisproved", { claimId: "0x02", batchIndex: 3n, by: B }, "0xdisprove"),
      log("ClaimExecuted", { claimId: "0x01", creditor: C, paidWei: 5_000_000_000_000_000_000n, shortfallWei: 0n }, "0xexec"),
    ];
    const rows = claimsFrom(logs, 4200, 6500);
    expect(rows.map((r) => r.claimId)).toEqual(["0x03", "0x02", "0x01"]);
    const [three, two, one] = rows;
    expect(one.status).toMatchObject({ kind: "executed", paidWei: 5_000_000_000_000_000_000n, tx: "0xexec" });
    expect(two.status).toMatchObject({ kind: "disproved", batchIndex: 3n, by: "qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue" });
    expect(three.status).toEqual({ kind: "open", unlocked: false });
    expect(three.openedAt).toBe(7000 - 4200);
    expect(one.debtor).toBe("qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue");
    expect(one.statementHash).toBe("0xab");
  });

  it("reads equivocation slashes", () => {
    const s = slashesFrom([log("EquivocationSlashed", { epoch: 2n, statementA: "0xAA", statementB: "0xBB", reporter: C, amount: 300n * 10n ** 18n }, "0xslash")]);
    expect(s).toEqual([{ epoch: 2n, statementA: "0xaa", statementB: "0xbb", reporter: "qor1rega5keerdjfqr7rguvf2e80nenp5k8m6ppp7f", amountWei: 300n * 10n ** 18n, tx: "0xslash" }]);
  });

  it("matches hashes with or without 0x and keys EVM calls deterministically", () => {
    expect(hashKey("0xABcd")).toBe("abcd");
    expect(hashKey(Uint8Array.of(0xab, 0xcd))).toBe("abcd");
    expect(evmKey("eth_call", [{ to: "0x1", data: "0x2" }, "latest"])).toBe('evm:eth_call:[{"to":"0x1","data":"0x2"},"latest"]');
  });
});

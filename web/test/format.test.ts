import { describe, expect, it } from "vitest";
import { bytesLabel, percent, qor, relative, shortAddr, shortHash, who } from "../src/format.ts";

describe("format", () => {
  it("prints uqor as QOR with trimmed decimals and grouping", () => {
    expect(qor(7_250_000n)).toBe("7.25");
    expect(qor(12_500_000)).toBe("12.5");
    expect(qor("10000000000")).toBe("10,000");
    expect(qor(1n)).toBe("0.000001");
    expect(qor(-500_000n)).toBe("−0.5");
    expect(qor(0)).toBe("0");
  });

  it("shortens hashes and addresses", () => {
    expect(shortHash("AE0574A622ABF41C22BFE6F56A0E9984EEE2C5ED8E86B3C51FE9978946DAA160")).toBe("AE0574…A160");
    expect(shortHash("0xabcdef")).toBe("abcdef");
    expect(shortAddr("qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts")).toBe("qor1hzlg8…q4ts");
  });

  it("names known accounts and deposits", () => {
    expect(who("qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5")).toBe("Operator");
    expect(who("deposit:qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts")).toBe("Deposit from Halden Pay");
    expect(who("qor1zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz")).toBe("qor1zzzzz…zzzz");
  });

  it("formats sizes, percentages and relative times", () => {
    expect(bytesLabel(900)).toBe("900 B");
    expect(bytesLabel(4850)).toBe("4.7 KB");
    expect(percent(7_250_000n, 39_500_000n)).toBe("18.4%");
    expect(percent(1n, 0n)).toBe("0%");
    const now = Date.parse("2026-11-28T15:10:00Z");
    expect(relative("2026-11-28T15:09:30Z", now)).toBe("30s ago");
    expect(relative("2026-11-28T14:10:00Z", now)).toBe("1 h ago");
  });
});

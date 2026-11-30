// Court v10's two claims of demo epoch 47 (evidence/court-v10.md), from the court's real logs: the false claim on
// member-f's paid payment 0 disproved by two watchtowers, and member-e's claim on member-d's unpaid payment 1 executed
// from member-d's margin and paid out by withdrawOwed. Then the same claims from the snapshot the static build ships.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEventLogs, type Log } from "viem";
import { clearingCourtAbi } from "../src/courtAbi.ts";
import { COURTS, courtLogs, readCourt } from "../src/court.ts";
import { claimCounts, claimsFrom, claimStage } from "../src/courtModel.ts";
import { setTransport } from "../src/net.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/court-v10-epoch-47-logs.json", import.meta.url), "utf8")) as { court: string; logs: Log[] };
const QOR = 10n ** 18n;
const MEMBER_D = "qor13w7z56ch37yple7qjmvxvcllapeu9xz5xhxj3p";
const MEMBER_E = "qor1yxt6drp8w8g92rgf4ejkuhwasxe2l0g5f2yjzm";
const MEMBER_F = "qor1tesrcgtpmf88qdc0eyexy7h8lagy37hgpxv079";
const STATEMENT = "0x81b4821feb2a02325e1eb8947ba9985207504b4474047ccbce2cadadf2c54ac8";
const TX = {
  falseClaim: "0xe0a4c095de65468d996b883fc098530fe03da132ed31f793446aad10296b0492",
  claim: "0x210c55df9e1e5a72758ba4443643f5b269d553ff790d5520dcc82aae80243e8e",
  disprove: "0x17b18cbc724aedb9e84abe00a97e5436b2059b4a7dd3fc49c78287784f686444",
  execute: "0x92e2f287d1e06880f4828c5352b67f1079e3c15f0c1f27070896460028d200b3",
  withdrawOwed: "0xe13b874bd0fa7aa33b5666f0f82e8f17521cd9fb611076aa22db6b841ad52c58",
};
const sec = (iso: string) => Date.parse(iso) / 1000;

/** The two rows as the page must show them, newest first. */
function expectEpoch47(rows: ReturnType<typeof claimsFrom>) {
  const [real, falseClaim] = rows;
  expect(rows).toHaveLength(2);
  expect(real).toMatchObject({
    claimId: "0x115772eb35a70f917ba0ff99cfaf1f6206bf634ff2c22c26f3f77a1ce4579984", statementHash: STATEMENT, epoch: 47n, index: 1,
    debtor: MEMBER_D, creditor: MEMBER_E, amountWei: (5n * QOR) / 2n, openTx: TX.claim, unlockAt: 1795979510, openedAt: sec("2026-11-29T18:01:50Z"),
  });
  expect(real.status).toMatchObject({
    kind: "executed", paidWei: (5n * QOR) / 2n, shortfallWei: 0n, tx: TX.execute, at: sec("2026-11-29T19:12:29Z"),
    payout: { amountWei: (5n * QOR) / 2n, tx: TX.withdrawOwed, at: sec("2026-11-29T19:12:39Z") },
  });
  expect(claimStage(real.status)).toBe("paid out");
  expect(falseClaim).toMatchObject({
    claimId: "0xecc5e3e71bffa394ea718df216e064825480df57848f32da5371da4957af3f06", statementHash: STATEMENT, epoch: 47n, index: 0,
    debtor: MEMBER_F, creditor: MEMBER_E, amountWei: (5n * QOR) / 4n, openTx: TX.falseClaim, unlockAt: 1795979485, openedAt: sec("2026-11-29T18:01:25Z"),
  });
  expect(falseClaim.status).toMatchObject({ kind: "disproved", batchIndex: 80n, tx: TX.disprove, at: sec("2026-11-29T19:00:13Z") });
  expect(claimCounts(rows)).toBe("0 open, 1 disproved, 1 paid out");
}

describe("court v10, epoch 47: the claims from the court's real logs", () => {
  const logs = courtLogs(parseEventLogs({ abi: clearingCourtAbi, logs: fixture.logs }));

  it("decodes the five events of the five transactions with the court's ABI", () => {
    expect(fixture.court).toBe(COURTS.find((c) => c.n === 10)!.address);
    expect(logs.map((l) => l.eventName)).toEqual(["ClaimOpened", "ClaimOpened", "ClaimDisproved", "ClaimExecuted", "OwedWithdrawn"]);
  });

  it("follows each claim to its outcome: disproved, executed then paid out", () => {
    expectEpoch47(claimsFrom(logs, 4200, sec("2026-11-29T20:00:00Z")));
  });

  it("does not depend on the order the node returns the logs in", () => {
    expectEpoch47(claimsFrom([...logs].reverse(), 4200, sec("2026-11-29T20:00:00Z")));
  });

  it("shows the executed claim as still owed before withdrawOwed, and both as open before their outcome", () => {
    const beforePayout = claimsFrom(logs.slice(0, 4), 4200, sec("2026-11-29T19:12:30Z"));
    expect(claimStage(beforePayout[0].status)).toBe("executed");
    expect(claimCounts(beforePayout)).toBe("0 open, 1 disproved, 1 executed, still owed");
    const opened = claimsFrom(logs.slice(0, 2), 4200, sec("2026-11-29T18:30:00Z"));
    expect(opened.map((r) => r.status)).toEqual([{ kind: "open", unlocked: false }, { kind: "open", unlocked: false }]);
  });
});

describe("court v10, epoch 47: the claims from the snapshot the static build ships", () => {
  const g = globalThis as unknown as { fetch: typeof fetch };
  const realFetch = g.fetch;
  afterEach(() => {
    g.fetch = realFetch;
    setTransport({ kind: "direct" });
  });

  it("reads both claims, the watchtower quorum and the margins from public/snapshot.json", async () => {
    const snapshot = readFileSync(new URL("../public/snapshot.json", import.meta.url), "utf8");
    g.fetch = vi.fn(async () => new Response(snapshot)) as typeof fetch;
    setTransport({ kind: "snapshot", url: "snapshot.json" });
    const live = COURTS.find((c) => c.n === 10)!;
    const state = await readCourt(live, sec("2026-11-29T20:00:00Z"));
    expectEpoch47(state.claims.filter((c) => c.epoch === 47n));
    expect(state.quorum).toBe(2);
    expect(state.watchtowers).toHaveLength(4);
    expect(state.members.find((m) => m.member === MEMBER_D)?.marginWei).toBe((35n * QOR) / 2n);
    expect(state.members.find((m) => m.member === MEMBER_E)?.owedWei).toBe(0n);
  });
});

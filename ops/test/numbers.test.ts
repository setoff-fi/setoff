import { test } from "node:test";
import assert from "node:assert/strict";
import { tradingMembers } from "../src/numbers-lib.ts";
import { PERSONA_LIST, TRADING } from "../src/personas.ts";

test("trading members per epoch: the most, and the latest count with the epoch its run started", () => {
  const t = tradingMembers([[42, 3], [43, 6], [44, 6], [45, 3], [50, 3], [51, 6], [52, 6]]);
  assert.deepEqual(t, { max: 6, maxEpochs: [43, 44, 51, 52], latest: 6, latestWord: "six", since: 51 });
  assert.equal(tradingMembers([[1, 3]]).since, 1);
});

test("the daemon's trading members are the six personas, within the netting proof's 8 member slots", () => {
  assert.deepEqual(TRADING, ["member-a", "member-b", "member-c", "member-d", "member-e", "member-f"]);
  assert.equal(new Set(PERSONA_LIST.map((p) => p.short)).size, PERSONA_LIST.length);
  assert.ok(TRADING.length <= 8);
});

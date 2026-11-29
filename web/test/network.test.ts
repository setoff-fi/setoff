import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeDeployData } from "viem";
import { createRdkClient } from "@qorechain/rdk";
import { ANCHOR_PROBE_ABI, ANCHOR_PROBE_BYTECODE } from "../src/anchorProbe.ts";
import {
  OUR_WATCHERS, anchorKey, anchorView, challengersToScan, mergeChallenges, networkHealth, probeCall, refusalReason, refusedFrom, rollupRow, upheldFrom,
  type NetRollup, type RawTx,
} from "../src/network.ts";
import { fleetFor, parseFleetAudit, parseFleetRaces, reexecuted, tables, verdictOf } from "../src/fleetEvidence.ts";
import { VerdictCache, createLimiter, isTransient } from "../src/throttle.ts";

const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const OTHER = "qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw";
const CI = "qor1604alu0kh9xe37yvay4cvmcx8q6xc0q4lhh6z5";

const upheldTx: RawTx = {
  txhash: "D29A5CCD", height: "10971280", code: 0, timestamp: "2026-11-29T13:22:20Z",
  events: [
    { type: "rdk_inbox_rolled_back", attributes: [{ key: "rollup_id", value: "setoff-1" }] },
    {
      type: "rdk_fraud_upheld",
      attributes: [
        { key: "rollup_id", value: "setoff-1" }, { key: "batch_index", value: "62" }, { key: "submitter", value: "qor1y7w5khdt75u8cfp5ahhy7aavhxem5u8gqed6wc" },
        { key: "challenger", value: OTHER }, { key: "slashed", value: "1000000000uqor" }, { key: "challenger_reward", value: "500000000uqor" },
      ],
    },
  ],
};

const refusedTx: RawTx = {
  txhash: "E3F80784", height: "10972251", code: 9, timestamp: "2026-11-29T13:46:04Z",
  raw_log: "failed to execute message; message index: 0: batch 65 is rejected: batch already finalized",
  tx: { body: { messages: [{ "@type": "/qorechain.rdk.v1.MsgChallengeBatch", challenger: CI, rollup_id: "setoff-1", batch_index: "65", proof: "" }] } },
};

const wrappedRefused: RawTx = {
  txhash: "AAAA", height: "10972300", code: 5, raw_log: "out of funds",
  tx: { body: { messages: [{ "@type": "/cosmos.authz.v1beta1.MsgExec", grantee: OTHER, msgs: [{ "@type": "/qorechain.rdk.v1.MsgChallengeBatch", challenger: OTHER, rollup_id: "vigil-1", batch_index: "3" }] }] } },
};

const otherFailed: RawTx = { txhash: "BBBB", height: "1", code: 11, tx: { body: { messages: [{ "@type": "/cosmos.bank.v1beta1.MsgSend" }] } } };

describe("challenges from chain events", () => {
  it("reads every rdk_fraud_upheld event with its challenger, slash and block", () => {
    const [c] = upheldFrom([upheldTx, refusedTx]);
    expect(c).toMatchObject({ rollup: "setoff-1", batch: 62, challenger: OTHER, outcome: "upheld", height: 10971280, slashed: "1000000000", reward: "500000000", ours: false });
    expect(upheldFrom([refusedTx])).toEqual([]);
  });

  it("reads refused challenges from failed transactions, also inside MsgExec, and drops other failures", () => {
    const r = refusedFrom([refusedTx, wrappedRefused, otherFailed, upheldTx]);
    expect(r.map((c) => [c.rollup, c.batch, c.challenger, c.ours])).toEqual([
      ["setoff-1", 65, CI, true],
      ["vigil-1", 3, OTHER, false],
    ]);
    expect(r[0].reason).toBe("batch 65 is rejected: batch already finalized");
    expect(refusalReason(undefined)).toBe("refused");
  });

  it("merges lists oldest first without duplicates", () => {
    const up = upheldFrom([upheldTx]);
    const ref = refusedFrom([refusedTx]);
    const m = mergeChallenges(ref, up, up, ref);
    expect(m.map((c) => c.height)).toEqual([10971280, 10972251]);
  });

  it("scans our watchers and every account with an upheld challenge", () => {
    const s = challengersToScan(upheldFrom([upheldTx]));
    expect(s).toContain(OTHER);
    expect(s).toContain(CI);
    expect(new Set(s).size).toBe(s.length);
  });

  it("knows our watchers from the deployments file: the watchtowers, watchtower-ci, the fleet keys and the test watchers", () => {
    expect(OUR_WATCHERS.map((w) => w.address)).toContain(CI);
    expect(OUR_WATCHERS.find((w) => w.address === CI)?.label).toBe("watchtower-ci");
    expect(OUR_WATCHERS.length).toBe(5 + dep.fleetWatchers.length + dep.watchtowerBond.teamTestWatchers.length);
    expect(OUR_WATCHERS.find((w) => w.address === dep.fleetWatchers[0].address)?.label).toBe("watchtower-fleet");
    expect(OUR_WATCHERS.some((w) => w.address === OTHER)).toBe(false);
  });
});

describe("rollups and health", () => {
  it("takes execution_vm over vm_type", () => {
    expect(rollupRow({ rollup_id: "a", creator: "qor1x", vm_type: "custom", execution_vm: "qledger-v1" }).vm).toBe("qledger-v1");
    expect(rollupRow({ rollup_id: "b", creator: "qor1x", vm_type: "custom", execution_vm: "" }).vm).toBe("custom");
  });

  it("sums the network: rollups by VM, batches, anchor verdicts, frauds caught and by whom", () => {
    const rollups: NetRollup[] = [
      { ...rollupRow({ rollup_id: "setoff-1", creator: "qor1a", execution_vm: "qledger-v1", status: "active" }), batches: 70, anchors: { count: 69, checks: [{ height: 69, stateRoot: "aa", verdict: "valid" }, { height: 68, stateRoot: "bb", verdict: "valid" }] } },
      { ...rollupRow({ rollup_id: "cloister-dev-1", creator: "qor1b", vm_type: "custom", status: "stopped" }), batches: 2, anchors: { count: 2, checks: [{ height: 1, stateRoot: "cc", verdict: "unverifiable" }, { height: 0, stateRoot: "dd" }] } },
    ];
    const challenges = mergeChallenges(upheldFrom([upheldTx]), refusedFrom([refusedTx, wrappedRefused]));
    const h = networkHealth({ rollups, challenges });
    expect(h).toMatchObject({ rollups: 2, active: 1, batches: 72, anchors: 71, anchorsChecked: 3, anchorsValid: 2, upheld: 1, refused: 2, rollupsWithFraud: 1, oursUpheld: 0 });
    expect(h.byVm).toEqual([{ vm: "qledger-v1", n: 1 }, { vm: "custom", n: 1 }]);
    expect(h.catchers[0]).toMatchObject({ address: OTHER, upheld: 1, refused: 1, rollups: ["setoff-1", "vigil-1"], ours: false });
    expect(h.catchers[1]).toMatchObject({ address: CI, upheld: 0, refused: 1, ours: true, label: "watchtower-ci" });
  });
});

describe("the anchor probe call", () => {
  const anchor = {
    layerId: "vigil-1", layerHeight: 36, stateRoot: "ab".repeat(32), validatorSetHash: "", mainChainHeight: 1, anchoredAt: 1,
    pqcSignature: "cd".repeat(4627), transactionCount: 3, compressedStateProof: "",
  };

  it("is AnchorProbe's creation code with this rollup's id, creator and anchor fields as constructor arguments", () => {
    const data = probeCall({ layerId: "vigil-1", creator: "qor1ratyegj6gxuvdaqjzh7f7x2ufs5f5rgmpu79vw" }, anchor);
    expect(data.startsWith(ANCHOR_PROBE_BYTECODE)).toBe(true);
    const { args } = decodeDeployData({ abi: ANCHOR_PROBE_ABI, bytecode: ANCHOR_PROBE_BYTECODE, data });
    expect(args?.[0]).toBe("qorechain-diana");
    expect(args?.[1]).toBe("vigil-1");
    expect(String(args?.[2]).toLowerCase()).toMatch(/^0x[0-9a-f]{40}$/);
    expect(args?.[3]).toBe(36n);
    expect(args?.[4]).toBe(`0x${"ab".repeat(32)}`);
    expect(args?.[6]).toBe(3n);
    expect((args?.[8] as string).length).toBe(2 + 4627 * 2);
  });

  it("maps the REST's anchors (base64 bytes) exactly as the RDK does", async () => {
    const body = JSON.parse(readFileSync(new URL("./fixtures/anchors-setoff-1.json", import.meta.url), "utf8"));
    const client = createRdkClient({ endpoints: { rest: "http://x" }, fetch: async () => ({ ok: true, status: 200, statusText: "OK", json: async () => body }) });
    const theirs = await client.rest.getAnchors("setoff-1");
    expect(body.anchors.map(anchorView)).toEqual(theirs);
    expect(theirs[0].pqcSignature.length).toBeGreaterThan(9000);
  });

  it("keys a verdict by creator, rollup, height, state root and signature", () => {
    const r = { layerId: "vigil-1", creator: OTHER };
    expect(anchorKey(r, anchor)).toBe(`${OTHER}|vigil-1|36|${"ab".repeat(32)}|${"cd".repeat(32)}`);
    expect(anchorKey(r, { ...anchor, stateRoot: "00" })).not.toBe(anchorKey(r, anchor));
    expect(anchorKey({ ...r, creator: CI }, anchor)).not.toBe(anchorKey(r, anchor));
  });
});

describe("the polite queue", () => {
  function clock() {
    let t = 0;
    const starts: number[] = [];
    return {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      starts,
      mark: () => starts.push(t),
    };
  }

  it("starts at most perSecond calls a second, in order", async () => {
    const c = clock();
    const q = createLimiter({ perSecond: 2, now: c.now, sleep: c.sleep });
    await Promise.all(Array.from({ length: 5 }, (_, i) => q(async () => (c.mark(), i))));
    expect(c.starts).toEqual([0, 500, 1000, 1500, 2000]);
  });

  it("retries a 429 with exponential back-off, and gives up on a revert at once", async () => {
    const c = clock();
    const q = createLimiter({ perSecond: 2, now: c.now, sleep: c.sleep, backoffMs: 1000 });
    let n = 0;
    const v = await q(async () => {
      c.mark();
      if (++n < 3) throw new Error("EVM RPC answered 429");
      return "ok";
    });
    expect(v).toBe("ok");
    expect(c.starts).toEqual([0, 1000, 3000]);
    let m = 0;
    await expect(q(async () => (m++, Promise.reject(new Error("execution reverted"))))).rejects.toThrow("execution reverted");
    expect(m).toBe(1);
  });

  it("stops after the retry budget", async () => {
    const c = clock();
    const q = createLimiter({ perSecond: 10, now: c.now, sleep: c.sleep, retries: 2, backoffMs: 10 });
    let n = 0;
    await expect(q(async () => (n++, Promise.reject(new Error("REST answered 503"))))).rejects.toThrow("503");
    expect(n).toBe(3);
  });

  it("tells transient failures from answers", () => {
    expect(isTransient(new Error("EVM RPC answered 429"))).toBe(true);
    expect(isTransient(new Error("fetch failed"))).toBe(true);
    expect(isTransient(new Error("execution reverted: KeyChanged"))).toBe(false);
  });

  it("caches verdicts in memory without a storage", () => {
    const v = new VerdictCache<string>();
    v.set("a", "valid");
    expect(v.get("a")).toBe("valid");
    expect(v.has("b")).toBe(false);
  });
});

describe("fleet evidence", () => {
  const audit = parseFleetAudit(readFileSync(new URL("../../evidence/fleet-audit.md", import.meta.url), "utf8"));

  it("reads the fleet audit: time, total and one row per rollup", () => {
    // The audit is re-run as the fleet grows: check the shape, not one run's numbers.
    expect(audit.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z$/);
    expect(audit.total).toBe(audit.reproduced);
    expect(audit.rows.length).toBeGreaterThan(10);
    const w = audit.rows.find((r) => r.rollup === "wicketgate-pay")!;
    expect(w.reproduced).toBe(w.batches);
    expect(audit.rows.reduce((s, r) => s + r.reproduced, 0)).toBe(audit.reproduced);
  });

  const races = `# Fleet races

| Rollup | Batch | Block | Our verdict | Winner | ms |
|---|---|---|---|---|---|
| \`vigil-1\` | 37 | 10,980,001 | honest, reproduced | | 120 |
| \`setoff-1\` | 70 | 10,980,050 | **wrong**: forged state root | \`qor1604alu0kh9xe37yvay4cvmcx8q6xc0q4lhh6z5\` | 282 |
| \`setoff-1\` | n/a | | | | |

Not a table row.
`;

  it("reads a races table by its headers, whatever the column order", () => {
    const r = parseFleetRaces(races);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ rollup: "vigil-1", batch: 37, verdict: "honest", height: 10980001, ms: 120 });
    expect(r[1]).toMatchObject({ rollup: "setoff-1", batch: 70, verdict: "wrong", winner: CI, ms: 282 });
    expect(fleetFor("setoff-1", audit, r).races).toHaveLength(1);
    expect(fleetFor("setoff-1", audit, r).audit?.rollup).toBe("setoff-1");
    expect(reexecuted(audit, r)).toBe((audit.reproduced ?? 0) + 2);
    expect(parseFleetRaces("no tables here")).toEqual([]);
  });

  it("finds tables and verdict words", () => {
    expect(tables("| a | b |\n|---|---|\n| 1 | 2 |\n")).toEqual([{ head: ["a", "b"], rows: [["1", "2"]] }]);
    expect(verdictOf("fraud caught")).toBe("wrong");
    expect(verdictOf("state root matches")).toBe("honest");
    expect(verdictOf("skipped")).toBe("unknown");
  });
});

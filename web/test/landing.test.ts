import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CYCLE_MS, DRILL_EPOCH, PHASES, VERIFIERS, epochRanges, friRows, gasLabel, phaseAt, provenEpochs, provenHead, recordedStrip, unproven, withCounted, type ProofRecord, type ProvenLog } from "../src/landing.ts";

const deployments = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));

const log = (epoch: number, block: number, tx = `0x${String(epoch).padStart(64, "0")}`): ProvenLog => ({
  args: { epoch: BigInt(epoch), statementHash: `0x${"ab".repeat(32)}`, count: 6 }, transactionHash: tx, blockNumber: BigInt(block),
});

describe("the landing's proven epochs", () => {
  it("lists settled epochs newest first, once each, without drills", () => {
    const rows = provenEpochs([
      { verifier: 1, log: log(19, 100) },
      { verifier: 1, log: log(25, 300) },
      { verifier: 1, log: log(20, 200) },
      { verifier: 2, log: log(29, 900) },
      { verifier: 2, log: log(DRILL_EPOCH, 950) },
      { verifier: 1, log: log(25, 320, "0xlater") },
    ]);
    expect(rows.map((r) => r.epoch)).toEqual([29, 25, 20, 19]);
    expect(rows.find((r) => r.epoch === 25)?.tx).toBe("0xlater");
    expect(rows[0].verifier).toBe(2);
  });

  it("skips logs without a transaction or a block", () => {
    expect(provenEpochs([{ verifier: 1, log: { args: { epoch: 3n }, transactionHash: null, blockNumber: 1n } }])).toEqual([]);
    expect(provenEpochs([{ verifier: 1, log: { args: {}, transactionHash: "0x1", blockNumber: 1n } }])).toEqual([]);
  });

  it("reads every verifier named in the deployment record, with its parameters", () => {
    const keys = Object.keys(deployments).filter((k) => /^nettingVerifier(V\d+)?$/.test(k));
    expect(new Set(VERIFIERS.map((v) => v.address))).toEqual(new Set(keys.map((k) => deployments[k].address.toLowerCase())));
    expect(VERIFIERS.length).toBe(keys.length);
    expect(VERIFIERS.map((v) => v.version)).toEqual([...VERIFIERS.map((v) => v.version)].sort((a, b) => a - b));
    for (const k of keys.filter((x) => x !== "nettingVerifier")) {
      const v = VERIFIERS.find((x) => x.address === deployments[k].address.toLowerCase())!;
      // The key names the verifier; starkParams.version the proof format (V7 verifies V6's proof, split over transactions).
      expect(v.version).toBe(Number(k.slice("nettingVerifierV".length)));
      expect(deployments[k].starkParams.version).toBe(deployments[k].starkParams.split ? 6 : v.version);
      expect(v.queries).toBe(deployments[k].starkParams.queries);
      expect(v.fromBlock).toBe(BigInt(deployments[k].block));
    }
  });

  it("falls back on the newest committed proof record", () => {
    const records = readdirSync(new URL("../../evidence/stark/", import.meta.url))
      .filter((f) => /^onchain-epoch-\d+\.json$/.test(f))
      .map((f) => JSON.parse(readFileSync(new URL(`../../evidence/stark/${f}`, import.meta.url), "utf8")) as ProofRecord & { verifierVersion?: number });
    const newest = records.reduce((a, b) => (b.epoch > a.epoch ? b : a));
    const s = recordedStrip(records);
    expect(s.latest.epoch).toBe(newest.epoch);
    expect(s.latest.tx).toBe(newest.verifyTx);
    expect(s.latest.count).toBe(newest.count);
    expect(s.latest.verifier).toBe(VERIFIERS.find((v) => v.address === newest.verifier.toLowerCase())!.version);
    expect(s.source).toBe("record");
    expect(s.epochsProven).toBe(records.length);
    expect(s.proven).toEqual(records.map((r) => r.epoch).sort((a, b) => a - b));
    expect(recordedStrip(records, [37, 19, 39, 19]).proven).toEqual([19, 37, 39]);
  });

  it("names the epochs that are not proven", () => {
    const proven = [19, 20, 24, 25, 26, 27, 28, 29, 31, 33, 34, 35, 36, 37, 39, 40];
    expect(unproven(proven)).toEqual({ before: 19, gaps: [21, 22, 23, 30, 32, 38] });
    expect(epochRanges(unproven(proven).gaps)).toBe("21–23, 30, 32, 38");
    expect(epochRanges([1, 2, 3, 5])).toBe("1–3, 5");
    expect(unproven([])).toEqual({ before: 0, gaps: [] });
  });

  it("never shows fewer proven epochs than docs:numbers counted, as N of the epochs opened", () => {
    const numbers = JSON.parse(readFileSync(new URL("../../docs/numbers.json", import.meta.url), "utf8"));
    const counted: number[] = numbers.chain.netting.epochs;
    const stale = { latest: { epoch: 45, tx: "0x", gas: 1n, block: 1n, verifier: 5, count: 6 }, epochsProven: 2, proven: [19, 45], source: "chain" as const };
    const s = withCounted(stale, counted);
    const settled = [...new Set(counted.filter((e) => e < DRILL_EPOCH))];
    expect(s.epochsProven).toBe(new Set([...settled, 19, 45]).size);
    expect(provenHead(s.proven, numbers.chain.epochs.total)).toBe(`${s.epochsProven} of ${numbers.chain.epochs.total} epochs so far, up to epoch ${Math.max(...s.proven)}`);
    expect(provenHead([19, 20, 50], 49)).toBe("3 of 50 epochs so far, up to epoch 50");
  });
  it("labels gas", () => {
    expect(gasLabel(13_000_000n)).toBe("13.0M");
    expect(gasLabel(572_122n)).toBe("572,122");
  });
});

describe("the hero sequence", () => {
  it("walks the four phases in order and loops", () => {
    expect(phaseAt(0)).toBe(0);
    expect(phaseAt(PHASES[0])).toBe(1);
    expect(phaseAt(PHASES[0] + PHASES[1])).toBe(2);
    expect(phaseAt(CYCLE_MS - 1)).toBe(3);
    expect(phaseAt(CYCLE_MS)).toBe(0);
    expect(phaseAt(-1)).toBe(3);
  });

  it("folds FRI layers by halves to the remainder", () => {
    expect(friRows()).toEqual([32, 16, 8, 4, 2, 1]);
    expect(friRows(8, 2)).toEqual([8, 4, 2]);
  });
});

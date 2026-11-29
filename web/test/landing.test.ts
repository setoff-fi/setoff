import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CYCLE_MS, DRILL_EPOCH, PHASES, RECORDED, VERIFIERS, COURT_V7, friRows, gasLabel, phaseAt, provenEpochs, type ProvenLog } from "../src/landing.ts";

const deployments = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const epoch29 = JSON.parse(readFileSync(new URL("../../evidence/stark/onchain-epoch-29.json", import.meta.url), "utf8"));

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

  it("reads the verifiers and court v7 named in the deployment record", () => {
    expect(VERIFIERS[0].address).toBe(deployments.nettingVerifier.address.toLowerCase());
    expect(VERIFIERS[1].address).toBe(deployments.nettingVerifierV2.address.toLowerCase());
    expect(VERIFIERS[1].fromBlock).toBe(BigInt(deployments.nettingVerifierV2.block));
    expect(COURT_V7).toBe(deployments.clearingCourtV7.address.toLowerCase());
  });

  it("falls back on epoch 29's recorded proof", () => {
    expect(RECORDED.latest.epoch).toBe(epoch29.epoch);
    expect(RECORDED.latest.count).toBe(epoch29.count);
    expect(epoch29.verifier).toBe(VERIFIERS[1].address);
    expect(RECORDED.source).toBe("record");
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

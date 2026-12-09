// The app once deployments/qorechain-diana.json lists NettingVerifierV7 and court v12 as live (V6's proof verified over
// several transactions under the chain's gas cap): runs the V7 code paths against the real file plus hypothetical V7
// entries (addresses and epochs made up); NettingVerifierV6 and court v11 stay as earlier ones.
import { describe, expect, it, vi } from "vitest";

const V7 = "0x7777777777777777777777777777777777777777";
const V12 = "0x1212121212121212121212121212121212121212";

vi.mock("../../deployments/qorechain-diana.json", async (importOriginal) => {
  const real = ((await importOriginal()) as { default: Record<string, unknown> }).default;
  return {
    default: {
      ...real,
      clearingCourt: V12,
      nettingVerifierV7: {
        address: V7, block: 12_000_000, court: V12,
        starkParams: { version: 6, split: true, queries: 120, grindingBits: 26, members: 8, slots: 64, proofWords: 31030, friLayers: 10, saltedLeaves: true, distinctQueries: true, deploymentInSeed: true },
        security: { overall: { classical: 128, quantumHeuristic: 85 } },
      },
      clearingCourtV12: { address: V12, block: 12_000_001, firstEpoch: 113, nettingVerifier: V7 },
    },
  };
});

describe("with NettingVerifierV7 and court v12 live", () => {
  it("reads V7 as the live verifier, with cosign6 and hidden debtors", async () => {
    const d = await import("../src/deployment.ts");
    expect(d.LIVE_COURT.name).toBe("v12");
    expect(d.LIVE_VERIFIER).toMatchObject({ version: 7, name: "NettingVerifierV7", cosign: "cosign6", hidesDebtors: true });
    expect(d.LIVE_HIDES_DEBTORS).toBe(true);
    expect(d.cosignFormOf(7)).toBe("cosign6");
    expect(d.courtOfEpoch(113)?.name).toBe("v12");
    expect(d.courtOfEpoch(112)?.name).toBe("v11");
    // the debtors stay hidden from court v11's first epoch on
    expect(d.DEBTORS_HIDDEN_FROM).toBe(d.DEPLOYED_COURTS.find((c) => c.name === "v11")!.firstEpoch);
  });
  it("lists V7 among the verifiers the Proofs page reads, with v6's proof length, and keeps V6", async () => {
    const { VERIFIERS } = await import("../src/stark-chain.ts");
    expect(VERIFIERS.find((v) => v.version === 7)).toMatchObject({ address: V7, proofWords: 31030, queries: 120 });
    expect(VERIFIERS.find((v) => v.version === 6)?.proofWords).toBe(31030);
  });
  it("reads V7's NettingProven events with C1 on the landing strip", async () => {
    const { VERIFIERS } = await import("../src/landing.ts");
    expect(VERIFIERS.find((v) => v.version === 7)).toMatchObject({ address: V7, courtName: "v12" });
  });
});

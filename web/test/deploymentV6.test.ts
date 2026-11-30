// The app once deployments/qorechain-diana.json lists NettingVerifierV6 and court v11 as live: the V6 code paths stay
// dormant until then, so this runs them against the real file plus hypothetical V6 entries (addresses and epochs made up).
import { describe, expect, it, vi } from "vitest";

const V6 = "0x6666666666666666666666666666666666666666";
const V11 = "0x1111111111111111111111111111111111111111";

vi.mock("../../deployments/qorechain-diana.json", async (importOriginal) => {
  const real = ((await importOriginal()) as { default: Record<string, unknown> }).default;
  return {
    default: {
      ...real,
      clearingCourt: V11,
      nettingVerifierV6: {
        address: V6, block: 11_000_000, court: V11,
        starkParams: { version: 6, queries: 120, grindingBits: 26, members: 8, slots: 64, proofWords: 31030, friLayers: 10, saltedLeaves: true, distinctQueries: true, deploymentInSeed: true },
        security: { overall: { classical: 128, quantumHeuristic: 85 } },
      },
      clearingCourtV11: { address: V11, block: 11_000_001, firstEpoch: 60, nettingVerifier: V6 },
    },
  };
});

describe("with NettingVerifierV6 and court v11 live", () => {
  it("reads V6 as the live verifier, with cosign6 and hidden debtors", async () => {
    const d = await import("../src/deployment.ts");
    expect(d.LIVE_COURT.name).toBe("v11");
    expect(d.LIVE_VERIFIER).toMatchObject({ version: 6, name: "NettingVerifierV6", cosign: "cosign6", hidesDebtors: true });
    expect(d.LIVE_HIDES_DEBTORS).toBe(true);
    expect(d.cosignFormOf(6)).toBe("cosign6");
    expect(d.verifierFacts(d.LIVE_VERIFIER!)).toContain("debtors not revealed");
  });
  it("says which epochs' proofs named each debtor: from court v10's first epoch to the one before court v11's", async () => {
    const d = await import("../src/deployment.ts");
    const v10 = d.DEPLOYED_COURTS.find((c) => c.name === "v10")!;
    expect(d.DEBTORS_PUBLIC).toEqual({ from: v10.firstEpoch, until: 59 });
    expect(d.DEBTORS_HIDDEN_FROM).toBe(60);
    expect(d.debtorsPublicPhrase()).toBe(`each obligation's debtor in epochs ${v10.firstEpoch}–59 (from epoch 60 the netting proofs reveal none; each debtor posts its own sealed obligation, so the inbox still shows who posted and how many)`);
    expect(d.courtOfEpoch(60)?.name).toBe("v11");
    expect(d.courtOfEpoch(59)?.name).toBe("v10");
  });
  it("lists V6 among the verifiers the Proofs page reads, with its proof length", async () => {
    const { VERIFIERS } = await import("../src/stark-chain.ts");
    expect(VERIFIERS.find((v) => v.version === 6)).toMatchObject({ address: V6, proofWords: 31030, queries: 120 });
  });
});

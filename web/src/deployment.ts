// The deployment the app reads, from deployments/qorechain-diana.json (the source of truth): which ClearingCourt is live
// (`clearingCourt`), every court that came before it (`clearingCourtV<n>`), and every NettingVerifier (`nettingVerifier`,
// `nettingVerifierV<n>`) with its STARK parameters and the court it serves. Nothing here names a "latest" version: a new
// court or verifier in the deployments file shows up in the app as the live one.
import dep from "../../deployments/qorechain-diana.json";

type Raw = Record<string, unknown>;
const D = dep as unknown as Raw;
const lc = (a: string) => a.toLowerCase();
const num = (x: unknown): number | undefined => (typeof x === "number" ? x : typeof x === "string" && /^\d+$/.test(x) ? Number(x) : undefined);

/**
 * Deployment blocks of the contracts whose entry predates the `block` field (read from their deploy receipts): logs are
 * read from here.
 */
const HISTORY_BLOCKS: Record<string, number> = {
  "0xa0d0254976df3a71cd7b169b0719b157826b6366": 10_916_509, // court v2
  "0x1b7aad7641a6417006fb50d74eddaf2978726bc1": 10_920_456, // court v3
  "0xced7212d62f89582f2c13c8cc0c0c8c0eb19a5ab": 10_921_212, // court v4
  "0x9f4ab698bc49af261aec930a070ab687a6d5d535": 10_927_535, // court v5
  "0x49e3f5bddb228d510a94b7311426dc5302b9d4b1": 10_937_400, // NettingVerifier (v1)
  "0x3582b8de9ce389acc473266abbe631aba590f99f": 10_961_400, // ProofProbe (v1)
};

/** NettingVerifier v1's STARK parameters (its entry predates `starkParams`; core's PARAMS_V1). */
const V1_PARAMS = { queries: 36, grindingBits: 22, members: 4, slots: 16 };

export type CosignForm = "cosign2" | "cosign3" | "cosign6";

/** NettingVerifierV6 and later: the STARK has no per-slot debtor input (docs/V6-DESIGN.md). */
export const hidesDebtorsOf = (version: number): boolean => version >= 6;

export interface DeployedVerifier {
  version: number;
  /** "NettingVerifier" for v1, "NettingVerifierV<n>" after. */
  name: string;
  address: string;
  block: number;
  court?: string;
  imageId?: string;
  queries: number;
  grindingBits: number;
  /** Trading-member slots of the AIR (and of the co-signature). */
  members: number;
  /** Obligation slots of the AIR. */
  slots: number;
  saltedLeaves: boolean;
  distinctQueries: boolean;
  /** The chain id and the verifier's address are in the Fiat-Shamir seed: a proof is for this deployment only. */
  deploymentInSeed: boolean;
  /** The members' co-signature form the verifier checks: none (v1), cosign2 (four slots), cosign3 (eight slots), cosign6 (v6). */
  cosign?: CosignForm;
  /** v6 and later: no obligation slot's debtor is a public input; each member co-signs its salted debt-set root instead. */
  hidesDebtors: boolean;
  security?: {
    proven?: number; qromProven?: number; capped?: { proven?: number; qromProven?: number };
    /** The verifier's figures with every term (the binding of C included): classical, and the quantum heuristic. */
    overall?: { classical?: number; quantumHeuristic?: number };
  };
  note?: string;
}

export interface DeployedCourt {
  /** The court's version number (`clearingCourtV<n>`). */
  n: number;
  /** "v9" */
  name: string;
  address: string;
  block?: number;
  firstEpoch?: number;
  lastEpoch?: number;
  nettingVerifier?: string;
  watchtowers?: string[];
  quorum?: number;
  note?: string;
  live: boolean;
}

const verifierKeys = Object.keys(D).filter((k) => /^nettingVerifier(V\d+)?$/.test(k));
export const DEPLOYED_VERIFIERS: DeployedVerifier[] = verifierKeys
  .map((k): DeployedVerifier => {
    const v = D[k] as Raw;
    const version = k === "nettingVerifier" ? 1 : Number(k.slice("nettingVerifierV".length));
    const p = (v.starkParams ?? {}) as Raw;
    const address = lc(String(v.address));
    const members = num(p.members) ?? (version === 1 ? V1_PARAMS.members : 4);
    return {
      version,
      name: version === 1 ? "NettingVerifier" : `NettingVerifierV${version}`,
      address,
      block: num(v.block) ?? HISTORY_BLOCKS[address] ?? 0,
      court: typeof v.court === "string" ? lc(v.court) : undefined,
      imageId: typeof v.imageId === "string" ? lc(v.imageId) : undefined,
      queries: num(p.queries) ?? V1_PARAMS.queries,
      grindingBits: num(p.grindingBits) ?? V1_PARAMS.grindingBits,
      members,
      slots: num(p.slots) ?? (version === 1 ? V1_PARAMS.slots : 16),
      saltedLeaves: p.saltedLeaves === true,
      distinctQueries: p.distinctQueries === true,
      deploymentInSeed: p.deploymentInSeed === true,
      cosign: version === 1 ? undefined : version >= 6 ? "cosign6" : members > 4 ? "cosign3" : "cosign2",
      hidesDebtors: hidesDebtorsOf(version),
      security: v.security as DeployedVerifier["security"],
      note: typeof v.note === "string" ? v.note : undefined,
    };
  })
  .sort((a, b) => a.version - b.version);

export const LIVE_COURT_ADDRESS = lc(String(D.clearingCourt));

const courtKeys = Object.keys(D).filter((k) => /^clearingCourtV\d+$/.test(k));
/** Every court of the deployment, newest first; exactly one is live (`clearingCourt`). */
export const DEPLOYED_COURTS: DeployedCourt[] = courtKeys
  .map((k): DeployedCourt => {
    const c = D[k] as Raw;
    const n = Number(k.slice("clearingCourtV".length));
    const address = lc(String(c.address));
    const verifier = typeof c.nettingVerifier === "string" ? lc(c.nettingVerifier) : DEPLOYED_VERIFIERS.find((v) => v.court === address)?.address;
    return {
      n, name: `v${n}`, address,
      block: num(c.block) ?? HISTORY_BLOCKS[address],
      firstEpoch: num(c.firstEpoch), lastEpoch: num(c.lastEpoch),
      nettingVerifier: verifier,
      watchtowers: Array.isArray(c.watchtowers) ? (c.watchtowers as string[]) : undefined,
      quorum: num(c.quorum),
      note: typeof c.note === "string" ? c.note : undefined,
      live: address === LIVE_COURT_ADDRESS,
    };
  })
  .sort((a, b) => b.n - a.n);

const liveCourt = DEPLOYED_COURTS.find((c) => c.live);
if (!liveCourt) throw new Error(`deployments: clearingCourt ${LIVE_COURT_ADDRESS} is none of the clearingCourtV<n> entries`);
export const LIVE_COURT: DeployedCourt = liveCourt;

/** The courts before the live one, newest first. */
export const EARLIER_DEPLOYED_COURTS = DEPLOYED_COURTS.filter((c) => !c.live);

/** The verifier the live court reads. */
export const LIVE_VERIFIER: DeployedVerifier | undefined = DEPLOYED_VERIFIERS.find((v) => v.address === LIVE_COURT.nettingVerifier || v.court === LIVE_COURT.address);

export const verifierByVersion = (version: number) => DEPLOYED_VERIFIERS.find((v) => v.version === version);
export const verifierByAddress = (address: string) => DEPLOYED_VERIFIERS.find((v) => v.address === lc(address));
export const courtByAddress = (address: string) => DEPLOYED_COURTS.find((c) => c.address === lc(address));
/** "court v9", or a shortened address for a court the deployments file does not list. */
export const courtLabel = (address: string) => {
  const c = courtByAddress(address);
  return c ? `court ${c.name}` : `court ${address.slice(0, 10)}…`;
};

/** The court that settles `epoch`: the one with the highest firstEpoch at or below it (courts v5 and later name one). */
export function courtOfEpoch(epoch: number): DeployedCourt | undefined {
  return DEPLOYED_COURTS.filter((c) => c.firstEpoch !== undefined && c.firstEpoch <= epoch).sort((a, b) => b.firstEpoch! - a.firstEpoch!)[0];
}

/** ProofProbe deployments (`proofProbe`, `proofProbeV<n>`): a verifier's refusals of submitted proofs, as events. */
export const DEPLOYED_PROBES: { address: string; verifier: string; block: number }[] = Object.keys(D)
  .filter((k) => /^proofProbe(V\d+)?$/.test(k))
  .map((k) => {
    const p = D[k] as Raw;
    const address = lc(String(p.address));
    return { address, verifier: lc(String(p.verifier)), block: num(p.block) ?? HISTORY_BLOCKS[address] ?? 0 };
  });

/** NettingGate (`nettingGate`): the proof check in front of court v5 before courts required the proof themselves. */
export const NETTING_GATE: { address: string; court?: string } | undefined = D.nettingGate
  ? { address: lc(String((D.nettingGate as Raw).address)), court: typeof (D.nettingGate as Raw).court === "string" ? lc((D.nettingGate as Raw).court as string) : undefined }
  : undefined;

/** The co-signature form a verifier checks, by its version: none for v1, cosign2 for four slots, cosign3 for eight, cosign6 for v6. */
export const cosignFormOf = (version: number): CosignForm | undefined =>
  verifierByVersion(version)?.cosign ?? (version >= 6 ? "cosign6" : version >= 3 ? "cosign3" : version === 2 ? "cosign2" : undefined);

/** The first epoch settled by a court that reads a verifier of `version` or later (its `firstEpoch`), if one is deployed. */
function firstEpochFromVersion(version: number): number | undefined {
  const epochs = DEPLOYED_COURTS.filter((c) => c.firstEpoch !== undefined && c.nettingVerifier && (verifierByAddress(c.nettingVerifier)?.version ?? 0) >= version).map((c) => c.firstEpoch!);
  return epochs.length ? Math.min(...epochs) : undefined;
}

/**
 * Which epochs' netting proofs name each obligation's debtor: from the first court reading NettingVerifierV5 (its STARK
 * exposes every slot's debtor, so the chain checks each debtor's signature) to the epoch before the first court reading
 * NettingVerifierV6 or later (no per-slot debtor; each member co-signs its own salted debt-set root).
 */
export const DEBTORS_PUBLIC: { from?: number; until?: number } = (() => {
  const from = firstEpochFromVersion(5), hiddenFrom = firstEpochFromVersion(6);
  return { from, ...(hiddenFrom !== undefined ? { until: hiddenFrom - 1 } : {}) };
})();
/** The first epoch whose proof hides the debtors (a court reading NettingVerifierV6 or later), once one is deployed. */
export const DEBTORS_HIDDEN_FROM: number | undefined = firstEpochFromVersion(6);
/** The live verifier hides the debtors (v6 and later). */
export const LIVE_HIDES_DEBTORS = LIVE_VERIFIER?.hidesDebtors ?? false;

/**
 * "each obligation's debtor since epoch 43", or, once a v6 court is deployed, "each obligation's debtor in epochs 43–57 (from
 * epoch 58 the netting proofs reveal none; …)": what the netting proofs publish about debtors, for the pages' "public"
 * lists, with what the inbox still shows (each debtor posts its own sealed obligation, so its poster is public).
 */
export function debtorsPublicPhrase(): string {
  const { from, until } = DEBTORS_PUBLIC;
  if (from === undefined) return "no obligation's debtor";
  if (until === undefined) return `each obligation's debtor since epoch ${from}`;
  return `each obligation's debtor in epochs ${from}–${until} (from epoch ${until + 1} the netting proofs reveal none; each debtor posts its own sealed obligation, so the inbox still shows who posted and how many)`;
}

/** "120 distinct queries, 26-bit grinding, salted leaves, bound to the chain id and verifier address": what a verifier checks. */
export function verifierFacts(v: DeployedVerifier): string[] {
  const out = [`${v.queries}${v.distinctQueries ? " distinct" : ""} queries`, `${v.grindingBits}-bit grinding`, `${v.members} member slots`, `${v.slots} obligations`];
  if (v.saltedLeaves) out.push("salted leaves");
  if (v.deploymentInSeed) out.push("bound to its address and chain id");
  if (v.hidesDebtors) out.push("debtors not revealed");
  return out;
}

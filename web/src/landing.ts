// The landing page's live strip: every netting STARK the NettingVerifiers accepted on QoreChain's EVM (NettingProven
// events), the latest one's transaction and gas. Read through the app's transport (proxy, snapshot or direct); when the
// chain cannot be read, the page shows the recorded figures of evidence/stark-onchain.md instead.
import { parseAbiItem, type Hex } from "viem";
import { eventsSince, evmClient } from "./court.ts";

/** The NettingVerifiers (deployments/qorechain-diana.json `nettingVerifier`, `nettingVerifierV2`), oldest first. */
export const VERIFIERS = [
  { version: 1, address: "0x49e3f5bddb228d510a94b7311426dc5302b9d4b1" as Hex, fromBlock: 10_937_400n, court: "v6" },
  { version: 2, address: "0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733" as Hex, fromBlock: 10_965_030n, court: "v7" },
] as const;

/** Court v7 (deployments `clearingCourtV7`): refuses `lock` and `claim` for a statement whose netting is not proven. */
export const COURT_V7 = "0x815ccb6498c58b9ef67ea8bec1a542cd9ded1a37";

export const nettingProven = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter)");

/** Statements proven only to show the verifier refusing or accepting a drill use epochs from here up; not settled epochs. */
export const DRILL_EPOCH = 1_000_000;

export interface ProvenEpoch {
  epoch: number;
  statementHash: string;
  tx: string;
  block: bigint;
  verifier: 1 | 2;
  /** Obligations in the proven netting. */
  count: number;
}

export interface ProvenLog {
  args: { statementHash?: string; epoch?: bigint; count?: number };
  transactionHash: string | null;
  blockNumber: bigint | null;
}

/**
 * The settled epochs whose netting a verifier proved, newest first. A statement proven twice (or an epoch proven on
 * both verifiers) counts once, at its latest proof; drill epochs are left out.
 */
export function provenEpochs(logs: { verifier: 1 | 2; log: ProvenLog }[]): ProvenEpoch[] {
  const byEpoch = new Map<number, ProvenEpoch>();
  for (const { verifier, log } of logs) {
    const epoch = Number(log.args.epoch ?? -1);
    if (epoch < 0 || epoch >= DRILL_EPOCH || !log.transactionHash || log.blockNumber == null) continue;
    const row: ProvenEpoch = {
      epoch, verifier, statementHash: String(log.args.statementHash ?? ""), tx: log.transactionHash, block: log.blockNumber, count: Number(log.args.count ?? 0),
    };
    const prev = byEpoch.get(epoch);
    if (!prev || prev.block < row.block) byEpoch.set(epoch, row);
  }
  return [...byEpoch.values()].sort((a, b) => b.epoch - a.epoch);
}

export interface StarkStrip {
  /** The latest settled epoch proven on chain. */
  latest: { epoch: number; tx: string; gas: bigint; block: bigint; verifier: 1 | 2; count: number };
  /** Settled epochs proven on chain, both verifiers. */
  epochsProven: number;
  /** Whether the figures were read from the chain (or its recording), or are the recorded fallback. */
  source: "chain" | "record";
}

/**
 * The figures of evidence/stark-onchain.md, shown when the chain cannot be read: epoch 29 through NettingVerifierV2
 * (`proveStaged`, block 10,965,259, 13,000,000 gas charged) and the v1 epochs 19, 20 and 24 to 28 (read on 29 Nov 2026).
 */
export const RECORDED: StarkStrip = {
  latest: { epoch: 29, tx: "0x3d2569bb1c3dac6c4bd12d07b8e79f05428947fd24b6f3d9c29133b9c31c7146", gas: 13_000_000n, block: 10_965_259n, verifier: 2, count: 6 },
  epochsProven: 8,
  source: "record",
};

/** The forged proof NettingVerifierV2 refused on chain (`ProveRefused`, selector 0x09bde339 = InvalidProof). */
export const REFUSED_PROOF_TX = "0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332";

/** "13,000,000" → "13.0M"; below a million, the plain number with separators. */
export function gasLabel(gas: bigint): string {
  if (gas < 1_000_000n) return gas.toLocaleString("en-US");
  return `${(Number(gas) / 1e6).toFixed(1)}M`;
}

/** Every NettingProven event of both verifiers, then the latest proof's receipt for its gas. */
export async function readStarkStrip(): Promise<StarkStrip> {
  const logs: { verifier: 1 | 2; log: ProvenLog }[] = [];
  for (const v of VERIFIERS) {
    const raw = await eventsSince(v.fromBlock, (fromBlock, toBlock) => evmClient.getLogs({ address: v.address, event: nettingProven, fromBlock, toBlock }));
    for (const l of raw) logs.push({ verifier: v.version, log: l as unknown as ProvenLog });
  }
  const epochs = provenEpochs(logs);
  const top = epochs[0];
  if (!top) throw new Error("No NettingProven event read.");
  const receipt = await evmClient.getTransactionReceipt({ hash: top.tx as Hex });
  return {
    latest: { epoch: top.epoch, tx: top.tx, gas: receipt.gasUsed, block: top.block, verifier: top.verifier, count: top.count },
    epochsProven: epochs.length,
    source: "chain",
  };
}

// ---------- the hero sequence: sealed obligations → STARK → verified on QoreChain ----------

/** How long each phase of the hero sequence lasts, in ms: 0 members, 1 sealed, 2 proven, 3 verified. */
export const PHASES = [900, 2200, 2400, 3800] as const;
export const CYCLE_MS = PHASES.reduce((a, b) => a + b, 0);

export type Phase = 0 | 1 | 2 | 3;

/** The phase shown `ms` after the sequence started (it loops). */
export function phaseAt(ms: number): Phase {
  let t = ((ms % CYCLE_MS) + CYCLE_MS) % CYCLE_MS;
  for (let i = 0; i < PHASES.length; i++) {
    if (t < PHASES[i]) return i as Phase;
    t -= PHASES[i];
  }
  return 3;
}

/** The FRI layers drawn in the hero: each fold halves the codeword, down to the remainder. */
export function friRows(first = 32, last = 1): number[] {
  const rows: number[] = [];
  for (let n = first; n >= last; n = Math.floor(n / 2)) rows.push(n);
  return rows;
}

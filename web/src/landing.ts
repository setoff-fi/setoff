// The landing page's live strip: every netting STARK the NettingVerifiers accepted on QoreChain's EVM (NettingProven
// events), the latest one's transaction and gas. Read through the app's transport (proxy, snapshot or direct); when the
// chain cannot be read, the page shows the recorded figures of evidence/stark-onchain.md instead.
import { parseAbiItem, type Hex } from "viem";
import { eventsSince, evmClientFor } from "./court.ts";
import type { Source } from "./net.ts";
import { DEPLOYED_VERIFIERS, LIVE_COURT, courtByAddress, type DeployedVerifier } from "./deployment.ts";

/** Every NettingVerifier of deployments/qorechain-diana.json (`nettingVerifier`, `nettingVerifierV<n>`), oldest first. */
export const VERIFIERS: (DeployedVerifier & { address: Hex; fromBlock: bigint; courtName?: string })[] = DEPLOYED_VERIFIERS.map((v) => ({
  ...v, address: v.address as Hex, fromBlock: BigInt(v.block), courtName: v.court ? courtByAddress(v.court)?.name : undefined,
}));

export const nettingProven = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter)");
/** NettingVerifierV6's: C has two elements. */
export const nettingProvenV6 = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint256 commitment1, uint32 count, address submitter)");

/** NettingVerifierV7 (docs/V7-DESIGN.md): the verification's first transaction, and each batch of queries after it. */
export const verificationBegun = parseAbiItem("event VerificationBegun(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id, address submitter)");
export const queriesVerified = parseAbiItem("event QueriesVerified(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id, uint256 from, uint256 to)");
/** The chain refuses any EVM transaction asking for more than this much gas (since 8 Dec, between epochs 110 and 111). */
export const TX_GAS_CAP = 16_777_216n;

/** Statements proven only to show the verifier refusing or accepting a drill use epochs from here up; not settled epochs. */
export const DRILL_EPOCH = 1_000_000;

export interface ProvenEpoch {
  epoch: number;
  statementHash: string;
  tx: string;
  block: bigint;
  verifier: number;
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
 * two verifiers) counts once, at its latest proof; drill epochs are left out.
 */
export function provenEpochs(logs: { verifier: number; log: ProvenLog }[]): ProvenEpoch[] {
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
  latest: {
    epoch: number; tx: string; gas: bigint; block: bigint; verifier: number; count: number;
    /**
     * V7: the proof was verified over several transactions (begin, then the queries); `tx` is the last (NettingProven),
     * `gas` its own gas. `txs` transactions, at most `maxGas` in one, `totalGas` in all.
     */
    split?: { txs: number; maxGas: bigint; totalGas: bigint };
  };
  /** Settled epochs proven on chain, every verifier. */
  epochsProven: number;
  /** Those epochs, ascending. */
  proven: number[];
  /** Whether the figures were read from the chain (or its recording), or are the recorded fallback. */
  source: "chain" | "record";
  /** Only the live verifier's events read so far (the count still grows). */
  partial?: boolean;
  /** When the figures were recorded, for figures from the recording shipped with the page. */
  recordedAt?: string;
}

/** An epoch's committed proof record (evidence/stark/onchain-epoch-<n>.json): the fields the fallback strip shows. */
export interface ProofRecord {
  epoch: number; count: number; verifier: string; verifyTx?: string; verifyBlock?: string; verifyGas?: string;
  /** V7: every verification transaction (begin first), the largest one's gas; verifyGas is then their sum. */
  verifyTxs?: string[]; verifyGasMax?: string;
}

/**
 * The figures shown when the chain cannot be read: the newest committed proof record (evidence/stark/onchain-epoch-*.json,
 * listed in evidence/stark-onchain.md) and how many settled epochs have one.
 */
export function recordedStrip(records: ProofRecord[], provenList?: number[]): StarkStrip {
  const settled = records.filter((r) => typeof r.epoch === "number" && r.epoch < DRILL_EPOCH && r.verifyTx && r.verifyBlock && r.verifyGas);
  const top = [...settled].sort((a, b) => b.epoch - a.epoch)[0];
  if (!top) throw new Error("no committed proof record");
  const v = VERIFIERS.find((x) => x.address === top.verifier.toLowerCase());
  return {
    latest: {
      epoch: top.epoch, tx: top.verifyTx!, gas: BigInt(top.verifyGasMax ?? top.verifyGas!), block: BigInt(top.verifyBlock!), verifier: v?.version ?? 0, count: top.count,
      ...(top.verifyTxs && top.verifyGasMax ? { split: { txs: top.verifyTxs.length, maxGas: BigInt(top.verifyGasMax), totalGas: BigInt(top.verifyGas!) } } : {}),
    },
    ...provenOf(provenList ?? settled.map((r) => r.epoch)),
    source: "record",
  };
}

function provenOf(epochs: number[]): { epochsProven: number; proven: number[] } {
  const proven = [...new Set(epochs)].sort((a, b) => a - b);
  return { epochsProven: proven.length, proven };
}

/**
 * The strip with the proven epochs docs:numbers last counted from the chain folded in (a proven epoch stays proven), so
 * a recording older than the committed count never shows fewer epochs than #/proofs and the docs.
 */
export function withCounted(s: StarkStrip, counted: number[]): StarkStrip {
  return { ...s, ...provenOf([...s.proven, ...counted].filter((e) => e < DRILL_EPOCH)) };
}

/** "25 of 49 epochs so far, up to epoch 49": proven settled epochs of every epoch opened (the docs:numbers count). */
export function provenHead(proven: number[], opened: number): string {
  const xs = [...new Set(proven)].filter((e) => e < DRILL_EPOCH);
  const top = xs.length ? Math.max(...xs) : 0;
  return `${xs.length} of ${Math.max(opened, top)} epochs so far${top ? `, up to epoch ${top}` : ""}`;
}

/** [1, 2, 3, 5] → "1–3, 5". */
export function epochRanges(epochs: number[]): string {
  const xs = [...new Set(epochs)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < xs.length; ) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    out.push(j === i ? `${xs[i]}` : `${xs[i]}–${xs[j]}`);
    i = j + 1;
  }
  return out.join(", ");
}

/**
 * Which epochs are not proven, from the proven list alone: the ones before the first proof (they predate the first
 * NettingVerifier) and the gaps between the first and the latest proven epoch.
 */
export function unproven(proven: number[]): { before: number; gaps: number[] } {
  const xs = [...new Set(proven)].sort((a, b) => a - b);
  if (!xs.length) return { before: 0, gaps: [] };
  const have = new Set(xs);
  const gaps: number[] = [];
  for (let e = xs[0] + 1; e < xs[xs.length - 1]; e++) if (!have.has(e)) gaps.push(e);
  return { before: xs[0], gaps };
}

/** The forged proof NettingVerifierV2 refused on chain (`ProveRefused`, selector 0x09bde339 = InvalidProof). */
export const REFUSED_PROOF_TX = "0xa3681998aec8df024ab5658984b872de81dac4efbccdd4716625b02da11fc332";

/** "13,000,000" → "13.0M"; below a million, the plain number with separators. */
export function gasLabel(gas: bigint): string {
  if (gas < 1_000_000n) return gas.toLocaleString("en-US");
  return `${(Number(gas) / 1e6).toFixed(1)}M`;
}

/**
 * Every NettingProven event of every verifier, then the latest proof's receipt for its gas. The live court's verifier
 * is read first: `onLatest` gets its latest proof (with the count so far) before the earlier verifiers' events arrive.
 */
export async function readStarkStrip(source: Source = "auto", onLatest?: (s: StarkStrip) => void): Promise<StarkStrip> {
  const client = evmClientFor(source);
  const logs: { verifier: number; log: ProvenLog }[] = [];
  const live = VERIFIERS.find((v) => v.address === LIVE_COURT.nettingVerifier || v.court === LIVE_COURT.address);
  const order = live ? [live, ...VERIFIERS.filter((v) => v !== live)] : [...VERIFIERS].reverse();
  let receiptOf: { tx: string; gas: bigint; split?: { txs: number; maxGas: bigint; totalGas: bigint } } | undefined;
  /** V7: the gas of every transaction of the statement's verification (begin and each batch of queries, up to `block`). */
  const splitOf = async (v: (typeof VERIFIERS)[number], statementHash: Hex, block: bigint) => {
    const fromBlock = block > 9_999n ? block - 9_999n : 0n;
    const args = { statementHash };
    const logs = [
      ...(await client.getLogs({ address: v.address, event: verificationBegun, args, fromBlock, toBlock: block })),
      ...(await client.getLogs({ address: v.address, event: queriesVerified, args, fromBlock, toBlock: block })),
    ];
    const gas: bigint[] = [];
    for (const h of [...new Set(logs.map((l) => l.transactionHash).filter((x): x is Hex => !!x))]) gas.push((await client.getTransactionReceipt({ hash: h })).gasUsed);
    return gas.length ? { txs: gas.length, maxGas: gas.reduce((a, b) => (a > b ? a : b)), totalGas: gas.reduce((a, b) => a + b, 0n) } : undefined;
  };
  const strip = async (): Promise<StarkStrip> => {
    const epochs = provenEpochs(logs);
    const top = epochs[0];
    if (!top) throw new Error("No NettingProven event read.");
    if (receiptOf?.tx !== top.tx) {
      const gas = (await client.getTransactionReceipt({ hash: top.tx as Hex })).gasUsed;
      const v = VERIFIERS.find((x) => x.version === top.verifier);
      const split = v && v.version >= 7 ? await splitOf(v, top.statementHash as Hex, top.block).catch(() => undefined) : undefined;
      receiptOf = { tx: top.tx, gas: split?.maxGas ?? gas, ...(split ? { split } : {}) };
    }
    return {
      latest: { epoch: top.epoch, tx: top.tx, gas: receiptOf.gas, block: top.block, verifier: top.verifier, count: top.count, ...(receiptOf.split ? { split: receiptOf.split } : {}) },
      ...provenOf(epochs.map((e) => e.epoch)),
      source: "chain",
    };
  };
  for (const [i, v] of order.entries()) {
    const raw = await eventsSince(v.fromBlock, (fromBlock, toBlock) => (v.version >= 6
      ? client.getLogs({ address: v.address, event: nettingProvenV6, fromBlock, toBlock })
      : client.getLogs({ address: v.address, event: nettingProven, fromBlock, toBlock })), source);
    for (const l of raw) logs.push({ verifier: v.version, log: l as unknown as ProvenLog });
    if (i === 0 && onLatest && logs.length) onLatest({ ...(await strip()), partial: true });
  }
  return strip();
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

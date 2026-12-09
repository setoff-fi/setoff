// What the chain cannot tell by itself about a proven epoch, as the operator recorded it in evidence/: whether the
// epoch was confidential (its obligations sealed to the members only) or a demo epoch (the observer's published seed
// opens it), and the court refusals sent before the proof (a reverted transaction keeps no event to find it by; the
// page reads each one's receipt back from the chain).
import ops from "../../evidence/operations.jsonl?raw";
import { courtLabel } from "./deployment.ts";
import type { ProofRecord } from "./landing.ts";

interface Refusal { court: string; function?: string; index?: number; error: string; tx: string; gasUsed?: string; block?: string; epoch?: number; statementHash?: string; reason?: string }
interface EpochRecord {
  epoch: number;
  confidential?: boolean;
  refusedBeforeProof?: Refusal;
  gate?: { address: string; court: string; unprovenLock?: Refusal & { epoch: number; statementHash: string } };
  provingSeconds?: number;
  verifier?: string;
  verifierVersion?: number;
  /** v7: the tampered proof's refusal (RevertProbe around queriesFrom) and the swapped roots' (around beginFrom). */
  tampered?: { tx?: string; error?: string; refusedWith?: string; what?: string; word?: number };
  forgedSet?: { tx?: string; error?: string; what?: string };
}

const records = Object.values(import.meta.glob("../../evidence/stark/onchain-epoch-*.json", { eager: true, import: "default" })) as EpochRecord[];
const recordOf = new Map(records.map((r) => [r.epoch, r]));
const opsConfidential = new Map<number, boolean>();
for (const line of ops.split("\n")) {
  if (!line.trim()) continue;
  try {
    const o = JSON.parse(line) as { epoch?: number; confidential?: boolean };
    if (typeof o.epoch === "number" && typeof o.confidential === "boolean") opsConfidential.set(o.epoch, o.confidential);
  } catch {
    // a partial last line while the daemon writes: skipped
  }
}

/** true: confidential; false: demo (readable with the published observer seed); undefined: not recorded. */
export function confidentialOf(epoch: number): boolean | undefined {
  return recordOf.get(epoch)?.confidential ?? opsConfidential.get(epoch);
}

export function provingSecondsOf(epoch: number): number | undefined {
  return recordOf.get(epoch)?.provingSeconds;
}

export interface CourtRefusal {
  epoch: number;
  /** The epoch whose proof the refusal stands before (the gate's refusal is epoch 18's, next to epoch 19's proof). */
  beside: number;
  court: string;
  what: string;
  error: string;
  tx: string;
  statementHash?: string;
}

/** Every committed proof record (evidence/stark/onchain-epoch-*.json), for the landing's figures when the chain is silent. */
export function proofRecords(): ProofRecord[] {
  return records as unknown as ProofRecord[];
}

/**
 * The refusals a verifier recorded through RevertProbe next to its epochs' proofs (v7 on: `tampered`, a proof word
 * flipped, refused by `queries`; `forgedSet`, two members' debt-set roots swapped, refused by `begin`), oldest first.
 */
export function verifierRefusals(verifier: string, name: string): CourtRefusal[] {
  const out: CourtRefusal[] = [];
  for (const r of [...records].sort((a, b) => a.epoch - b.epoch)) {
    if (String(r.verifier ?? "").toLowerCase() !== verifier.toLowerCase()) continue;
    const t = r.tampered;
    if (t?.tx) out.push({ epoch: r.epoch, beside: -1, court: name, what: `epoch ${r.epoch}'s proof with one word flipped (${t.what ?? `word ${t.word}`}), refused by queries`, error: t.error ?? t.refusedWith ?? "InvalidProof", tx: t.tx });
    const f = r.forgedSet;
    if (f?.tx) out.push({ epoch: r.epoch, beside: -1, court: name, what: `epoch ${r.epoch}'s proof with ${f.what ?? "two members' debt-set roots swapped"}`, error: f.error ?? "InvalidProof", tx: f.tx });
  }
  return out;
}

/** Every recorded refusal of an unproven statement by a court, oldest first. */
export function courtRefusals(): CourtRefusal[] {
  const out: CourtRefusal[] = [];
  for (const r of [...records].sort((a, b) => a.epoch - b.epoch)) {
    const u = r.gate?.unprovenLock;
    if (u) out.push({ epoch: u.epoch, beside: r.epoch, court: `${courtLabel(r.gate!.court)} (via NettingGate)`, what: `NettingGate.lock, epoch ${u.epoch} payment 0 (never proven)`, error: "NettingNotProven", tx: u.tx, statementHash: u.statementHash });
    const b = r.refusedBeforeProof;
    if (b) out.push({ epoch: r.epoch, beside: r.epoch, court: courtLabel(b.court), what: `${b.function ?? "lock"}, epoch ${r.epoch} payment ${b.index ?? 0}, before its proof`, error: b.error, tx: b.tx });
  }
  return out;
}

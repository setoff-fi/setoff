// Pure derivations from a replay and the chain snapshot: what each inbox entry is, what each epoch netted, and how far
// an epoch has travelled from opening to finality.
import { QLEDGER_DEPOSIT_POSTER_PREFIX, QLEDGER_KIND_TRANSFER, decodeQledgerDeposit, decodeQledgerTx, type BatchView } from "@qorechain/rdk";
import { KIND, bytesToHex, parsePost, type EpochView } from "@setoff/core";
import type { ChainEntry } from "./chain.ts";

export type EntryKind =
  | "opening" | "epoch key" | "sealed obligation" | "statement" | "co-signature" | "payment attestation" | "alert"
  | "proof commitment" | "netting commitment" | "ledger transfer" | "ledger withdrawal" | "deposit" | "other";

const KIND_NAMES: Record<number, EntryKind> = {
  [KIND.open]: "opening", [KIND.epochKey]: "epoch key", [KIND.sealed]: "sealed obligation", [KIND.statement]: "statement",
  [KIND.cosign]: "co-signature", [KIND.paid]: "payment attestation", [KIND.alert]: "alert",
  [KIND.proof]: "proof commitment", [KIND.cosign2]: "co-signature", [KIND.netproof]: "netting commitment",
  [KIND.cosign3]: "co-signature", [KIND.cosign6]: "co-signature",
};

export function entryKind(e: Pick<ChainEntry, "poster" | "payload">): EntryKind {
  if (e.poster.startsWith(QLEDGER_DEPOSIT_POSTER_PREFIX) && decodeQledgerDeposit(e.payload)) return "deposit";
  const p = parsePost(e.payload);
  if (p) return KIND_NAMES[p.kind] ?? "other";
  const tx = decodeQledgerTx(e.payload);
  if (tx) return tx.kind === QLEDGER_KIND_TRANSFER ? "ledger transfer" : "ledger withdrawal";
  return "other";
}

/** Members that hold a ledger position (the watchtower and observers are listed with an all-zero account). */
export function positions(v: EpochView): number {
  return v.opening ? v.opening.members.filter((m) => m.accountId.some((b) => b !== 0)).length : 0;
}

export interface EpochNumbers {
  obligations: number; // from the public statement (count), or readable obligations before a statement
  payments: number;
  settled: bigint; // what moves after netting
  gross?: bigint; // what the obligations add up to (members only)
}

/**
 * The statement the epoch settles on: for a member, the one equal to the statement it recomputes; for anyone, the one
 * the members co-signed (a misstated statement gets no co-signature); otherwise the first.
 */
export function agreedStatement(v: EpochView) {
  if (v.expected) {
    const mine = v.statements.find((s) => bytesToHex(s.hash) === bytesToHex(v.expected!.hash));
    if (mine) return mine;
  }
  const votes = (s: (typeof v.statements)[number]) => [...v.cosigns.values()].filter((c) => c.valid && c.statementHash === bytesToHex(s.hash)).length;
  return [...v.statements].sort((a, b) => votes(b) - votes(a))[0];
}

export function epochNumbers(v: EpochView): EpochNumbers {
  const s = agreedStatement(v)?.statement;
  const valid = v.obligations.filter((o) => o.status === "valid");
  const gross = v.readable ? valid.reduce((t, o) => t + o.obligation.amount, 0n) : undefined;
  return {
    obligations: s ? s.count : valid.length,
    payments: s ? s.payments.length : 0,
    settled: s ? s.payments.reduce((t, p) => t + p.amount, 0n) : 0n,
    gross,
  };
}

export type StepState = "done" | "current" | "waiting";
export interface Step {
  name: string;
  detail: string;
  state: StepState;
  seqs: bigint[];
}

/** Open → keys → sealed posts → statement → co-signatures → transfers → batch → final. */
export function epochTimeline(v: EpochView, entries: ChainEntry[], batches: BatchView[]): Step[] {
  const after = (seq: bigint | undefined) => entries.filter((e) => seq !== undefined && e.seq > seq);
  const opened = v.openingSeq;
  const firstStmt = agreedStatement(v);
  const keys = entries.filter((e) => opened !== undefined && e.seq > opened && entryKind(e) === "epoch key" && (!firstStmt || e.seq < firstStmt.seq));
  const sealed = entries.filter((e) => opened !== undefined && e.seq > opened && entryKind(e) === "sealed obligation" && (!firstStmt || e.seq < firstStmt.seq));
  const transfers = firstStmt ? after(firstStmt.seq).filter((e) => entryKind(e) === "ledger transfer") : [];
  const lastSeq = [firstStmt?.seq, ...transfers.map((t) => t.seq)].filter((x): x is bigint => x !== undefined).reduce((m, x) => (x > m ? x : m), 0n);
  const covering = batches.filter((b) => lastSeq > 0n && b.inboxEnd >= Number(lastSeq));
  const batch = covering[0];
  const final = batch?.status === "finalized";
  const cosigned = [...v.cosigns.values()].filter((c) => c.valid).length;
  const members = positions(v);

  const steps: Omit<Step, "state">[] = [
    { name: "Opened", detail: v.opening ? `${members} members, signed by the operator` : "No opening yet", seqs: opened !== undefined ? [opened] : [] },
    { name: "Keys sent", detail: `${keys.length} ML-KEM-1024 envelopes`, seqs: keys.map((k) => k.seq) },
    { name: "Sealed obligations", detail: `${sealed.length} posts only epoch-key holders can read`, seqs: sealed.map((s) => s.seq) },
    { name: "Statement", detail: firstStmt ? `${firstStmt.statement.count} obligations → ${firstStmt.statement.payments.length} payment${firstStmt.statement.payments.length === 1 ? "" : "s"}` : "Not published", seqs: firstStmt ? [firstStmt.seq] : [] },
    { name: "Co-signed", detail: `${cosigned} of ${members} members`, seqs: [...v.cosigns.values()].map((c) => c.seq) },
    { name: "Paid on the ledger", detail: `${transfers.length} qledger transfer${transfers.length === 1 ? "" : "s"}`, seqs: transfers.map((t) => t.seq) },
    { name: "Batched", detail: batch ? `Batch ${batch.batchIndex}, anchored with ML-DSA-87` : "Waiting for a batch", seqs: [] },
    { name: "Final", detail: final ? `Batch ${batch!.batchIndex} is final` : batch ? "Inside the one-hour challenge window" : "", seqs: [] },
  ];
  const doneFlags = [
    opened !== undefined, keys.length > 0, sealed.length > 0, !!firstStmt, members > 0 && cosigned >= members,
    !!firstStmt && transfers.length >= firstStmt.statement.payments.length && firstStmt.statement.payments.length > 0,
    !!batch, final,
  ];
  let currentSet = false;
  return steps.map((s, i) => {
    let state: StepState = doneFlags[i] ? "done" : "waiting";
    if (!doneFlags[i] && !currentSet) {
      state = "current";
      currentSet = true;
    }
    return { ...s, state };
  });
}

export function latestEpoch(epochs: Map<bigint, EpochView>): EpochView | undefined {
  return [...epochs.values()].filter((v) => v.opening).sort((a, b) => (a.epoch < b.epoch ? 1 : -1))[0];
}

/** Totals over every epoch with a statement. */
export function totals(epochs: Map<bigint, EpochView>) {
  let obligations = 0, payments = 0, settled = 0n;
  for (const v of epochs.values()) {
    const n = epochNumbers(v);
    if (!v.statements.length) continue;
    obligations += n.obligations;
    payments += n.payments;
    settled += n.settled;
  }
  return { obligations, payments, settled };
}

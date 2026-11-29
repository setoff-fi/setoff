// The netting STARK (docs/PROTOCOL.md §3.12): the prover's private input and the public journal, byte for byte as
// prover/netting/src/lib.rs reads and writes them. The proof itself is made and checked by the RISC Zero guest; this
// module builds its input from a replayed epoch and checks a journal against what is public on chain.
import { addr, concat, enc, equalBytes, sha256, str8, u32, u64, Reader } from "./bytes.ts";
import type { Opening } from "./messages.ts";

export const STARK_JOURNAL_TAG = enc.encode("SETOFF/v1/stark");
export const STARK_JOURNAL_VERSION = 2;
/** Journal flag: every obligation's ML-DSA-87 signature was checked inside the proof. */
export const STARK_FLAG_SIGNATURES = 1;
/**
 * Journal flag: `commitment` is the salted Poseidon commitment of the proven obligations, the public input of the
 * on-chain netting STARK (core/src/stark/netting-proof.ts `nettingCommitment`, docs/PROTOCOL.md §3.13).
 */
export const STARK_FLAG_COMMITMENT = 2;

export interface StarkJournal {
  version: number;
  flags: number;
  openingHash: Uint8Array;
  statementHash: Uint8Array;
  keysHash: Uint8Array;
  /** 32-byte big-endian field element; all zeros when STARK_FLAG_COMMITMENT is not set. */
  commitment: Uint8Array;
}

/** Trading members of an opening, in opening order: the parties whose keys the proof checks signatures against. */
export function starkParties(opening: Opening): string[] {
  return opening.members.filter((m) => m.accountId.some((b) => b !== 0)).map((m) => m.member);
}

/** `H(addr_1 | pk_1 | … )` over the parties in opening order; `H("")` when signatures are not checked. */
export function starkKeysHash(parties: string[], keys: Uint8Array[]): Uint8Array {
  if (parties.length !== keys.length) throw new Error("one key per party");
  return sha256(concat(...parties.flatMap((p, i) => [addr(p), keys[i]])));
}

/**
 * The guest's private input:
 * `u32 len | opening | u32 len | statement | u32 n | n × (u32 len | o) | u32 k | k × pk | u32 len | salt (0 or 32)`.
 */
export function encodeStarkInput(a: { opening: Uint8Array; statement: Uint8Array; obligations: Uint8Array[]; keys: Uint8Array[]; salt?: Uint8Array }): Uint8Array {
  const salt = a.salt ?? new Uint8Array();
  if (salt.length !== 0 && salt.length !== 32) throw new Error("salt: 32 bytes");
  const framed = (b: Uint8Array) => concat(u32(b.length), b);
  return concat(
    framed(a.opening), framed(a.statement),
    u32(a.obligations.length), ...a.obligations.map(framed),
    u32(a.keys.length), ...a.keys,
    framed(salt),
  );
}

export function encodeStarkJournal(j: StarkJournal): Uint8Array {
  return concat(STARK_JOURNAL_TAG, Uint8Array.of(j.version, j.flags), j.openingHash, j.statementHash, j.keysHash, j.commitment);
}

export function decodeStarkJournal(b: Uint8Array): StarkJournal {
  const r = new Reader(b);
  r.expect(STARK_JOURNAL_TAG, "STARK journal");
  const j = {
    version: r.u8(), flags: r.u8(), openingHash: r.bytes(32).slice(), statementHash: r.bytes(32).slice(), keysHash: r.bytes(32).slice(),
    commitment: r.bytes(32).slice(),
  };
  r.done("STARK journal");
  return j;
}

/** A proof bundle as `setoff-stark prove` writes it (evidence/stark/epoch-<n>.json). */
export interface StarkBundle {
  format: "setoff-stark/v1";
  zkvm: string;
  receiptKind: "succinct";
  imageId: string;
  journal: string;
  receiptSha256: string;
  stats: { totalCycles: number; userCycles: number; segments: number; proveSeconds: number; receiptBytes: number };
  receipt: string; // base64 of the bincode-encoded RISC Zero receipt
  /** Added by ops/src/stark.ts: which epoch and statement this proves, for readers (the journal is what counts). */
  epoch?: string;
  statementHash?: string;
}

export interface JournalCheck {
  ok: boolean;
  checks: Record<string, boolean>;
  /** The debtors' ML-DSA-87 signatures were checked inside the proof (journal flag 1). */
  signatures?: boolean;
}

/**
 * Checks a (STARK-verified) journal against what anyone reads on chain: the operator-signed opening and statement of
 * the epoch and the parties' registered ML-DSA-87 keys. It does not check the STARK itself.
 */
export function checkStarkJournal(
  journal: StarkJournal,
  pub: { opening: Uint8Array; statement: Uint8Array; parties: string[]; keys: Uint8Array[] },
): JournalCheck {
  const signatures = (journal.flags & STARK_FLAG_SIGNATURES) !== 0;
  const checks: Record<string, boolean> = {
    "journal version 2": journal.version === STARK_JOURNAL_VERSION,
    "proof is about this epoch's signed opening": equalBytes(journal.openingHash, sha256(pub.opening)),
    "proof is about the operator's signed statement": equalBytes(journal.statementHash, sha256(pub.statement)),
  };
  // A receipt made without the parties' keys proves everything but the debtors' signatures (flag 1 clear, keys hash
  // H("")): it is still valid, and says so; members and watchtowers check the signatures as before.
  if (signatures) checks["debtor signatures checked inside the proof, against the parties' registered keys"] = equalBytes(journal.keysHash, starkKeysHash(pub.parties, pub.keys));
  else checks["no signature claim (keys hash is H(\"\"))"] = equalBytes(journal.keysHash, sha256(new Uint8Array()));
  return { ok: Object.values(checks).every(Boolean), checks, signatures };
}

// ---------- proof commitment (post kind 9) ----------

export const PROOF_TAG = enc.encode("SETOFF/v1/proof");

/**
 * What the operator posts (kind 9, `proof | sig`, ML-DSA-87) once an epoch's STARK exists: the chain then fixes which
 * receipt proves which statement, and when. The STARK itself is verified off chain (CLI, browser), not by the chain.
 */
export interface ProofCommitment {
  chainId: string;
  rollupId: string;
  epoch: bigint;
  statementHash: Uint8Array;
  imageId: Uint8Array;
  journalHash: Uint8Array;
  receiptHash: Uint8Array;
}

export function encodeProofCommitment(p: ProofCommitment): Uint8Array {
  for (const x of [p.statementHash, p.imageId, p.journalHash, p.receiptHash]) if (x.length !== 32) throw new Error("proof: 32-byte fields");
  return concat(PROOF_TAG, str8(p.chainId), str8(p.rollupId), u64(p.epoch), p.statementHash, p.imageId, p.journalHash, p.receiptHash);
}

export function decodeProofCommitment(b: Uint8Array): ProofCommitment {
  const r = new Reader(b);
  r.expect(PROOF_TAG, "proof commitment");
  const p = {
    chainId: r.str8(), rollupId: r.str8(), epoch: r.u64(),
    statementHash: r.bytes(32).slice(), imageId: r.bytes(32).slice(), journalHash: r.bytes(32).slice(), receiptHash: r.bytes(32).slice(),
  };
  r.done("proof commitment");
  return p;
}

// Selective disclosure (docs/PROTOCOL.md §3.10): a member shows an auditor ONE obligation of an epoch, and the auditor
// can check that it is part of the statement every member co-signed, without learning anything about the others.
//
// The statement commits to the epoch's valid obligations as obligationsHash = H(H(o1) | … | H(on)). A disclosure
// carries the statement (with the operator's ML-DSA-87 signature), the one obligation (signed by its debtor with
// ML-DSA-87), its position, and the other leaf hashes H(oj). Each leaf hashes a signed obligation that ends in a
// 4,627-byte ML-DSA-87 signature, so a leaf reveals nothing about its obligation and cannot be guessed.
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, concat, equalBytes, hexToBytes } from "./bytes.ts";
import { decodeObligation, decodeStatement, verify, verifyObligation, type SignedObligation, type Statement } from "./messages.ts";

export interface Disclosure {
  version: 1;
  chainId: string;
  rollupId: string;
  epoch: string;
  /** The statement bytes and the operator's signature over them (hex). */
  statement: string;
  operatorSig: string;
  /** The disclosed obligation, exactly as signed by its debtor (hex). */
  obligation: string;
  /** Its position among the epoch's valid obligations, and every leaf hash H(o) in order (hex). */
  index: number;
  leaves: string[];
}

export function makeDisclosure(args: {
  statement: { bytes: Uint8Array; sig: Uint8Array; statement: Statement };
  obligations: Pick<SignedObligation, "bytes">[];
  index: number;
}): Disclosure {
  const s = args.statement.statement;
  if (args.index < 0 || args.index >= args.obligations.length) throw new RangeError("index out of range");
  return {
    version: 1,
    chainId: s.chainId,
    rollupId: s.rollupId,
    epoch: String(s.epoch),
    statement: bytesToHex(args.statement.bytes),
    operatorSig: bytesToHex(args.statement.sig),
    obligation: bytesToHex(args.obligations[args.index].bytes),
    index: args.index,
    leaves: args.obligations.map((o) => bytesToHex(sha256(o.bytes))),
  };
}

export interface DisclosureCheck {
  valid: boolean;
  checks: Record<"operatorSignature" | "debtorSignature" | "leafMatches" | "commitmentMatches" | "sameEpoch", boolean>;
  obligation?: SignedObligation;
  statementHash: string;
  count: number;
}

/** Checks a disclosure against the operator's and the debtor's registered ML-DSA-87 public keys. */
export function verifyDisclosure(d: Disclosure, keys: { operator: Uint8Array; debtor: (address: string) => Uint8Array | undefined }): DisclosureCheck {
  const stmtBytes = hexToBytes(d.statement);
  const st = decodeStatement(stmtBytes);
  const ob = decodeObligation(hexToBytes(d.obligation));
  const leaves = d.leaves.map(hexToBytes);
  const debtorKey = keys.debtor(ob.debtor);
  const checks = {
    operatorSignature: verify(keys.operator, stmtBytes, hexToBytes(d.operatorSig)),
    debtorSignature: !!debtorKey && verifyObligation(ob, debtorKey),
    leafMatches: d.index >= 0 && d.index < leaves.length && equalBytes(leaves[d.index], sha256(ob.bytes)),
    commitmentMatches: leaves.length === Number(st.count) && equalBytes(sha256(concat(...leaves)), st.obligationsHash),
    sameEpoch: ob.epoch === st.epoch && ob.chainId === st.chainId && ob.rollupId === st.rollupId && String(st.epoch) === d.epoch,
  };
  return { valid: Object.values(checks).every(Boolean), checks, obligation: ob, statementHash: bytesToHex(sha256(stmtBytes)), count: leaves.length };
}

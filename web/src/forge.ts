// "Forge it": ways to tamper with a real settlement receipt or a real statement, and what refuses each one.
import type { ReceiptVerification, SettlementReceipt } from "@qorechain/rdk";
import { bytesToHex, encodeStatement, sha256, type EpochView, type Statement } from "@setoff/core";

export type CheckKey = keyof ReceiptVerification["checks"];

export interface ReceiptForgery {
  id: string;
  label: string;
  /** What the forger changed, in a few words. */
  change: string;
  receipt: SettlementReceipt;
}

/** A hex string with the byte at `byteIndex` xor 0x01 (keeps any 0x prefix). */
export function flipByte(hexStr: string, byteIndex = 0): string {
  const prefix = hexStr.startsWith("0x") ? "0x" : "";
  const s = hexStr.slice(prefix.length);
  const i = byteIndex * 2;
  if (i + 2 > s.length) throw new Error("byte index out of range");
  const b = ((parseInt(s.slice(i, i + 2), 16) ^ 0x01) & 0xff).toString(16).padStart(2, "0");
  return prefix + s.slice(0, i) + b + s.slice(i + 2);
}

/** Five forgeries of one real receipt. `otherCreator` is any registered account that is not the rollup's creator. */
export function receiptForgeries(r: SettlementReceipt, otherCreator: string): ReceiptForgery[] {
  return [
    { id: "root", label: "Change one byte of the state root", change: "state root", receipt: { ...r, stateRoot: flipByte(r.stateRoot, 31) } },
    { id: "sig", label: "Change one byte of the ML-DSA-87 signature", change: "signature", receipt: { ...r, pqcSignature: flipByte(r.pqcSignature, 20) } },
    { id: "creator", label: "Claim another account signed it", change: "creator", receipt: { ...r, creator: otherCreator } },
    { id: "height", label: "Move it to another layer height", change: "layer height", receipt: { ...r, layerHeight: r.layerHeight + 1 } },
    { id: "chain", label: "Claim it comes from mainnet", change: "chain id", receipt: { ...r, chainId: "qorechain-vladi" } },
  ];
}

/** The checks a verification failed, in the order the RDK reports them. */
export function failedChecks(v: ReceiptVerification): CheckKey[] {
  return (Object.keys(v.checks) as CheckKey[]).filter((k) => !v.checks[k]);
}

export interface StatementForgery {
  epoch: bigint;
  original: Statement;
  forged: Statement;
  /** Hex (no 0x) of the hash members co-signed, of the forged statement, and of what the obligations imply. */
  agreedHash: string;
  forgedHash: string;
  expectedHash?: string;
  matchesObligations: boolean;
  cosignatures: number;
}

/**
 * Takes an epoch's agreed statement, adds `deltaUqor` to its first payment and recomputes everything a member and the
 * court would: the forged statement's hash no longer equals the one the sealed obligations imply, and no member ever
 * co-signed that hash, so no claim can be built on it.
 */
export function forgeStatement(v: EpochView, deltaUqor = 1_000_000n): StatementForgery | undefined {
  const agreed = v.agreed ?? v.statements[0];
  if (!agreed || agreed.statement.payments.length === 0) return undefined;
  const original = agreed.statement;
  const forged: Statement = { ...original, payments: original.payments.map((p, i) => (i === 0 ? { ...p, amount: p.amount + deltaUqor } : p)) };
  const forgedHash = bytesToHex(sha256(encodeStatement(forged)));
  const expectedHash = v.expected ? bytesToHex(v.expected.hash) : undefined;
  return {
    epoch: v.epoch, original, forged, agreedHash: bytesToHex(agreed.hash), forgedHash, expectedHash,
    matchesObligations: expectedHash === forgedHash,
    cosignatures: [...v.cosigns.values()].filter((c) => c.valid && c.statementHash === forgedHash).length,
  };
}

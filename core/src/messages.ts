// Setoff messages (docs/PROTOCOL.md §3): exact encoders, strict decoders, ML-DSA-87 signing.
import { pqcSign, pqcVerify } from "@qorechain/sdk";
import { keccak_256 } from "@noble/hashes/sha3";
import { Reader, addr, concat, enc, sha256, str8, u32, u64, u8 } from "./bytes.ts";

export const SIG_LEN = 4627;
export const ML_DSA_87_PK_LEN = 2592;

export const TAG = {
  open: enc.encode("SETOFF/v1/open"),
  oblig: enc.encode("SETOFF/v1/oblig"),
  stmt: enc.encode("SETOFF/v1/stmt"),
  cosign: enc.encode("SETOFF/v1/cosign"),
  paid: enc.encode("SETOFF/v1/paid"),
  alert: enc.encode("SETOFF/v1/alert"),
  card: enc.encode("SETOFF/v1/card"),
} as const;

/**
 * A seal card (§3.11): a member's X25519 public key, signed with its ML-DSA-87 key and bound to the ML-KEM-1024 key it
 * registered on chain (by SHA3-256), so the operator can seal epoch keys in QoreSeal's hybrid mode (ML-KEM-1024 +
 * X25519): the epoch key then stays safe if either primitive holds.
 */
export interface SealCard extends Scope {
  member: string;
  x25519: Uint8Array; // 32 bytes
  mlkemSha3: Uint8Array; // SHA3-256 of the registered ML-KEM-1024 key
}

export function encodeCard(c: SealCard): Uint8Array {
  if (c.x25519.length !== 32 || c.mlkemSha3.length !== 32) throw new RangeError("card: bad key length");
  return concat(TAG.card, str8(c.chainId), str8(c.rollupId), addr(c.member), c.x25519, c.mlkemSha3);
}

export function decodeCard(b: Uint8Array): SealCard {
  const r = new Reader(b);
  r.expect(TAG.card, "card");
  const out = { chainId: r.str8(), rollupId: r.str8(), member: r.addr(), x25519: r.bytes(32).slice(), mlkemSha3: r.bytes(32).slice() };
  r.done("card");
  return out;
}

export interface Scope {
  chainId: string;
  rollupId: string;
}

// ---------- epoch opening ----------

export interface OpeningMember {
  member: string; // qor1 address
  accountId: Uint8Array; // qledger-v1 account, 32 bytes (all zero for the watchtower)
}

export interface Opening extends Scope {
  epoch: bigint;
  settleBy: bigint; // unix seconds
  members: OpeningMember[];
}

export function encodeOpening(o: Opening): Uint8Array {
  if (o.members.length > 255) throw new RangeError("too many members");
  return concat(
    TAG.open, str8(o.chainId), str8(o.rollupId), u64(o.epoch), u64(o.settleBy), u8(o.members.length),
    ...o.members.flatMap((m) => {
      if (m.accountId.length !== 32) throw new Error("accountId must be 32 bytes");
      return [addr(m.member), m.accountId];
    }),
  );
}

/** Decodes an opening and reports whether it lists a member twice (such an opening is void, see replay). */
export function decodeOpeningLoose(b: Uint8Array): { opening: Opening; duplicateMembers: boolean } {
  const r = new Reader(b);
  r.expect(TAG.open, "opening");
  const chainId = r.str8(), rollupId = r.str8(), epoch = r.u64(), settleBy = r.u64();
  const n = r.u8();
  const members: OpeningMember[] = [];
  for (let i = 0; i < n; i++) members.push({ member: r.addr(), accountId: r.bytes(32).slice() });
  r.done("opening");
  const duplicateMembers = new Set(members.map((m) => m.member)).size !== members.length;
  return { opening: { chainId, rollupId, epoch, settleBy, members }, duplicateMembers };
}

/** Decodes an opening; throws if it lists a member twice. */
export function decodeOpening(b: Uint8Array): Opening {
  const { opening, duplicateMembers } = decodeOpeningLoose(b);
  if (duplicateMembers) throw new Error("opening lists a member twice");
  return opening;
}

// ---------- obligation ----------

export interface Obligation extends Scope {
  epoch: bigint;
  seq: bigint;
  debtor: string;
  creditor: string;
  amount: bigint; // uqor
  memo: string;
}

export interface SignedObligation extends Obligation {
  sig: Uint8Array;
  /** The exact encoded bytes (unsigned part + signature). */
  bytes: Uint8Array;
}

/** Largest obligation amount (10^9 QOR in uqor): far below u64, so a statement can never overflow. */
export const MAX_OBLIGATION_UQOR = 10n ** 15n;
/** Largest gross volume of valid obligations in one epoch. */
export const MAX_EPOCH_GROSS_UQOR = 2n ** 63n - 1n;

export function obligationBody(o: Obligation): Uint8Array {
  if (o.amount <= 0n) throw new RangeError("amount must be positive");
  if (o.amount > MAX_OBLIGATION_UQOR) throw new RangeError("amount above MAX_OBLIGATION_UQOR");
  return concat(
    TAG.oblig, str8(o.chainId), str8(o.rollupId), u64(o.epoch), u64(o.seq),
    addr(o.debtor), addr(o.creditor), u64(o.amount), str8(o.memo),
  );
}

export function signObligation(o: Obligation, debtorSecretKey: Uint8Array): SignedObligation {
  const body = obligationBody(o);
  const sig = pqcSign(debtorSecretKey, body);
  return { ...o, sig, bytes: concat(body, sig) };
}

/**
 * Decodes an obligation. With `padded`, the encoding may be followed by zero bytes only (a sealed obligation is padded
 * to SEALED_OBLIGATION_LEN so its size does not reveal its memo); any non-zero byte after the signature is refused.
 */
export function decodeObligation(b: Uint8Array, opts: { padded?: boolean } = {}): SignedObligation {
  const r = new Reader(b);
  r.expect(TAG.oblig, "obligation");
  const chainId = r.str8(), rollupId = r.str8(), epoch = r.u64(), seq = r.u64();
  const debtor = r.addr(), creditor = r.addr(), amount = r.u64(), memo = r.str8();
  const bodyLen = r.offset;
  const sig = r.bytes(SIG_LEN).slice();
  if (opts.padded) {
    const tail = b.subarray(bodyLen + SIG_LEN);
    if (tail.some((x) => x !== 0)) throw new Error("obligation: non-zero padding");
  } else r.done("obligation");
  if (amount === 0n) throw new Error("zero obligation");
  return { chainId, rollupId, epoch, seq, debtor, creditor, amount, memo, sig, bytes: b.slice(0, bodyLen + SIG_LEN) };
}

export function verifyObligation(o: SignedObligation, debtorPublicKey: Uint8Array): boolean {
  return pqcVerify(debtorPublicKey, o.bytes.subarray(0, o.bytes.length - SIG_LEN), o.sig);
}

// ---------- statement ----------

export interface Payment {
  debtor: string;
  creditor: string;
  amount: bigint; // uqor
}

export interface Statement extends Scope {
  epoch: bigint;
  settleBy: bigint;
  obligationsHash: Uint8Array;
  count: number;
  payments: Payment[];
}

export function encodeStatement(s: Statement): Uint8Array {
  if (s.obligationsHash.length !== 32) throw new Error("obligationsHash must be 32 bytes");
  if (s.payments.length > 255) throw new RangeError("too many payments");
  return concat(
    TAG.stmt, str8(s.chainId), str8(s.rollupId), u64(s.epoch), u64(s.settleBy),
    s.obligationsHash, u32(s.count), u8(s.payments.length),
    ...s.payments.flatMap((p) => [addr(p.debtor), addr(p.creditor), u64(p.amount)]),
  );
}

export function decodeStatement(b: Uint8Array): Statement {
  const r = new Reader(b);
  r.expect(TAG.stmt, "statement");
  const chainId = r.str8(), rollupId = r.str8(), epoch = r.u64(), settleBy = r.u64();
  const obligationsHash = r.bytes(32).slice();
  const count = r.u32();
  const n = r.u8();
  const payments: Payment[] = [];
  for (let i = 0; i < n; i++) payments.push({ debtor: r.addr(), creditor: r.addr(), amount: r.u64() });
  r.done("statement");
  return { chainId, rollupId, epoch, settleBy, obligationsHash, count, payments };
}

export function statementHash(statementBytes: Uint8Array): Uint8Array {
  return sha256(statementBytes);
}

// ---------- co-signature, payment attestation, alert ----------

/** `"SETOFF/v1/cosign" | court (20) | H(statement)` (§3.5): a co-signature counts in that court only. */
export function cosignMessage(stmtHash: Uint8Array, court: string): Uint8Array {
  return concat(TAG.cosign, addr(court), stmtHash);
}

export const COSIGN2_TAG = enc.encode("SETOFF/v1/cosign2");

export const COSIGN3_TAG = enc.encode("SETOFF/v1/cosign3");

/**
 * The member slots of the netting proof as 20 bytes each: each slot's address, zeros for an unused slot. Four slots
 * (80 bytes) for cosign2 (court v7), eight (160 bytes) for cosign3 (court v8).
 */
export function memberSlotBytes(members: (string | Uint8Array)[], slots = 4): Uint8Array {
  if (members.length > slots) throw new RangeError(`at most ${slots} member slots`);
  const out = new Uint8Array(20 * slots);
  members.forEach((m, i) => {
    const b = typeof m === "string" ? (m ? addr(m) : new Uint8Array(20)) : m;
    if (b.length !== 20) throw new RangeError("member slot: 20 bytes expected");
    out.set(b, 20 * i);
  });
  return out;
}

/**
 * `"SETOFF/v1/cosign2" | court (20) | H(statement) | C (32) | members[4] (4 × 20) | imageId (32)` (§3.5, court v7): the
 * member agrees to the statement AND attests that C is the salted Poseidon commitment (§3.13) of the obligations it
 * opened itself, with the slots meaning exactly these addresses in this order (the opening's trading members, zeros
 * after the last), for the RISC Zero guest `imageId`. NettingVerifierV2 requires it from every listed member; court
 * v7 requires the debtor's.
 */
export function cosign2Message(stmtHash: Uint8Array, court: string, commitment: bigint, members: (string | Uint8Array)[], imageId: Uint8Array): Uint8Array {
  if (stmtHash.length !== 32 || imageId.length !== 32) throw new RangeError("cosign2: 32-byte hashes expected");
  return concat(COSIGN2_TAG, addr(court), stmtHash, u256(commitment), memberSlotBytes(members), imageId);
}

/**
 * `"SETOFF/v1/cosign3" | court (20) | H(statement) | C (32) | members[8] (8 × 20) | imageId (32)` (§3.5, court v8): cosign2
 * for NettingVerifierV3's eight member slots (293 bytes: a distinct tag and length, so no cosign2 or v4 co-signature is
 * one). NettingVerifierV3 requires it from every listed member; court v8 requires the debtor's.
 */
export function cosign3Message(stmtHash: Uint8Array, court: string, commitment: bigint, members: (string | Uint8Array)[], imageId: Uint8Array): Uint8Array {
  if (stmtHash.length !== 32 || imageId.length !== 32) throw new RangeError("cosign3: 32-byte hashes expected");
  return concat(COSIGN3_TAG, addr(court), stmtHash, u256(commitment), memberSlotBytes(members, 8), imageId);
}

/** The co-signature of protocol v1 before court v4 (`"SETOFF/v1/cosign" | H(statement)`), still read for epochs 1–5. */
export function legacyCosignMessage(stmtHash: Uint8Array): Uint8Array {
  return concat(TAG.cosign, stmtHash);
}

export interface Paid {
  statementHash: Uint8Array;
  index: number;
  batchIndex: bigint;
}

export function encodePaid(p: Paid): Uint8Array {
  return concat(TAG.paid, p.statementHash, u8(p.index), u64(p.batchIndex));
}

export function decodePaid(b: Uint8Array): Paid {
  const r = new Reader(b);
  r.expect(TAG.paid, "payment attestation");
  const p = { statementHash: r.bytes(32).slice(), index: r.u8(), batchIndex: r.u64() };
  r.done("payment attestation");
  return p;
}

export const ALERT = { statementMismatch: 1, equivocation: 2, missingEpochKey: 3, ledgerFraud: 4 } as const;

export interface Alert {
  /** Required by encodeAlert; optional in the type only until every caller passes it. */
  chainId?: string;
  rollupId: string;
  epoch: bigint;
  code: number;
  evidenceHash: Uint8Array;
}

export function encodeAlert(a: Alert): Uint8Array {
  if (!a.chainId) throw new Error("an alert names its chain (chainId)");
  return concat(TAG.alert, str8(a.chainId), str8(a.rollupId), u64(a.epoch), u8(a.code), a.evidenceHash);
}

export function decodeAlert(b: Uint8Array): Alert {
  const r = new Reader(b);
  r.expect(TAG.alert, "alert");
  const a = { chainId: r.str8(), rollupId: r.str8(), epoch: r.u64(), code: r.u8(), evidenceHash: r.bytes(32).slice() };
  r.done("alert");
  return a;
}

export function sign(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  return pqcSign(secretKey, message);
}

export function verify(publicKey: Uint8Array, message: Uint8Array, sig: Uint8Array): boolean {
  if (sig.length !== SIG_LEN || publicKey.length !== ML_DSA_87_PK_LEN) return false;
  try {
    return pqcVerify(publicKey, message, sig);
  } catch {
    return false;
  }
}

// ---------- ClearingCourt messages (docs/PROTOCOL.md §3.8) ----------

function u256(v: bigint): Uint8Array {
  if (v < 0n || v >= 1n << 256n) throw new RangeError("uint256 out of range");
  const out = new Uint8Array(32);
  for (let i = 31, x = v; i >= 0; i--, x >>= 8n) out[i] = Number(x & 0xffn);
  return out;
}

export const FINAL_TAG = enc.encode("SETOFF/v1/final");

/**
 * What each watchtower signs (ML-DSA-87) for the AnchorRegistry (docs/PROTOCOL.md §3.9): the RDK batch at `height` of
 * rollup `layerId`, created by `creator`, finalized with `stateRoot`.
 * "SETOFF/v1/final" | str8 chainId | str8 layerId | creator (20) | u64 height | u8 len | stateRoot.
 */
export function finalMessage(a: { chainId: string; layerId: string; creator: string; height: bigint; stateRoot: Uint8Array }): Uint8Array {
  if (a.stateRoot.length > 255) throw new RangeError("state root longer than 255 bytes");
  return concat(FINAL_TAG, str8(a.chainId), str8(a.layerId), addr(a.creator), u64(a.height), u8(a.stateRoot.length), a.stateRoot);
}

export const WITHDRAW_TAG = enc.encode("SETOFF/v1/withdraw");
export const BONDOUT_TAG = enc.encode("SETOFF/v1/bondout");

/** A member's request to withdraw margin from the court (`amountWei` in 18 decimals), signed with its ML-DSA-87 key. */
export function withdrawMessage(a: Scope & { court: string; member: string; amountWei: bigint; nonce: bigint }): Uint8Array {
  return concat(WITHDRAW_TAG, str8(a.chainId), str8(a.rollupId), addr(a.court), addr(a.member), u256(a.amountWei), u64(a.nonce));
}

/** The operator's request to withdraw its bond from the court, signed with its ML-DSA-87 key. */
export function bondOutMessage(a: Scope & { court: string; amountWei: bigint; nonce: bigint }): Uint8Array {
  return concat(BONDOUT_TAG, str8(a.chainId), str8(a.rollupId), addr(a.court), u256(a.amountWei), u64(a.nonce));
}

// ---------- MemberKeys key re-pinning (docs/PROTOCOL.md §3.14) ----------

export const ROTATE_TAG = enc.encode("SETOFF/v1/rotate");
export const ROTATE_MESSAGE_LEN = 128;

/** keccak256 of an ML-DSA-87 public key: how the courts, the verifiers and MemberKeys pin a key. */
export function keyHash(publicKey: Uint8Array): Uint8Array {
  if (publicKey.length !== ML_DSA_87_PK_LEN) throw new RangeError(`keyHash: a ${ML_DSA_87_PK_LEN}-byte ML-DSA-87 key expected`);
  return keccak_256(publicKey);
}

export interface Rotation {
  court: string; // 0x… court the re-pin applies to
  member: string; // qor1… or 0x… account (a member, a watchtower or the operator)
  oldKeyHash: Uint8Array; // keccak256 of the pinned key
  newKeyHash: Uint8Array; // keccak256 of the key now in QoreChain's PQC registry
  effectiveEpoch: bigint;
}

/**
 * `"SETOFF/v1/rotate" | court (20) | member (20) | oldKeyHash (32) | newKeyHash (32) | effectiveEpoch u64` (128 bytes):
 * what the OLD key signs so MemberKeys re-pins `member` in `court` to the new registry key from `effectiveEpoch` on.
 */
export function rotateMessage(r: Rotation): Uint8Array {
  if (r.oldKeyHash.length !== 32 || r.newKeyHash.length !== 32) throw new RangeError("rotate: 32-byte key hashes expected");
  if (bytesEqual(r.oldKeyHash, r.newKeyHash)) throw new RangeError("rotate: the new key is the old key");
  if (r.effectiveEpoch < 1n) throw new RangeError("rotate: the effective epoch must be at least 1");
  return concat(ROTATE_TAG, addr(r.court), addr(r.member), r.oldKeyHash, r.newKeyHash, u64(r.effectiveEpoch));
}

/** Parses a rotation message strictly (tag and exact length). */
export function decodeRotateMessage(b: Uint8Array): { court: Uint8Array; member: Uint8Array; oldKeyHash: Uint8Array; newKeyHash: Uint8Array; effectiveEpoch: bigint } {
  if (b.length !== ROTATE_MESSAGE_LEN || !bytesEqual(b.subarray(0, ROTATE_TAG.length), ROTATE_TAG)) throw new Error("not a rotation message");
  const p = ROTATE_TAG.length;
  return {
    court: b.slice(p, p + 20),
    member: b.slice(p + 20, p + 40),
    oldKeyHash: b.slice(p + 40, p + 72),
    newKeyHash: b.slice(p + 72, p + 104),
    effectiveEpoch: new DataView(b.buffer, b.byteOffset + p + 104, 8).getBigUint64(0),
  };
}

/** The rotation message for `oldPublicKey` -> `newPublicKey`, signed with the OLD key's secret (ML-DSA-87). */
export function signRotation(a: {
  court: string;
  member: string;
  oldPublicKey: Uint8Array;
  oldSecretKey: Uint8Array;
  newPublicKey: Uint8Array;
  effectiveEpoch: bigint;
}): { message: Uint8Array; signature: Uint8Array } {
  const message = rotateMessage({
    court: a.court, member: a.member, oldKeyHash: keyHash(a.oldPublicKey), newKeyHash: keyHash(a.newPublicKey), effectiveEpoch: a.effectiveEpoch,
  });
  return { message, signature: sign(a.oldSecretKey, message) };
}

function bytesEqual(x: Uint8Array, y: Uint8Array): boolean {
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// Inbox posts (docs/PROTOCOL.md §3): "STF1" | kind | body.
import { openBatch, openEpochKey, sealBatch, sealEpochKey, type EpochKey, type SealKeyPair, type SealRecipient } from "@qorechain/qoreseal";
import { Reader, addr, concat, enc, equalBytes, u64, u8 } from "./bytes.ts";
import { SIG_LEN, decodeObligation, type SignedObligation } from "./messages.ts";

export const MAGIC = enc.encode("STF1");
export const KIND = { open: 1, epochKey: 2, sealed: 3, statement: 4, cosign: 5, paid: 6, alert: 7, card: 8, proof: 9, cosign2: 10, netproof: 11, cosign3: 12, attest: 13, cosign6: 14 } as const;
export type Kind = (typeof KIND)[keyof typeof KIND];

/** qledger-v1 accepts posts of at most 6 KiB. */
export const MAX_POST = 6 * 1024;

export function post(kind: Kind, body: Uint8Array): Uint8Array {
  const p = concat(MAGIC, u8(kind), body);
  if (p.length > MAX_POST) throw new RangeError(`post of ${p.length} bytes exceeds ${MAX_POST}`);
  return p;
}

export function parsePost(payload: Uint8Array): { kind: number; body: Uint8Array } | undefined {
  if (payload.length < 5 || !equalBytes(payload.subarray(0, 4), MAGIC)) return undefined;
  return { kind: payload[4], body: payload.subarray(5) };
}

/** "message | sig" bodies (opening, statement, paid, alert). */
export function signedBody(message: Uint8Array, sig: Uint8Array): Uint8Array {
  if (sig.length !== SIG_LEN) throw new Error("bad signature length");
  return concat(message, sig);
}

export function splitSigned(body: Uint8Array): { message: Uint8Array; sig: Uint8Array } {
  if (body.length <= SIG_LEN) throw new Error("body too short");
  return { message: body.subarray(0, body.length - SIG_LEN), sig: body.subarray(body.length - SIG_LEN) };
}

// ---------- epoch keys ----------

export const epochKeyPurpose = (rollupId: string) => `setoff-epoch-key:${rollupId}`;
export const sealedContext = (rollupId: string) => `setoff/${rollupId}`;

export function epochKeyPost(args: { chainId: string; rollupId: string; epochKey: EpochKey; member: string; recipient: SealRecipient }): Uint8Array {
  // Hybrid (ML-KEM-1024 + X25519) when the recipient carries an X25519 key from its signed seal card; ML-KEM-1024
  // alone otherwise.
  const envelope = sealEpochKey({
    chainId: args.chainId,
    purpose: epochKeyPurpose(args.rollupId),
    epochKey: args.epochKey,
    recipients: [args.recipient],
    mode: args.recipient.x25519PublicKey ? "hybrid" : "mlkem",
  });
  return post(KIND.epochKey, concat(u64(args.epochKey.epoch), addr(args.member), envelope));
}

export function parseEpochKeyBody(body: Uint8Array): { epoch: bigint; member: string; envelope: Uint8Array } {
  const r = new Reader(body);
  return { epoch: r.u64(), member: r.addr(), envelope: r.rest() };
}

export function openEpochKeyPost(args: { chainId: string; rollupId: string; body: Uint8Array; keys: SealKeyPair }): EpochKey {
  const { epoch, envelope } = parseEpochKeyBody(args.body);
  const k = openEpochKey({ chainId: args.chainId, purpose: epochKeyPurpose(args.rollupId), envelope, keys: args.keys });
  if (k.epoch !== epoch) throw new Error("epoch key post: header and envelope disagree");
  return k;
}

// ---------- sealed obligations ----------

/**
 * Every sealed obligation's plaintext is padded with zeros to this length, so all sealed posts have the same size and
 * the size reveals nothing about the memo (§3.3). Posts sealed before padding (other lengths) are still read.
 */
export const SEALED_OBLIGATION_LEN = 5120;

export function padObligation(bytes: Uint8Array): Uint8Array {
  if (bytes.length > SEALED_OBLIGATION_LEN) throw new RangeError(`obligation of ${bytes.length} bytes exceeds ${SEALED_OBLIGATION_LEN}`);
  const out = new Uint8Array(SEALED_OBLIGATION_LEN);
  out.set(bytes);
  return out;
}

export function sealedObligationPost(args: { rollupId: string; epochKey: EpochKey; index: bigint | number; obligation: SignedObligation }): Uint8Array {
  const sealed = sealBatch({ epochKey: args.epochKey, context: sealedContext(args.rollupId), batchIndex: args.index, data: padObligation(args.obligation.bytes) });
  return post(KIND.sealed, sealed.blob);
}

/**
 * The epoch in a sealed post's clear QoreSeal header (bytes 6–13 of the blob), readable without the key; undefined if
 * the body is not a QoreSeal batch. Lets anyone attribute a sealed post to its epoch and see who posted it.
 */
export function sealedPostEpoch(body: Uint8Array): bigint | undefined {
  if (body.length < 23 || body[0] !== 0x51 || body[1] !== 0x53 || body[2] !== 0x42 || body[3] !== 0x54) return undefined;
  let e = 0n;
  for (let i = 6; i < 14; i++) e = (e << 8n) | BigInt(body[i]);
  return e;
}

export function openSealedObligation(args: { rollupId: string; body: Uint8Array; keys: EpochKey[] }): { epoch: bigint; obligation: SignedObligation } {
  const opened = openBatch({ blob: args.body, keys: args.keys });
  if (opened.context !== sealedContext(args.rollupId)) throw new Error("sealed post for another rollup");
  return { epoch: opened.epoch, obligation: decodeObligation(opened.data, { padded: opened.data.length === SEALED_OBLIGATION_LEN }) };
}

// ---------- co-signature ----------

export function cosignPost(member: string, stmtHash: Uint8Array, sig: Uint8Array): Uint8Array {
  return post(KIND.cosign, concat(addr(member), stmtHash, sig));
}

/**
 * Kind 10 (court v7): `addr member | H(statement) | C[32] | members[80] | imageId[32] | sig`, sig over cosign2Message
 * (the court is not repeated: a reader tries the courts it knows, as for kind 5).
 */
export function cosign2Post(member: string, stmtHash: Uint8Array, commitment: Uint8Array, members: Uint8Array, imageId: Uint8Array, sig: Uint8Array): Uint8Array {
  if (stmtHash.length !== 32 || commitment.length !== 32 || imageId.length !== 32 || members.length !== 80) throw new RangeError("cosign2: bad field length");
  return post(KIND.cosign2, concat(addr(member), stmtHash, commitment, members, imageId, sig));
}

export function parseCosign2Body(body: Uint8Array): { member: string; statementHash: Uint8Array; commitment: Uint8Array; members: Uint8Array; imageId: Uint8Array; sig: Uint8Array } {
  const r = new Reader(body);
  const out = { member: r.addr(), statementHash: r.bytes(32).slice(), commitment: r.bytes(32).slice(), members: r.bytes(80).slice(), imageId: r.bytes(32).slice(), sig: r.bytes(SIG_LEN).slice() };
  r.done("co-signature v2");
  return out;
}

/**
 * Kind 12 (court v8): `addr member | H(statement) | C[32] | members[160] | imageId[32] | sig`, sig over cosign3Message
 * (eight member slots, NettingVerifierV3).
 */
export function cosign3Post(member: string, stmtHash: Uint8Array, commitment: Uint8Array, members: Uint8Array, imageId: Uint8Array, sig: Uint8Array): Uint8Array {
  if (stmtHash.length !== 32 || commitment.length !== 32 || imageId.length !== 32 || members.length !== 160) throw new RangeError("cosign3: bad field length");
  return post(KIND.cosign3, concat(addr(member), stmtHash, commitment, members, imageId, sig));
}

export function parseCosign3Body(body: Uint8Array): { member: string; statementHash: Uint8Array; commitment: Uint8Array; members: Uint8Array; imageId: Uint8Array; sig: Uint8Array } {
  const r = new Reader(body);
  const out = { member: r.addr(), statementHash: r.bytes(32).slice(), commitment: r.bytes(32).slice(), members: r.bytes(160).slice(), imageId: r.bytes(32).slice(), sig: r.bytes(SIG_LEN).slice() };
  r.done("co-signature v3");
  return out;
}

/**
 * Kind 14 (court v11, NettingVerifierV6): `addr member | H(statement) | C0[32] | C1[32] | members[160] | roots[512] |
 * imageId[32] | sig`, sig over cosign6Message (C two elements and every member slot's debt-set root, docs/V6-DESIGN.md).
 */
export function cosign6Post(member: string, stmtHash: Uint8Array, c0: Uint8Array, c1: Uint8Array, members: Uint8Array, roots: Uint8Array, imageId: Uint8Array, sig: Uint8Array): Uint8Array {
  if (stmtHash.length !== 32 || c0.length !== 32 || c1.length !== 32 || imageId.length !== 32 || members.length !== 160 || roots.length !== 512) throw new RangeError("cosign6: bad field length");
  return post(KIND.cosign6, concat(addr(member), stmtHash, c0, c1, members, roots, imageId, sig));
}

export function parseCosign6Body(body: Uint8Array): { member: string; statementHash: Uint8Array; c0: Uint8Array; c1: Uint8Array; members: Uint8Array; roots: Uint8Array; imageId: Uint8Array; sig: Uint8Array } {
  const r = new Reader(body);
  const out = { member: r.addr(), statementHash: r.bytes(32).slice(), c0: r.bytes(32).slice(), c1: r.bytes(32).slice(), members: r.bytes(160).slice(), roots: r.bytes(512).slice(), imageId: r.bytes(32).slice(), sig: r.bytes(SIG_LEN).slice() };
  r.done("co-signature v6");
  return out;
}

export function parseCosignBody(body: Uint8Array): { member: string; statementHash: Uint8Array; sig: Uint8Array } {
  const r = new Reader(body);
  const out = { member: r.addr(), statementHash: r.bytes(32).slice(), sig: r.bytes(SIG_LEN).slice() };
  r.done("co-signature");
  return out;
}

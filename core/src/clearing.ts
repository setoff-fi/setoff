// Replays a Setoff inbox (docs/PROTOCOL.md §3) into epochs: what the operator opened and stated, what members
// co-signed, what the watchtower attested, and — for whoever holds an epoch key — the sealed obligations and the
// statement they imply. Members, the watchtower and the web app all run this same code.
import type { EpochKey, SealKeyPair } from "@qorechain/qoreseal";
import { addr, bytesToHex, equalBytes, qorAddress, sha256 } from "./bytes.ts";
import {
  MAX_EPOCH_GROSS_UQOR, MAX_OBLIGATION_UQOR, cosignMessage, decodeAlert, decodeOpeningLoose, decodePaid, legacyCosignMessage, decodeStatement, encodeStatement, statementHash,
  verify, verifyObligation, decodeCard, type SealCard, type Alert, type Opening, type Paid, type SignedObligation, type Statement,
} from "./messages.ts";
import { obligationsHash, nets, paymentPlan } from "./netting.ts";
import { decodeProofCommitment, type ProofCommitment } from "./stark.ts";
import { KIND, openEpochKeyPost, openSealedObligation, sealedPostEpoch, parseCosign2Body, parseCosign3Body, parseCosign6Body, parseCosignBody, parseEpochKeyBody, parsePost, splitSigned } from "./posts.ts";
import { cosign2Message, cosign3Message } from "./messages.ts";
import { decodeNetproof, memberSlots, nettingCommitment } from "./stark/commitment.ts";
import { cosign6Message } from "./stark/commitment-v6.ts";

export interface InboxEntry {
  seq: bigint;
  height: bigint;
  poster: string;
  payload: Uint8Array;
}

export interface ReplayContext {
  chainId: string;
  rollupId: string;
  operator: string;
  watchtower: string;
  /** Every watchtower whose attestations and alerts count (defaults to `[watchtower]`). */
  watchtowers?: string[];
  /** Registered ML-DSA-87 public key of an account (undefined if none). */
  pqcKey(address: string): Promise<Uint8Array | undefined>;
  /** The reader's QoreSeal keys and address, to open epoch keys sent to it. */
  reader?: { address: string; keys: SealKeyPair };
  /** Epoch keys the reader already holds (e.g. the operator's own). */
  knownKeys?: EpochKey[];
  /** The ClearingCourt co-signatures name (§3.5). Without it, only co-signatures of the legacy form are read. */
  court?: string;
  /** Earlier courts whose co-signatures are still read (each co-signature records which court it names). */
  courts?: string[];
}

export type ObligationStatus = "valid" | "bad-signature" | "wrong-scope" | "not-members" | "duplicate-seq" | "self" | "overflow";

export interface SeenObligation {
  seq: bigint; // inbox position
  obligation: SignedObligation;
  status: ObligationStatus;
  /** The account that posted it: its debtor (debtor-posted, §3) or the operator (relayed). */
  poster: string;
}

export interface SeenStatement {
  seq: bigint;
  statement: Statement;
  bytes: Uint8Array;
  hash: Uint8Array;
  sig: Uint8Array;
  validSig: boolean;
}

export interface EpochView {
  epoch: bigint;
  opening?: Opening;
  openingSeq?: bigint;
  members: string[];
  readable: boolean; // the reader holds this epoch's key
  sealedPosts: bigint[]; // inbox positions of sealed posts of this epoch (known when readable)
  unreadableSealed: bigint[]; // sealed posts the reader could not attribute
  obligations: SeenObligation[];
  statements: SeenStatement[];
  expected?: { statement: Statement; bytes: Uint8Array; hash: Uint8Array };
  /** The operator's (first valid) statement matches what the obligations imply. */
  matches?: boolean;
  /** The statement equal to the one the obligations imply, if the operator published it (members co-sign this one). */
  agreed?: SeenStatement;
  equivocation?: [SeenStatement, SeenStatement];
  /**
   * `form` is "court" for a co-signature naming a known court, "legacy" for the pre-v4 form, "cosign2" for the court-v7
   * form that also signs the commitment C, the four member slots and the image ID (kind 10, §3.5), "cosign3" its
   * court-v8 form over eight member slots (kind 12).
   */
  cosigns: Map<string, Cosign>;
  /** The operator's netproof posts (kind 11): the C and image ID it stands behind for a statement of this epoch. */
  netproofs: { seq: bigint; statementHash: string; commitment: bigint; imageId: string; sig: Uint8Array }[];
  /** The commitment C (§3.13) recomputed by this reader from the obligations it opened (readable epochs only). */
  commitment?: bigint;
  paid: { seq: bigint; paid: Paid; valid: boolean; message: Uint8Array; sig: Uint8Array; by: string }[];
  /** STARK commitments the operator posted for this epoch (kind 9, §3.12), signature checked. */
  proofs: { seq: bigint; proof: ProofCommitment }[];
  alerts: { seq: bigint; alert: Alert; valid: boolean; by: string }[];
  /** The operator signed more than one opening for this epoch (only the first counts). */
  duplicateOpening?: boolean;
  /** An opening listing a member twice was signed for this epoch; it was ignored. */
  rejectedOpening?: boolean;
  /** The statement could not be recomputed (should not happen with the amount caps); `expected` is unset. */
  statementError?: string;
}

export interface Cosign {
  seq: bigint;
  valid: boolean;
  statementHash: string;
  sig: Uint8Array;
  form: "court" | "legacy" | "cosign2" | "cosign3" | "cosign6";
  court?: string;
  /** cosign6 only (court v11, NettingVerifierV6): C's second element and the 16 debt-set root elements signed. */
  commitment1?: bigint;
  roots?: bigint[];
  /** cosign2 / cosign3 only: the commitment, the member slots (qor1, "" for unused) and the image ID the member signed. */
  commitment?: bigint;
  members?: string[];
  imageId?: string;
}

export interface Replay {
  epochs: Map<bigint, EpochView>;
  /** Each member's latest valid seal card (its X25519 key for hybrid sealing), posted and signed by the member. */
  cards: Map<string, { seq: bigint; card: SealCard }>;
  epochKeys: EpochKey[];
  /** Entries that are not Setoff posts (qledger transfers, deposits, others). */
  other: InboxEntry[];
}

/** A trading member: listed in the opening with a qledger account (the watchtower and observers list all zeros). */
function isParty(v: EpochView, member: string): boolean {
  const m = v.opening?.members.find((x) => x.member === member);
  return !!m && m.accountId.some((b) => b !== 0);
}

function newEpoch(epoch: bigint): EpochView {
  return {
    epoch, members: [], readable: false, sealedPosts: [], unreadableSealed: [], obligations: [], statements: [],
    cosigns: new Map(), netproofs: [], paid: [], alerts: [], proofs: [],
  };
}

export async function replay(ctx: ReplayContext, entries: InboxEntry[]): Promise<Replay> {
  const epochs = new Map<bigint, EpochView>();
  const keys: EpochKey[] = [...(ctx.knownKeys ?? [])];
  const other: InboxEntry[] = [];
  const cards = new Map<string, { seq: bigint; card: SealCard }>();
  const keyCache = new Map<string, Uint8Array | undefined>();
  const pk = async (a: string) => {
    if (!keyCache.has(a)) keyCache.set(a, await ctx.pqcKey(a));
    return keyCache.get(a);
  };
  const ep = (e: bigint) => {
    let v = epochs.get(e);
    if (!v) epochs.set(e, (v = newEpoch(e)));
    return v;
  };
  const operatorKey = await pk(ctx.operator);
  const watchtowers = new Set(ctx.watchtowers ?? [ctx.watchtower]);
  let current: bigint | undefined;
  const seenSeq = new Map<bigint, Set<string>>(); // epoch -> "debtor/seq"
  const grossOf = new Map<bigint, bigint>(); // epoch -> gross of valid obligations so far

  for (const e of entries) {
    const p = parsePost(e.payload);
    if (!p) {
      other.push(e);
      continue;
    }
    try {
      switch (p.kind) {
        case KIND.open: {
          if (e.poster !== ctx.operator || !operatorKey) break;
          const { message, sig } = splitSigned(p.body);
          if (!verify(operatorKey, message, sig)) break;
          const { opening: o, duplicateMembers } = decodeOpeningLoose(message);
          if (o.chainId !== ctx.chainId || o.rollupId !== ctx.rollupId) break;
          const v = ep(o.epoch);
          if (duplicateMembers) {
            // A member listed twice could get two settlement accounts: the opening is void.
            v.rejectedOpening = true;
            break;
          }
          if (v.opening) {
            v.duplicateOpening = true; // first opening wins
            break;
          }
          v.opening = o;
          v.openingSeq = e.seq;
          v.members = o.members.map((m) => m.member);
          current = o.epoch;
          break;
        }
        case KIND.epochKey: {
          if (e.poster !== ctx.operator || !ctx.reader) break;
          const { member } = parseEpochKeyBody(p.body);
          if (member !== ctx.reader.address) break;
          const k = openEpochKeyPost({ chainId: ctx.chainId, rollupId: ctx.rollupId, body: p.body, keys: ctx.reader.keys });
          if (!keys.some((x) => x.epoch === k.epoch)) keys.push(k);
          break;
        }
        case KIND.sealed: {
          // A sealed obligation is posted by its debtor from its own account (§3), or relayed by the operator (every
          // epoch before debtor posting, and still accepted). A post by anyone else, or a member's post of an
          // obligation it does not owe, is ignored: nobody but the debtor and the operator can add to an epoch.
          const byOperator = e.poster === ctx.operator;
          const headerEpoch = sealedPostEpoch(p.body) ?? current;
          if (!byOperator && !(headerEpoch !== undefined && isParty(ep(headerEpoch), e.poster))) break;
          let opened;
          try {
            opened = openSealedObligation({ rollupId: ctx.rollupId, body: p.body, keys });
          } catch {
            if (headerEpoch !== undefined) ep(headerEpoch).unreadableSealed.push(e.seq);
            break;
          }
          if (!byOperator && opened.obligation.debtor !== e.poster) break;
          const v = ep(opened.epoch);
          v.readable = true;
          v.sealedPosts.push(e.seq);
          const o = opened.obligation;
          let status: ObligationStatus = "valid";
          const key = `${o.debtor}/${o.seq}`;
          const seen = seenSeq.get(opened.epoch) ?? new Set<string>();
          seenSeq.set(opened.epoch, seen);
          if (o.chainId !== ctx.chainId || o.rollupId !== ctx.rollupId || o.epoch !== opened.epoch) status = "wrong-scope";
          else if (o.debtor === o.creditor) status = "self";
          else if (!isParty(v, o.debtor) || !isParty(v, o.creditor)) status = "not-members";
          else if (seen.has(key)) status = "duplicate-seq";
          else {
            const dk = await pk(o.debtor);
            // v2 (§3.2): the debtor signed the obligation's leaf, which needs the trading members and the epoch key
            const ek = keys.find((k) => k.epoch === opened.epoch)?.key;
            let ctx;
            try {
              ctx = o.version === 2 && v.opening && ek ? { slots: memberSlots(v.opening), epochKey: ek } : undefined;
            } catch {
              ctx = undefined;
            }
            if (!dk || !verifyObligation(o, dk, ctx)) status = "bad-signature";
          }
          if (status === "valid") {
            const gross = (grossOf.get(opened.epoch) ?? 0n) + o.amount;
            if (o.amount > MAX_OBLIGATION_UQOR || gross > MAX_EPOCH_GROSS_UQOR) status = "overflow";
            else grossOf.set(opened.epoch, gross);
          }
          if (status === "valid") seen.add(key);
          // An obligation counts only if posted before the epoch's first statement.
          if (v.statements.length > 0 && status === "valid") status = "wrong-scope";
          v.obligations.push({ seq: e.seq, obligation: o, status, poster: e.poster });
          break;
        }
        case KIND.statement: {
          if (e.poster !== ctx.operator || !operatorKey) break;
          const { message, sig } = splitSigned(p.body);
          const s = decodeStatement(message);
          if (s.chainId !== ctx.chainId || s.rollupId !== ctx.rollupId) break;
          const v = ep(s.epoch);
          const seen: SeenStatement = { seq: e.seq, statement: s, bytes: message.slice(), hash: statementHash(message), sig: sig.slice(), validSig: verify(operatorKey, message, sig) };
          if (!seen.validSig) break;
          const prior = v.statements.find((x) => !equalBytes(x.hash, seen.hash));
          if (prior && !v.equivocation) v.equivocation = [prior, seen];
          v.statements.push(seen);
          break;
        }
        case KIND.cosign: {
          const c = parseCosignBody(p.body);
          if (c.member !== e.poster) break;
          const mk = await pk(c.member);
          const candidates = [ctx.court, ...(ctx.courts ?? [])].filter((x): x is string => !!x);
          const named = mk ? candidates.find((ct) => verify(mk, cosignMessage(c.statementHash, ct), c.sig)) : undefined;
          const valid = !!named || (!!mk && verify(mk, legacyCosignMessage(c.statementHash), c.sig));
          const form = named ? "court" : "legacy";
          for (const v of epochs.values()) {
            if (v.statements.some((s) => equalBytes(s.hash, c.statementHash))) {
              if (!v.cosigns.has(c.member) || valid) v.cosigns.set(c.member, { seq: e.seq, valid, statementHash: bytesToHex(c.statementHash), sig: c.sig, form, court: named });
            }
          }
          break;
        }
        case KIND.cosign2:
        case KIND.cosign3: {
          // cosign2 (court v7, four member slots) and cosign3 (court v8, eight): the same reading
          const v3 = p.kind === KIND.cosign3;
          const c = v3 ? parseCosign3Body(p.body) : parseCosign2Body(p.body);
          if (c.member !== e.poster) break;
          const mk = await pk(c.member);
          const commitment = BigInt(`0x${bytesToHex(c.commitment)}`);
          const candidates = [ctx.court, ...(ctx.courts ?? [])].filter((x): x is string => !!x);
          const slots = Array.from({ length: v3 ? 8 : 4 }, (_, i) => c.members.slice(20 * i, 20 * i + 20));
          const messageOf = v3 ? cosign3Message : cosign2Message;
          const named = mk ? candidates.find((ct) => verify(mk, messageOf(c.statementHash, ct, commitment, slots, c.imageId), c.sig)) : undefined;
          for (const v of epochs.values()) {
            if (!v.statements.some((s) => equalBytes(s.hash, c.statementHash))) continue;
            // A valid co-signature replaces any earlier one of the member (a v7 co-signature after a v6 one).
            const prev = v.cosigns.get(c.member);
            if (!prev || named || !prev.valid) {
              v.cosigns.set(c.member, { seq: e.seq, valid: !!named, statementHash: bytesToHex(c.statementHash), sig: c.sig, form: v3 ? "cosign3" : "cosign2", court: named, commitment, members: slots.map((m) => (m.some((b) => b !== 0) ? qorAddress(m) : "")), imageId: bytesToHex(c.imageId) });
            }
          }
          break;
        }
        case KIND.cosign6: {
          // cosign6 (court v11, NettingVerifierV6): C (two elements), eight member slots and every slot's debt-set root
          const c = parseCosign6Body(p.body);
          if (c.member !== e.poster) break;
          const mk = await pk(c.member);
          const big = (b: Uint8Array) => BigInt(`0x${bytesToHex(b)}`);
          const c0 = big(c.c0), c1 = big(c.c1);
          const roots = Array.from({ length: 16 }, (_, i) => big(c.roots.subarray(32 * i, 32 * i + 32)));
          const slots = Array.from({ length: 8 }, (_, i) => c.members.slice(20 * i, 20 * i + 20));
          const candidates = [ctx.court, ...(ctx.courts ?? [])].filter((x): x is string => !!x);
          const named = mk ? candidates.find((ct) => verify(mk, cosign6Message(addr(ct), c.statementHash, [c0, c1], slots, roots, c.imageId), c.sig)) : undefined;
          for (const v of epochs.values()) {
            if (!v.statements.some((s) => equalBytes(s.hash, c.statementHash))) continue;
            const prev = v.cosigns.get(c.member);
            if (!prev || named || !prev.valid) {
              v.cosigns.set(c.member, { seq: e.seq, valid: !!named, statementHash: bytesToHex(c.statementHash), sig: c.sig, form: "cosign6", court: named, commitment: c0, commitment1: c1, roots, members: slots.map((m) => (m.some((b) => b !== 0) ? qorAddress(m) : "")), imageId: bytesToHex(c.imageId) });
            }
          }
          break;
        }
        case KIND.netproof: {
          if (e.poster !== ctx.operator || !operatorKey) break;
          const { message, sig } = splitSigned(p.body);
          const np = decodeNetproof(message);
          if (!verify(operatorKey, message, sig)) break;
          for (const v of epochs.values()) {
            if (v.statements.some((s) => equalBytes(s.hash, np.statementHash))) {
              v.netproofs.push({ seq: e.seq, statementHash: bytesToHex(np.statementHash), commitment: np.commitment, imageId: bytesToHex(np.imageId), sig: sig.slice() });
            }
          }
          break;
        }
        case KIND.paid: {
          const wk = watchtowers.has(e.poster) ? await pk(e.poster) : undefined;
          if (!wk) break;
          const { message, sig } = splitSigned(p.body);
          const paid = decodePaid(message);
          const valid = verify(wk, message, sig);
          for (const v of epochs.values()) if (v.statements.some((s) => equalBytes(s.hash, paid.statementHash))) v.paid.push({ seq: e.seq, paid, valid, message: message.slice(), sig: sig.slice(), by: e.poster });
          break;
        }
        case KIND.card: {
          const { message, sig } = splitSigned(p.body);
          const card = decodeCard(message);
          if (card.member !== e.poster || card.chainId !== ctx.chainId || card.rollupId !== ctx.rollupId) break;
          const mk = await pk(card.member);
          if (mk && verify(mk, message, sig)) cards.set(card.member, { seq: e.seq, card });
          break;
        }
        case KIND.proof: {
          if (e.poster !== ctx.operator || !operatorKey) break;
          const { message, sig } = splitSigned(p.body);
          const proof = decodeProofCommitment(message);
          if (proof.chainId !== ctx.chainId || proof.rollupId !== ctx.rollupId || !verify(operatorKey, message, sig)) break;
          ep(proof.epoch).proofs.push({ seq: e.seq, proof });
          break;
        }
        case KIND.alert: {
          const wk = watchtowers.has(e.poster) ? await pk(e.poster) : undefined;
          if (!wk) break;
          const { message, sig } = splitSigned(p.body);
          const alert = decodeAlert(message);
          if (alert.chainId !== ctx.chainId || alert.rollupId !== ctx.rollupId) break;
          ep(alert.epoch).alerts.push({ seq: e.seq, alert, valid: verify(wk, message, sig), by: e.poster });
          break;
        }
        default:
          other.push(e);
      }
    } catch {
      // A malformed Setoff post is ignored, like any other garbage in the inbox.
    }
  }

  for (const v of epochs.values()) {
    if (!v.opening || !v.readable) continue;
    const valid = v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation);
    let bytes: Uint8Array, st: Statement;
    try {
      // One epoch that cannot be encoded must not stop the replay of the others.
      st = {
        chainId: ctx.chainId, rollupId: ctx.rollupId, epoch: v.epoch, settleBy: v.opening.settleBy,
        obligationsHash: obligationsHash(valid), count: valid.length, payments: paymentPlan(nets(valid)),
      };
      bytes = encodeStatement(st);
    } catch (err) {
      v.statementError = (err as Error).message;
      continue;
    }
    v.expected = { statement: st, bytes, hash: sha256(bytes) };
    const first = v.statements[0];
    if (first) v.matches = equalBytes(first.hash, v.expected.hash);
    v.agreed = v.statements.find((s) => equalBytes(s.hash, v.expected!.hash));
    const key = keys.find((k) => k.epoch === v.epoch)?.key;
    if (key) {
      try {
        v.commitment = nettingCommitment(v.opening, valid, key);
      } catch {
        // more than 64 obligations or 8 trading members: outside the netting proof (v3)
      }
    }
  }
  return { epochs, epochKeys: keys, other, cards };
}

/** Build the statement the operator should publish for an epoch, from the obligations it relayed. */
export function buildStatement(args: { chainId: string; rollupId: string; opening: Opening; obligations: SignedObligation[] }): { statement: Statement; bytes: Uint8Array } {
  const st: Statement = {
    chainId: args.chainId, rollupId: args.rollupId, epoch: args.opening.epoch, settleBy: args.opening.settleBy,
    obligationsHash: obligationsHash(args.obligations), count: args.obligations.length,
    payments: paymentPlan(nets(args.obligations)),
  };
  return { statement: st, bytes: encodeStatement(st) };
}

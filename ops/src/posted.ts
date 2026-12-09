// Who posted each obligation that NettingVerifierV5 proved, read with no key (`npm run judge`, docs:numbers).
//
// Since debtor posting (PROTOCOL §3) each debtor posts its sealed obligation to the inbox from its own account, so
// the operator relays nothing and cannot drop one unseen. What anyone can check without the epoch key: every proven
// obligation slot names its debtor (the `LeafAttested` events of DebtorSignatures, one per slot, checked with
// pqcVerify), every sealed post names its epoch in its clear QoreSeal header, and the inbox names each post's poster.
// So for each V5 epoch and each debtor: the slots proven for that debtor, and the sealed posts of that epoch that the
// same account posted before the epoch's statement. A slot counts as posted by its own debtor while that debtor has
// at least as many such posts as slots. Which post holds which leaf, and the amounts, stay sealed: matching a leaf to
// its ciphertext needs the epoch key (a member's replay does that, and refuses to co-sign a statement that omits one).
// NettingVerifierV6 (court v11) names no slot's debtor: for its epochs a proven obligation counts as posted by its own
// debtor when the epoch's sealed posts before the statement all come from trading members' own accounts (none relayed
// by the operator) and are as many as the proven obligations; which member owes which slot is not on chain (each
// member's cosign6 over its debt-set root, computed from its own outbox, covers its own debts).
import { parseAbiItem, type Hex, type PublicClient } from "viem";
import { KIND, evmAddress, parsePost, sealedPostEpoch, type InboxEntry, type Replay } from "@setoff/core";

export interface PostedEpoch {
  epoch: number;
  /** Proven obligation slots (NettingProven count) and those covered by a sealed post of their own debtor. */
  slots: number;
  byDebtor: number;
  /** Sealed posts of the epoch before its statement, by the operator (relayed) and by trading members (debtor-posted). */
  relayedPosts: number;
  memberPosts: number;
}

export interface Posting {
  epochs: PostedEpoch[];
  /** The first V5 epoch from which every proven epoch has all its obligations posted by their own debtor. */
  since?: number;
  /** Obligations of the epochs from `since` on, and how many of them their own debtor posted. */
  obligations: number;
  posted: number;
}

/** Proven V5 epochs with their slots' debtors (EVM addresses, one entry per slot), from the chain. */
export async function provenSlots(evm: PublicClient, dep: { nettingVerifierV5?: { address: string; block?: number }; debtorSignatures?: { address: string; block?: number }; nettingVerifierV6?: { address: string; block?: number }; nettingVerifierV7?: { address: string; block?: number } }) {
  const np = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter)");
  const la = parseAbiItem("event LeafAttested(uint64 indexed epoch, address indexed debtor, uint256 leaf, bytes32 keyHash)");
  const out = new Map<number, { count: number; statementHash: string; debtors: Map<string, Set<string>>; v6?: boolean }>();
  if (!dep.nettingVerifierV5?.address || !dep.debtorSignatures?.address) return out;
  const from = BigInt(Math.min(dep.nettingVerifierV5.block ?? 0, dep.debtorSignatures.block ?? dep.nettingVerifierV5.block ?? 0));
  const tip = await evm.getBlockNumber();
  const leaves: { epoch: number; debtor: string; leaf: string }[] = [];
  for (let a = from; a <= tip; a += 10_000n) {
    const b = a + 9_999n > tip ? tip : a + 9_999n;
    for (const l of await evm.getLogs({ address: dep.nettingVerifierV5.address as Hex, event: np, fromBlock: a, toBlock: b })) out.set(Number(l.args.epoch), { count: Number(l.args.count), statementHash: String(l.args.statementHash), debtors: new Map() });
    for (const l of await evm.getLogs({ address: dep.debtorSignatures.address as Hex, event: la, fromBlock: a, toBlock: b })) leaves.push({ epoch: Number(l.args.epoch), debtor: String(l.args.debtor).toLowerCase(), leaf: String(l.args.leaf) });
  }
  // V6 and V7 (V6's proof over several transactions): the same event, no slot's debtor
  for (const nv of [dep.nettingVerifierV6, dep.nettingVerifierV7]) {
    if (!nv?.address) continue;
    const np6 = parseAbiItem("event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint256 commitment1, uint32 count, address submitter)");
    for (let a = BigInt(nv.block ?? 0); a <= tip; a += 10_000n) {
      const b = a + 9_999n > tip ? tip : a + 9_999n;
      for (const l of await evm.getLogs({ address: nv.address as Hex, event: np6, fromBlock: a, toBlock: b })) out.set(Number(l.args.epoch), { count: Number(l.args.count), statementHash: String(l.args.statementHash), debtors: new Map(), v6: true });
    }
  }
  for (const { epoch, debtor, leaf } of leaves) {
    const e = out.get(epoch);
    if (!e) continue;
    if (!e.debtors.has(debtor)) e.debtors.set(debtor, new Set());
    e.debtors.get(debtor)!.add(leaf);
  }
  return out;
}

/** For every proven V5 epoch: its slots, and how many of them a sealed post by the slot's own debtor covers. */
export function posting(entries: InboxEntry[], outside: Replay, operator: string, proven: Awaited<ReturnType<typeof provenSlots>>): Posting {
  const epochs: PostedEpoch[] = [];
  for (const [epoch, p] of [...proven].sort((a, b) => a[0] - b[0])) {
    const v = outside.epochs.get(BigInt(epoch));
    const until = v?.statements[0]?.seq;
    const posts = new Map<string, number>();
    let relayedPosts = 0, memberPosts = 0;
    for (const e of entries) {
      if (until !== undefined && e.seq >= until) break;
      const post = parsePost(e.payload);
      if (post?.kind !== KIND.sealed || sealedPostEpoch(post.body) !== BigInt(epoch)) continue;
      if (e.poster === operator) {
        relayedPosts++;
        continue;
      }
      memberPosts++;
      const who = evmAddress(e.poster).toLowerCase();
      posts.set(who, (posts.get(who) ?? 0) + 1);
    }
    // The slots as proven: one leaf per slot. If the events held more leaves than the proof's count (a refused attempt
    // attested some first), only `count` slots are counted.
    let slots = 0, byDebtor = 0;
    for (const [debtor, set] of p.debtors) {
      slots += set.size;
      byDebtor += Math.min(set.size, posts.get(debtor) ?? 0);
    }
    if (slots > p.count) byDebtor = Math.min(byDebtor, p.count);
    // V6: no slot names its debtor; every sealed post from a trading member's own account, none relayed
    if (p.v6) byDebtor = relayedPosts === 0 ? Math.min(p.count, memberPosts) : 0;
    epochs.push({ epoch, slots: p.count, byDebtor, relayedPosts, memberPosts });
  }
  // `since`: the first epoch of the run of fully debtor-posted epochs that reaches the newest proven one.
  let since: number | undefined;
  for (let i = epochs.length - 1; i >= 0 && epochs[i].slots > 0 && epochs[i].byDebtor === epochs[i].slots; i--) since = epochs[i].epoch;
  const tail = since === undefined ? [] : epochs.filter((e) => e.epoch >= since!);
  return { epochs, since, obligations: tail.reduce((n, e) => n + e.slots, 0), posted: tail.reduce((n, e) => n + e.byDebtor, 0) };
}

/** One line for `npm run judge`. */
export function postingLine(p: Posting): string {
  const relayed = p.epochs.filter((e) => p.since === undefined || e.epoch < p.since);
  const head = p.since === undefined
    ? "no V5 epoch yet has every obligation posted by its own debtor"
    : `${p.posted} of ${p.obligations} obligations posted by their own debtor since epoch ${p.since} (each proven slot's debtor, from LeafAttested, has a sealed post of that epoch from its own account before the statement)`;
  const before = relayed.length ? `; epochs ${relayed[0].epoch}–${relayed[relayed.length - 1].epoch}: ${relayed.reduce((n, e) => n + e.slots, 0)} obligations, ${relayed.reduce((n, e) => n + e.relayedPosts, 0)} sealed posts relayed by the operator` : "";
  return head + before;
}

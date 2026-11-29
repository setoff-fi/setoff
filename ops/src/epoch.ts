// Run a Setoff clearing epoch on the testnet, one step per command.
//
//   tsx src/epoch.ts open [settleInSeconds]        operator opens the next epoch and sends each member its key
//   tsx src/epoch.ts oblige <debtor> <creditor> <qor> [memo]
//                                                  the debtor signs an obligation, the operator relays it sealed
//   tsx src/epoch.ts oblige-batch <file.json>     many obligations ({debtor, creditor, qor, memo}[]) with one replay
//   tsx src/epoch.ts close                         operator publishes the statement for the open epoch
//   tsx src/epoch.ts cosign <member>               the member recomputes the statement and (court v7/v8) the commitment
//                                                  C itself, then co-signs it (cosign2 for court v7, kind 10; cosign3 for
//                                                  court v8, kind 12)
//   tsx src/epoch.ts deposit <member> <qor>        member deposits L1 QOR into its qledger account
//   tsx src/epoch.ts pay <member>                  member pays its part of the plan with qledger transfers
//   tsx src/epoch.ts batch                         operator submits the next batch (anchored with ML-DSA-87)
//   tsx src/epoch.ts status [role]                 replay the inbox as a role (default: outsider)
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { deriveSealKeys, openEpochKey, recipientOf, sealEpochKey, validateMlkemPublicKey, type EpochKey, type SealRecipient } from "@qorechain/qoreseal";
import { createHash } from "node:crypto";
import { sha3_256 } from "@noble/hashes/sha3";
import { signQledgerTx, encodeQledgerTx } from "@qorechain/rdk";
import {
  KIND, buildStatement, cosignMessage, cosignPost, cosign2Message, cosign2Post, cosign3Message, cosign3Post, encodeOpening, epochKeyPost, memberSlotBytes, post, replay,
  sealedObligationPost, sign, signObligation, signObligationV2, signedBody, statementHash, bytesToHex, encodeStatement, encodeCard, equalBytes, hexToBytes,
  type Opening, type Replay,
} from "@setoff/core";
import { MEMBERS as MEMBERS_V2, MEMBERS_V3, SLOTS as SLOTS_V2, SLOTS_V3, feBytes, memberSlots, nettingCommitment, netproofMessage } from "@setoff/core/stark";
import { CHAIN_ID, connectRole, rdk, type RoleAccount } from "./chain.ts";

/** The ClearingCourt that co-signatures name (§3.5): COURT=0x… to co-sign for another one. */
const DEPLOYMENT = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
export const COURT: string = process.env.COURT ?? DEPLOYMENT.clearingCourt;
/** Every other court of this deployment (clearingCourtV2 … V6): their co-signatures are still read, each tagged with its court. */
export const EARLIER_COURTS: string[] = Object.keys(DEPLOYMENT)
  .filter((k) => /^clearingCourtV\d+$/.test(k))
  .sort((a, b) => Number(b.slice(13)) - Number(a.slice(13)))
  .map((k) => DEPLOYMENT[k]?.address as string | undefined)
  .filter((a): a is string => !!a && a.toLowerCase() !== COURT.toLowerCase());
import { loadMnemonic, roleIndex, roleKeys, type Role } from "./keys.ts";
import { pqcKey, readInbox, ledgerAt } from "./inbox.ts";
import { submitNextBatch } from "./sequencer.ts";
import { TRADING } from "./personas.ts";
import { log } from "./util.ts";

export const ROLLUP_ID = process.env.ROLLUP_ID ?? "setoff-1";
/** Court v7 (cosign2 co-signatures, NettingVerifierV2) applies from its firstEpoch, when COURT is that court. */
const V7 = DEPLOYMENT.clearingCourtV7 as { address: string; firstEpoch: number } | undefined;
const isV7Epoch = (epoch: bigint) => !!V7 && V7.address.toLowerCase() === COURT.toLowerCase() && epoch >= BigInt(V7.firstEpoch);
/**
 * Courts v8 and v9 (cosign3 over eight member slots; NettingVerifierV3 / V4, 8 members and 64 obligations) apply from
 * their firstEpoch when COURT is that court.
 */
const V8 = [DEPLOYMENT.clearingCourtV10, DEPLOYMENT.clearingCourtV9, DEPLOYMENT.clearingCourtV8].find((c) => c?.address?.toLowerCase() === COURT.toLowerCase()) as
  | { address: string; firstEpoch: number }
  | undefined;
const LIVE_V8 = !!V8;
const isV8Epoch = (epoch: bigint) => LIVE_V8 && epoch >= BigInt(V8!.firstEpoch);
/**
 * Court v10 (NettingVerifierV5): from its firstEpoch, obligations are v2 (§3.2): the debtor signs the obligation's leaf
 * (stark/leaf.ts), which the chain checks for every obligation of a proof.
 */
const V10 = DEPLOYMENT.clearingCourtV10 as { address: string; firstEpoch: number } | undefined;
const isV10Epoch = (epoch: bigint) => !!V10 && V10.address.toLowerCase() === COURT.toLowerCase() && epoch >= BigInt(V10.firstEpoch);
/** Signs an obligation as v1, or v2 in court v10's epochs (needs the opening's trading members and the epoch key). */
function signFor(o: Parameters<typeof signObligation>[0], secretKey: Uint8Array, opening: Opening, epochKey: Uint8Array) {
  return isV10Epoch(o.epoch) ? signObligationV2(o, secretKey, { slots: memberSlots(opening), epochKey }) : signObligation(o, secretKey);
}
/**
 * The netting proof's capacity (audit M-1): 8 trading members and 64 valid obligations per epoch when the live court is
 * v8 (NettingVerifierV3), 4 and 16 before. An epoch the proof cannot cover could never be enforced by the court.
 */
export const PROOF_MEMBERS = LIVE_V8 ? MEMBERS_V3 : MEMBERS_V2;
export const PROOF_SLOTS = LIVE_V8 ? SLOTS_V3 : SLOTS_V2;
const IMAGE_ID = () => hexToBytes(readFileSync(new URL("../../prover/ONCHAIN_IMAGE_ID", import.meta.url), "utf8").trim());
// Trading members of the next epoch: the scenario's members (deployments/personas.json, src/personas.ts), or
// MEMBERS=member-a,member-b,… for another set.
const MEMBERS = (process.env.MEMBERS?.split(",") ?? TRADING) as Role[];
// Non-trading readers. The observer's seal seed is published so anyone can open demo epochs; OBSERVERS= (empty)
// opens a confidential epoch that only the trading members and the watchtowers can read.
const OBSERVERS = (process.env.OBSERVERS === undefined ? ["observer"] : process.env.OBSERVERS.split(",").filter(Boolean)) as Role[];
const QOR = 1_000_000n;

// The operator's epoch keys never leave this machine (they open every sealed post of the epoch).
const KEYS_FILE = join(homedir(), ".config", "setoff", `${ROLLUP_ID}.epoch-keys.json`);
// The operator's epoch keys at rest are sealed to the operator's own ML-KEM-1024 key (QoreSeal, one envelope per
// epoch), so the file alone does not open any epoch. A plaintext file from an earlier version is read once and
// rewritten sealed.
const STORE_PURPOSE = `setoff-operator-key-store:${ROLLUP_ID}`;
function operatorSeal() {
  return deriveSealKeys({ mnemonic: loadMnemonic(), index: roleIndex("operator") });
}
function loadKeys(): EpochKey[] {
  if (!existsSync(KEYS_FILE)) return [];
  const raw = JSON.parse(readFileSync(KEYS_FILE, "utf8")) as { version?: number; envelopes?: string[] } | { epoch: string; key: string }[];
  if (Array.isArray(raw)) {
    const keys = raw.map((k) => ({ epoch: BigInt(k.epoch), key: Buffer.from(k.key, "hex") }));
    saveKeys(keys); // migrate to the sealed form
    return keys;
  }
  const keys = operatorSeal();
  return (raw.envelopes ?? []).map((e) => openEpochKey({ chainId: CHAIN_ID, purpose: STORE_PURPOSE, envelope: Buffer.from(e, "base64"), keys }));
}
function saveKeys(keys: EpochKey[]) {
  const recipient = recipientOf(operatorSeal());
  const envelopes = keys.map((epochKey) => Buffer.from(sealEpochKey({ chainId: CHAIN_ID, purpose: STORE_PURPOSE, epochKey, recipients: [recipient], mode: "mlkem" })).toString("base64"));
  writeFileSync(KEYS_FILE, JSON.stringify({ version: 2, sealedTo: "operator ML-KEM-1024", envelopes }), { mode: 0o600 });
}

export const WATCHTOWERS: Role[] = ["watchtower", "watchtower-2", "watchtower-3", "watchtower-4"];

async function addresses() {
  const r = async (role: Role) => (await roleKeys(role)).address;
  return { operator: await r("operator"), watchtower: await r("watchtower"), watchtowers: await Promise.all(WATCHTOWERS.map(r)) };
}

export async function replayAs(role?: Role): Promise<Replay> {
  const { operator, watchtower, watchtowers } = await addresses();
  const reader = role && role !== "operator" ? await roleKeys(role) : undefined;
  return replay(
    {
      chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator, watchtower, watchtowers, pqcKey,
      reader: reader ? { address: reader.address, keys: reader.seal } : undefined,
      knownKeys: role === "operator" ? loadKeys() : undefined,
      court: COURT,
      courts: EARLIER_COURTS,
    },
    await readInbox(ROLLUP_ID),
  );
}

async function postAs(acc: RoleAccount, payload: Uint8Array, what: string) {
  const res = await acc.rollup.postRollupData({ rollupId: ROLLUP_ID, data: payload });
  if (res.code !== 0) throw new Error(`${what}: ${res.rawLog}`);
  log(`${acc.keys.role} posted ${what} (${payload.length} B) ${res.transactionHash}`);
  return res.transactionHash;
}

function latestEpoch(r: Replay): bigint | undefined {
  return [...r.epochs.keys()].filter((e) => r.epochs.get(e)!.opening).sort((a, b) => (a < b ? 1 : -1))[0];
}

async function open(settleIn = 7200) {
  const op = await connectRole("operator");
  const r = await replayAs("operator");
  const epoch = (latestEpoch(r) ?? 0n) + 1n;
  // Capacity (audit M-1): the netting proof covers at most PROOF_MEMBERS trading members (8 with court v8, 4 before),
  // and an epoch it cannot prove cannot be enforced by the court, so the operator never opens a larger one.
  if (MEMBERS.length > PROOF_MEMBERS) throw new Error(`an epoch has at most ${PROOF_MEMBERS} trading members (the netting proof's capacity)`);
  const members = await Promise.all(MEMBERS.map((m) => roleKeys(m)));
  const wts = await Promise.all(WATCHTOWERS.map((w) => roleKeys(w)));
  const observers = await Promise.all(OBSERVERS.map((m) => roleKeys(m)));
  const opening: Opening = {
    chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch, settleBy: BigInt(Math.floor(Date.now() / 1000) + settleIn),
    members: [
      ...members.map((m) => ({ member: m.address, accountId: m.qledger.accountId })),
      ...[...wts, ...observers].map((m) => ({ member: m.address, accountId: new Uint8Array(32) })),
    ],
  };
  const bytes = encodeOpening(opening);
  await postAs(op, post(KIND.open, signedBody(bytes, sign(op.pqcKeypair.secretKey, bytes))), `EPOCH_OPEN ${epoch}`);
  const epochKey: EpochKey = { epoch, key: randomBytes(32) };
  saveKeys([...loadKeys().filter((k) => k.epoch !== epoch), epochKey]);
  for (const m of [...members, ...wts, ...observers]) {
    // The operator seals to the ML-KEM-1024 key each member registered on chain (x/rdk KEM registry), never to a key
    // it holds or derives itself: a member who has not registered a key cannot be added to an epoch.
    const registered = await registeredRecipient(m.address);
    const card = r.cards.get(m.address)?.card;
    const cardMatches = !!card && equalBytes(card.mlkemSha3, sha3_256(registered.mlkemPublicKey));
    const recipient: SealRecipient = cardMatches ? { ...registered, x25519PublicKey: card!.x25519 } : registered;
    await postAs(op, epochKeyPost({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, epochKey, member: m.address, recipient }), `EPOCH_KEY ${epoch} → ${m.role} (${cardMatches ? "hybrid ML-KEM-1024 + X25519" : "ML-KEM-1024"}, registry key ${fingerprint(recipient.mlkemPublicKey)})`);
  }
}

/** The member's ML-KEM-1024 encapsulation key as registered on chain; throws if there is none or it is malformed. */
export async function registeredRecipient(address: string): Promise<SealRecipient> {
  const k = await rdk.rest.getKemKey(address);
  // algorithm 2 = ML-KEM-1024 in the PQC module (the same check as the RDK's getPrivateRollupRecipients).
  if (!k || k.algorithmId !== 2 || !k.publicKey) throw new Error(`${address} has no ML-KEM-1024 key in the KEM registry`);
  const mlkemPublicKey = Uint8Array.from(Buffer.from(k.publicKey, "hex"));
  validateMlkemPublicKey(mlkemPublicKey);
  return { mlkemPublicKey };
}

const fingerprint = (k: Uint8Array) => createHash("sha3-256").update(k).digest("hex").slice(0, 12);

/** A member publishes its seal card: its X25519 key, bound to its registered ML-KEM-1024 key, signed ML-DSA-87. */
async function card(role: Role) {
  const acc = await connectRole(role);
  const registered = await registeredRecipient(acc.address);
  const message = encodeCard({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, member: acc.address, x25519: acc.keys.seal.x25519PublicKey, mlkemSha3: sha3_256(registered.mlkemPublicKey) });
  await postAs(acc, post(KIND.card, signedBody(message, sign(acc.pqcKeypair.secretKey, message))), `CARD ${role} (X25519 ${Buffer.from(acc.keys.seal.x25519PublicKey).toString("hex").slice(0, 12)}…)`);
}

async function oblige(debtorRole: Role, creditorRole: Role, qor: string, memo = "") {
  const r = await replayAs("operator");
  const epoch = latestEpoch(r);
  if (epoch === undefined) throw new Error("no open epoch");
  const v = r.epochs.get(epoch)!;
  if (v.statements.length) throw new Error(`epoch ${epoch} is closed`);
  // Capacity (audit M-1): at most PROOF_SLOTS valid obligations per epoch (64 with court v8, 16 before); the operator
  // relays the next one into the next epoch (here: refuses it, and the debtor signs it again for the next epoch).
  const valid = v.obligations.filter((o) => o.status === "valid").length;
  if (valid >= PROOF_SLOTS) throw new Error(`epoch ${epoch} already holds ${PROOF_SLOTS} obligations (the netting proof's capacity): oblige into the next epoch`);
  const debtor = await connectRole(debtorRole);
  const creditor = await roleKeys(creditorRole);
  const seq = BigInt(v.obligations.filter((o) => o.obligation.debtor === debtor.address).length + 1);
  const amount = BigInt(Math.round(Number(qor) * 1e6));
  // The debtor holds the epoch key (its EPOCH_KEY post); on this one-machine testnet the operator's copy is the same key.
  const obligation = signFor({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch, seq, debtor: debtor.address, creditor: creditor.address, amount, memo }, debtor.pqcKeypair.secretKey, v.opening!, loadKeys().find((k) => k.epoch === epoch)!.key);
  // The debtor hands the signed obligation to the operator, who relays it sealed under the epoch key.
  const op = await connectRole("operator");
  const epochKey = loadKeys().find((k) => k.epoch === epoch)!;
  await postAs(op, sealedObligationPost({ rollupId: ROLLUP_ID, epochKey, index: v.sealedPosts.length, obligation }), `SEALED obligation (${debtorRole} owes ${creditorRole})`);
}

/**
 * Many obligations into the open epoch with one replay: `file` is a JSON list of {debtor, creditor, qor, memo}. Each is
 * signed by its debtor and relayed sealed by the operator, exactly as `oblige` does one (same capacity rule).
 */
async function obligeBatch(file: string) {
  const list = JSON.parse(readFileSync(file, "utf8")) as { debtor: Role; creditor: Role; qor: string; memo?: string }[];
  const r = await replayAs("operator");
  const epoch = latestEpoch(r);
  if (epoch === undefined) throw new Error("no open epoch");
  const v = r.epochs.get(epoch)!;
  if (v.statements.length) throw new Error(`epoch ${epoch} is closed`);
  const valid = v.obligations.filter((o) => o.status === "valid").length;
  if (valid + list.length > PROOF_SLOTS) throw new Error(`epoch ${epoch} would hold ${valid + list.length} obligations, past the netting proof's capacity (${PROOF_SLOTS})`);
  const op = await connectRole("operator");
  const epochKey = loadKeys().find((k) => k.epoch === epoch)!;
  const accounts = new Map<Role, Awaited<ReturnType<typeof connectRole>>>();
  const seqs = new Map<string, bigint>();
  let index = v.sealedPosts.length;
  for (const x of list) {
    if (!accounts.has(x.debtor)) accounts.set(x.debtor, await connectRole(x.debtor));
    const debtor = accounts.get(x.debtor)!;
    const creditor = await roleKeys(x.creditor);
    const seq = seqs.get(debtor.address) ?? BigInt(v.obligations.filter((o) => o.obligation.debtor === debtor.address).length + 1);
    seqs.set(debtor.address, seq + 1n);
    const amount = BigInt(Math.round(Number(x.qor) * 1e6));
    const obligation = signFor({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch, seq, debtor: debtor.address, creditor: creditor.address, amount, memo: x.memo ?? "" }, debtor.pqcKeypair.secretKey, v.opening!, epochKey.key);
    await postAs(op, sealedObligationPost({ rollupId: ROLLUP_ID, epochKey, index: index++, obligation }), `SEALED obligation (${x.debtor} owes ${x.creditor})`);
  }
}

async function close(mode?: string) {
  const op = await connectRole("operator");
  const r = await replayAs("operator");
  const epoch = latestEpoch(r);
  if (epoch === undefined) throw new Error("no open epoch");
  const v = r.epochs.get(epoch)!;
  const valid = v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation);
  const built = buildStatement({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, opening: v.opening!, obligations: valid });
  let { statement, bytes } = built;
  if (mode === "--lie") {
    // Drill: a dishonest operator inflates the first payment of the plan by 5 QOR.
    statement = { ...statement, payments: statement.payments.map((p, i) => (i === 0 ? { ...p, amount: p.amount + 5_000_000n } : p)) };
    bytes = encodeStatement(statement);
    log("DRILL: publishing a statement that overstates payment #0 by 5 QOR");
  }
  await postAs(op, post(KIND.statement, signedBody(bytes, sign(op.pqcKeypair.secretKey, bytes))), `STATEMENT ${epoch}`);
  // The operator announces the commitment C it will prove (kind 11), so each member can compare it with its own
  // recomputation before co-signing. Members sign their own C; this post is not what the chain checks.
  const key = loadKeys().find((k) => k.epoch === epoch)?.key;
  if (key && mode !== "--lie" && valid.length <= PROOF_SLOTS) {
    const np = netproofMessage(statementHash(bytes), nettingCommitment(v.opening!, valid, key), IMAGE_ID());
    await postAs(op, post(KIND.netproof, signedBody(np, sign(op.pqcKeypair.secretKey, np))), `NETPROOF ${epoch} (commitment C)`);
  }
  log(`epoch ${epoch}: ${valid.length} obligations → ${statement.payments.length} payments`, statement.payments.map((p) => `${p.debtor.slice(0, 10)}→${p.creditor.slice(0, 10)} ${Number(p.amount) / 1e6}`));
}

async function cosign(role: Role, epochArg?: string) {
  const r = await replayAs(role);
  const epoch = epochArg ? BigInt(epochArg) : latestEpoch(r)!;
  const v = r.epochs.get(epoch)!;
  if (!v.readable) throw new Error(`${role} cannot read epoch ${epoch}`);
  if (!v.statements.length) throw new Error("no statement yet");
  // Co-sign only a statement equal to the one recomputed from the sealed obligations this member can read.
  const good = v.statements.find((s) => bytesToHex(s.hash) === bytesToHex(v.expected!.hash));
  if (!good) throw new Error(`no statement matches the obligations ${role} can read: refusing to co-sign`);
  const acc = await connectRole(role);
  // The opening must list this member once, with its own qledger account: otherwise its credits would go elsewhere.
  const mine = v.opening!.members.filter((m) => m.member === acc.address);
  if (mine.length !== 1 || bytesToHex(mine[0].accountId) !== bytesToHex(acc.keys.qledger.accountId)) {
    throw new Error(`the opening of epoch ${epoch} does not list ${role}'s own settlement account: refusing to co-sign`);
  }
  const h = good.hash;
  if (!isV7Epoch(epoch) && !isV8Epoch(epoch)) {
    await postAs(acc, cosignPost(acc.address, h, sign(acc.pqcKeypair.secretKey, cosignMessage(h, COURT))), `COSIGN ${epoch} for court ${COURT.slice(0, 10)}… (${bytesToHex(h).slice(0, 12)}…)`);
    return;
  }
  // Court v7 / v8 (§3.5): the member signs the commitment C IT recomputed from the obligations it opened, and the
  // member slots of the opening in opening order, and refuses if the operator announced another C. v8 signs cosign3
  // (eight slots, NettingVerifierV3: up to 64 obligations), v7 cosign2 (four slots, NettingVerifierV2: up to 16).
  const v8 = isV8Epoch(epoch);
  const [maxSlots, maxMembers] = v8 ? [SLOTS_V3, MEMBERS_V3] : [SLOTS_V2, MEMBERS_V2];
  const valid = v.obligations.filter((o) => o.status === "valid");
  if (valid.length > maxSlots) throw new Error(`epoch ${epoch} holds ${valid.length} obligations, over the netting proof's capacity (${maxSlots}): refusing to co-sign`);
  if (memberSlots(v.opening!).length > maxMembers) throw new Error(`epoch ${epoch} has more than ${maxMembers} trading members, over the netting proof's capacity: refusing to co-sign`);
  const C = v.commitment;
  if (C === undefined) throw new Error(`${role} could not recompute the commitment of epoch ${epoch}: refusing to co-sign`);
  const imageId = IMAGE_ID();
  const announced = v.netproofs.filter((n) => n.statementHash === bytesToHex(h));
  for (const n of announced) {
    if (n.commitment !== C || n.imageId !== bytesToHex(imageId)) throw new Error(`the operator announced commitment ${n.commitment.toString(16).slice(0, 12)}… for epoch ${epoch}, ${role} recomputes ${C.toString(16).slice(0, 12)}…: refusing to co-sign`);
  }
  const slots = memberSlots(v.opening!);
  const what = `${epoch} for court ${COURT.slice(0, 10)}…, C ${C.toString(16).slice(0, 12)}… recomputed by ${role}${announced.length ? " (equal to the operator's)" : ""}`;
  if (v8) {
    const msg = cosign3Message(h, COURT, C, slots, imageId);
    await postAs(acc, cosign3Post(acc.address, h, feBytes(C), memberSlotBytes(slots, 8), imageId, sign(acc.pqcKeypair.secretKey, msg)), `COSIGN3 ${what}`);
    return;
  }
  const msg = cosign2Message(h, COURT, C, slots, imageId);
  await postAs(acc, cosign2Post(acc.address, h, feBytes(C), memberSlotBytes(slots), imageId, sign(acc.pqcKeypair.secretKey, msg)), `COSIGN2 ${what}`);
}

async function deposit(role: Role, qor: string) {
  const acc = await connectRole(role);
  const res = await acc.rollup.depositToRollup({ rollupId: ROLLUP_ID, account: acc.keys.qledger.accountId, amount: BigInt(Math.round(Number(qor) * 1e6)) });
  if (res.code !== 0) throw new Error(res.rawLog);
  log(`${role} deposited ${qor} QOR to its qledger account ${res.transactionHash}`);
}

async function pay(role: Role, epochArg?: string) {
  const r = await replayAs(role);
  const epoch = epochArg ? BigInt(epochArg) : latestEpoch(r)!;
  const v = r.epochs.get(epoch)!;
  const acc = await connectRole(role);
  const s = v.statements.find((x) => v.expected && bytesToHex(x.hash) === bytesToHex(v.expected.hash))?.statement;
  if (!s) throw new Error("no statement this member agrees with");
  const inbox = await rdk.rest.getInbox(ROLLUP_ID);
  // The nonce comes from the ledger including every transaction already in the inbox.
  const ledger = await ledgerAt(ROLLUP_ID, inbox.headSequence);
  let nonce = ledger.get(acc.keys.qledger.accountId).nonce;
  // A transfer the account cannot fund is skipped by the ledger and proves nothing (the watchtowers will not attest
  // it), so top the qledger account up first if the balance does not cover this member's payments.
  const due = s.payments.filter((p) => p.debtor === acc.address).reduce((t, p) => t + p.amount, 0n);
  const balance = ledger.get(acc.keys.qledger.accountId).balance;
  if (balance < due) {
    const topUp = due - balance + 1_000_000n;
    const dep = await acc.rollup.depositToRollup({ rollupId: ROLLUP_ID, account: acc.keys.qledger.accountId, amount: topUp });
    log(`${role}: balance ${Number(balance) / 1e6} QOR < ${Number(due) / 1e6} due, deposited ${Number(topUp) / 1e6} QOR first ${dep.transactionHash}`);
  }
  const accountOf = new Map(v.opening!.members.map((m) => [m.member, m.accountId]));
  for (const [i, p] of s.payments.entries()) {
    if (p.debtor !== acc.address) continue;
    const tx = signQledgerTx({
      chainId: CHAIN_ID, rollupId: ROLLUP_ID, secretKey: acc.keys.qledger.secretKey, publicKey: acc.keys.qledger.publicKey,
      nonce, amount: p.amount, to: accountOf.get(p.creditor)!,
    });
    nonce += 1n;
    await postAs(acc, encodeQledgerTx(tx), `qledger transfer #${i}: ${Number(p.amount) / 1e6} QOR to ${p.creditor.slice(0, 12)}…`);
  }
}

async function batch() {
  const op = await connectRole("operator");
  const out = await submitNextBatch(op, ROLLUP_ID);
  if (!out) return log("nothing to batch");
  log(`batch ${out.plan.input.batchIndex} submitted (${out.plan.entries.length} entries, withdrawals ${out.plan.result.withdrawals.length}) ${out.txHash}`);
}

async function status(role?: Role) {
  const r = await replayAs(role);
  console.log(`replayed as ${role ?? "outsider"}: ${r.epochs.size} epochs, ${r.other.length} other entries`);
  for (const v of r.epochs.values()) {
    console.log(`epoch ${v.epoch}: members ${v.members.length}, readable ${v.readable}, sealed ${v.sealedPosts.length + v.unreadableSealed.length}`);
    for (const o of v.obligations) console.log(`  #${o.seq} ${o.status} ${o.obligation.debtor.slice(0, 12)} → ${o.obligation.creditor.slice(0, 12)} ${Number(o.obligation.amount) / 1e6} "${o.obligation.memo}"`);
    for (const s of v.statements) console.log(`  statement #${s.seq} ${bytesToHex(s.hash).slice(0, 16)} payments ${s.statement.payments.length} count ${s.statement.count}`);
    if (v.matches !== undefined) console.log(`  statement matches obligations: ${v.matches}`);
    if (v.equivocation) console.log(`  EQUIVOCATION`);
    for (const [m, c] of v.cosigns) console.log(`  cosign ${m.slice(0, 12)} valid ${c.valid}`);
    for (const p of v.paid) console.log(`  paid #${p.paid.index} batch ${p.paid.batchIndex} valid ${p.valid}`);
  }
}

const [cmd, ...args] = process.argv.slice(2);
const commands: Record<string, (...a: string[]) => Promise<unknown>> = {
  open: (s) => open(s ? Number(s) : undefined),
  oblige: (d, c, q, m) => oblige(d as Role, c as Role, q, m),
  "oblige-batch": (f) => obligeBatch(f),
  close: (m) => close(m),
  cosign: (m, e) => cosign(m as Role, e),
  deposit: (m, q) => deposit(m as Role, q),
  pay: (m, e) => pay(m as Role, e),
  batch,
  status: (r) => status(r as Role | undefined),
  card: (r) => card(r as Role),
};
if (import.meta.url === `file://${process.argv[1]}`) {
  if (!commands[cmd]) {
    console.error(`usage: epoch.ts ${Object.keys(commands).join("|")} …`);
    process.exit(1);
  }
  await commands[cmd](...args);
}
export { statementHash };

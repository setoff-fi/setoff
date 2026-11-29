// Run a Setoff clearing epoch on the testnet, one step per command.
//
//   tsx src/epoch.ts open [settleInSeconds]        operator opens the next epoch and sends each member its key
//   tsx src/epoch.ts oblige <debtor> <creditor> <qor> [memo]
//                                                  the debtor signs an obligation, the operator relays it sealed
//   tsx src/epoch.ts close                         operator publishes the statement for the open epoch
//   tsx src/epoch.ts cosign <member>               the member recomputes the statement itself, then co-signs it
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
  KIND, buildStatement, cosignMessage, cosignPost, encodeOpening, epochKeyPost, post, replay, sealedObligationPost, sign,
  signObligation, signedBody, statementHash, bytesToHex, encodeStatement, encodeCard, equalBytes, type Opening, type Replay,
} from "@setoff/core";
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
import { log } from "./util.ts";

export const ROLLUP_ID = process.env.ROLLUP_ID ?? "setoff-1";
// Trading members of the next epoch (override with MEMBERS=member-a,member-b to remove one) and non-trading readers.
const MEMBERS = (process.env.MEMBERS?.split(",") ?? ["member-a", "member-b", "member-c"]) as Role[];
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
  const debtor = await connectRole(debtorRole);
  const creditor = await roleKeys(creditorRole);
  const seq = BigInt(v.obligations.filter((o) => o.obligation.debtor === debtor.address).length + 1);
  const amount = BigInt(Math.round(Number(qor) * 1e6));
  const obligation = signObligation({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch, seq, debtor: debtor.address, creditor: creditor.address, amount, memo }, debtor.pqcKeypair.secretKey);
  // The debtor hands the signed obligation to the operator, who relays it sealed under the epoch key.
  const op = await connectRole("operator");
  const epochKey = loadKeys().find((k) => k.epoch === epoch)!;
  await postAs(op, sealedObligationPost({ rollupId: ROLLUP_ID, epochKey, index: v.sealedPosts.length, obligation }), `SEALED obligation (${debtorRole} owes ${creditorRole})`);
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
  await postAs(acc, cosignPost(acc.address, h, sign(acc.pqcKeypair.secretKey, cosignMessage(h, COURT))), `COSIGN ${epoch} for court ${COURT.slice(0, 10)}… (${bytesToHex(h).slice(0, 12)}…)`);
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

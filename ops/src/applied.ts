// Which net payments did qledger-v1 actually apply?
//
// A member pays its part of an epoch's plan by posting signed qledger transfers to the inbox (src/epoch.ts pay). A
// posted transfer is not a settled payment: qledger-v1 skips, with no trace on chain, a transfer with a bad signature,
// a nonce other than the account's, a zero amount or an amount above the sender's balance. This re-executes the whole
// inbox entry by entry with the RDK's executeQledger (src/payments.ts) and prints, for each payment of each epoch's
// statement, whether qledger applied it, in which inbox position and batch, and if not, why.
//
//   tsx src/applied.ts [fromEpoch] [toEpoch]          as the watchtower (reads every epoch it is a member of)
//   tsx src/applied.ts --json [fromEpoch] [toEpoch]   the same as JSON
import { CHAIN_ID } from "./chain.ts";
import { chainBatches, readInbox } from "./inbox.ts";
import { ROLLUP_ID, replayAs } from "./epoch.ts";
import { ROLES, loadMnemonic, roleKeys, type Role } from "./keys.ts";
import { paymentOutcomes, settledStatement, type PaymentOutcome } from "./payments.ts";

/** Every payment outcome of setoff-1 read as `role` (default: the watchtower, a member of every epoch). */
export async function outcomes(role: Role = "watchtower"): Promise<PaymentOutcome[]> {
  const entries = await readInbox(ROLLUP_ID);
  const r = await replayAs(role);
  return paymentOutcomes({ chainId: CHAIN_ID, rollupId: ROLLUP_ID }, r.epochs.values(), entries, { statementOf: settledStatement, batches: await chainBatches(ROLLUP_ID) });
}

/** Role names for addresses, including member-a/b/c's addresses on the shared seed (their accounts before epoch 44). */
export async function roleNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const role of ROLES) names.set((await roleKeys(role)).address, role);
  for (const role of ["member-a", "member-b", "member-c"] as Role[]) {
    const old = (await roleKeys(role, loadMnemonic())).address;
    if (!names.has(old)) names.set(old, `${role} (shared seed)`);
  }
  return names;
}

export const qor = (u: bigint) => (Number(u) / 1e6).toFixed(2);

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const [from, to] = args.filter((a) => !a.startsWith("--")).map(Number);
  const names = await roleNames();
  const rows = (await outcomes()).filter((p) => (from === undefined || p.epoch >= BigInt(from)) && (to === undefined || p.epoch <= BigInt(to)));
  const name = (a: string) => names.get(a) ?? a;
  if (args.includes("--json")) {
    console.log(JSON.stringify(rows.map((p) => ({ ...p, epoch: Number(p.epoch), debtor: name(p.debtor), creditor: name(p.creditor), amount: qor(p.amount), seq: p.seq === undefined ? undefined : Number(p.seq), skipped: p.skipped.map((s) => ({ seq: Number(s.seq), reason: s.reason })) })), null, 2));
  } else {
    for (const p of rows) {
      const where = p.applied ? `APPLIED at inbox ${p.seq}, batch ${p.batch ?? "not yet batched"}` : `NOT APPLIED: ${p.reason}`;
      const skipped = p.skipped.length ? `; skipped before: ${p.skipped.map((s) => `inbox ${s.seq} (${s.reason})`).join(", ")}` : "";
      console.log(`epoch ${p.epoch} #${p.index}  ${name(p.debtor)} → ${name(p.creditor)}  ${qor(p.amount)} QOR  ${where}${skipped}`);
    }
    const applied = rows.filter((p) => p.applied);
    console.log(`\n${applied.length} of ${rows.length} payments applied (${qor(applied.reduce((s, p) => s + p.amount, 0n))} of ${qor(rows.reduce((s, p) => s + p.amount, 0n))} QOR)`);
  }
}

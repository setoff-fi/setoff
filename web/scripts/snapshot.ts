// Record every REST response the app needs into web/public/snapshot.json, for the static build.
// Run: npm run snapshot (from web/). Reads the public testnet directly (no CORS in Node).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { replay } from "@setoff/core";
import { pqcKey, readInbox, readSnapshot, receiptFor, tamper, verifyReceipt } from "../src/chain.ts";
import { CHAIN_ID, ROLES, ROLLUP_ID, WATCHTOWER } from "../src/config.ts";
import { startRecording } from "../src/net.ts";
import { readCourt } from "../src/court.ts";

const responses = startRecording();
const snap = await readSnapshot();
const entries = await readInbox(snap.inbox);
const r = await replay({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator: snap.rollup.creator, watchtower: WATCHTOWER, pqcKey }, entries);
const accounts = new Set<string>([...Object.keys(ROLES), ...entries.map((e) => e.poster).filter((p) => p.startsWith("qor1"))]);
for (const v of r.epochs.values()) for (const m of v.members) accounts.add(m);
for (const a of accounts) await pqcKey(a);
let receipts = 0;
for (const b of snap.batches) {
  try {
    const receipt = await receiptFor(b.batchIndex);
    await verifyReceipt(receipt);
    await verifyReceipt(tamper(receipt));
    receipts++;
  } catch (e) {
    console.warn(`batch ${b.batchIndex}: no receipt (${(e as Error).message})`);
  }
}
// The ClearingCourt page's EVM reads (recorded by method and params).
const court = await readCourt();
console.log(`court: ${court.claims.length} claims, ${court.slashes.length} slash(es), ${court.logs.length} events`);
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "snapshot.json");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ recordedAt: new Date().toISOString(), responses }));
console.log(`snapshot: ${Object.keys(responses).length} responses, inbox ${entries.length}, batches ${snap.batches.length}, receipts ${receipts} → ${out}`);

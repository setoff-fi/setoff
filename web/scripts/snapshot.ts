// Record every REST and EVM response the app needs into web/public/snapshot.json, for the static build.
// Run: npm run snapshot (from web/). Reads the public testnet directly (no CORS in Node).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { replay } from "@setoff/core";
import { sealKeysFromSeed } from "@qorechain/qoreseal";
import { pqcKey, readInbox, readSnapshot, receiptFor, tamper, verifyReceipt } from "../src/chain.ts";
import { CHAIN_ID, COSIGN_COURT, EARLIER_COURTS, ROLES, ROLLUP_ID, WATCHTOWER, WATCHTOWERS } from "../src/config.ts";
import { startRecording } from "../src/net.ts";
import { readCourts } from "../src/court.ts";
import { recordedAnchor, verifyOnChain } from "../src/anchors.ts";
import { receiptForgeries } from "../src/forge.ts";
import { DEMO_READER } from "../src/demo-reader.ts";
import { readRegistry } from "../src/registry.ts";
import { readStarkStrip } from "../src/landing.ts";
import { seedBytes } from "../src/data.tsx";
import { cosignVerdict } from "../src/cosign.ts";

const responses = startRecording();
const snap = await readSnapshot();
const entries = await readInbox(snap.inbox);
const base = { chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator: snap.rollup.creator, watchtower: WATCHTOWER, watchtowers: WATCHTOWERS, court: COSIGN_COURT, courts: EARLIER_COURTS, pqcKey };
const r = await replay(base, entries);
// The epochs page's verdict on each co-signature: print the ones that do not count for their epoch's court.
for (const v of r.epochs.values())
  for (const [m, c] of v.cosigns) {
    const verdict = cosignVerdict(c, v.epoch);
    if (!verdict.ok) console.log(`epoch ${v.epoch}: ${m} ${verdict.label}`);
  }
const accounts = new Set<string>([...Object.keys(ROLES), ...entries.map((e) => e.poster).filter((p) => p.startsWith("qor1"))]);
for (const v of r.epochs.values()) for (const m of v.members) accounts.add(m);
for (const a of accounts) await pqcKey(a);
// The demo reader's replay (forge-a-statement) reads nothing new, but run it so any key it needs is recorded.
if (DEMO_READER) await replay({ ...base, reader: { address: DEMO_READER.address, keys: sealKeysFromSeed(seedBytes(DEMO_READER.sealSeedHex)) } }, entries);

let receipts = 0;
const NOT_THE_CREATOR = "qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp";
for (const b of snap.batches) {
  try {
    const receipt = await receiptFor(b.batchIndex);
    await verifyReceipt(receipt);
    await verifyReceipt(tamper(receipt));
    for (const f of receiptForgeries(receipt, NOT_THE_CREATOR)) await verifyReceipt(f.receipt).catch(() => undefined);
    receipts++;
  } catch (e) {
    console.warn(`batch ${b.batchIndex}: no receipt (${(e as Error).message})`);
  }
}
// The AnchorVerifier: what was recorded, and verifyAnchor on every real anchor and on the same with one byte changed.
let onChain = 0;
for (const b of snap.batches) await recordedAnchor(b.batchIndex);
for (const a of snap.anchors) {
  if (await verifyOnChain(a, false)) onChain++;
  await verifyOnChain(a, true);
}
// The ClearingCourt page's EVM reads (recorded by method and params), for every court.
for (const c of await readCourts()) {
  if (c.state) console.log(`court ${c.info.version}: ${c.state.claims.length} claims, ${c.state.slashes.length} slash(es), ${c.state.logs.length} events`);
  else console.warn(`court ${c.info.version}: ${c.error}`);
}
// The Network page: the AnchorRegistry's counters and events.
const reg = await readRegistry();
console.log(`registry: ${reg.recorded} anchors of ${reg.rollups.length} rollups, ${reg.final} final, ${reg.conflicts} conflicts`);
// The landing's live strip: NettingProven events of every NettingVerifier and the latest proof's receipt.
const strip = await readStarkStrip();
console.log(`stark: ${strip.epochsProven} epochs proven on chain, latest epoch ${strip.latest.epoch} (${strip.latest.tx}, ${strip.latest.gas} gas)`);
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "snapshot.json");
mkdirSync(dirname(out), { recursive: true });
// Keep the file under GitHub's 100 MB limit: transaction searches are stored without what the app never reads (the SDK's
// duplicate `txs[]` bodies, auth_info, raw signatures, the PQC signature extension, the legacy logs and every event
// but rdk_*). Messages, rdk events, hashes and heights stay, so
// every inbox post is still re-hashed and checked against the chain's accumulator; signatures stay checkable on chain.
for (const [k, v] of Object.entries(responses as Record<string, any>)) {
  if (!k.startsWith("/cosmos/tx/v1beta1/txs?") || !v?.body) continue;
  delete v.body.txs;
  for (const t of v.body.tx_responses ?? []) {
    delete t.logs;
    if (t.tx) {
      delete t.tx.auth_info; delete t.tx.signatures;
      // the PQC signature extension (ML-DSA key and signature per transaction): checked by the chain, read by no page
      if (t.tx.body) { delete t.tx.body.extension_options; delete t.tx.body.non_critical_extension_options; }
    }
    // the inbox readers match rdk_* events only; fee, transfer and message events were most of the rest
    if (Array.isArray(t.events)) t.events = t.events.filter((e: { type?: string }) => String(e.type).startsWith("rdk_"));
  }
}
writeFileSync(out, JSON.stringify({ recordedAt: new Date().toISOString(), responses }));
console.log(`snapshot: ${Object.keys(responses).length} responses, inbox ${entries.length}, batches ${snap.batches.length}, receipts ${receipts}, anchors valid on chain ${onChain}/${snap.anchors.length} → ${out}`);

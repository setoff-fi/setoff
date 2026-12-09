// Record the EVM reads of the Proofs page into web/public/stark/chain/: index.json (every NettingProven event, the
// prove transactions, the verifiers' pins, the locks, the probes' refusals, the recorded court refusals' receipts) and
// one <prove tx>.json per proof (its staging calldata, the verifier's pins and the registered keys as of the proof, and
// for v5 the debtors' attested signatures: everything stark-chain.ts proofCase reads), so any build can rebuild and
// verify every proof from that one file, at once, without waiting on the rate-limited RPC.
// Run: npm run snapshot:proofs (from web/). The public RPC rate-limits: reads are spaced and retried, so be patient.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERIFIERS, listedMembers, proofCase, readProbeRefusals, readProvenEpochs, receiptSummary, startProofRecording, verifierPins } from "../src/stark-chain.ts";
import { pqcKey } from "../src/chain.ts";

const here = dirname(fileURLToPath(import.meta.url));
const buckets = startProofRecording();
const t0 = Date.now();

const epochs = await readProvenEpochs();
console.log(`${epochs.length} proven statements: epochs ${epochs.map((e) => e.epoch).join(", ")}`);
for (const e of epochs) {
  await verifierPins(e.verifier, listedMembers(e.call.members));
  // v7: the proof is checked with its begin transaction's calldata (proveTx); stark/chain/<proveTx>.json
  const { rebuild: r } = await proofCase(e.proveTx, e.verifier, pqcKey);
  console.log(`epoch ${e.epoch} (v${e.verifier.version}): ${r.words} words from ${r.stageTxs.length} stage txs, ${e.locks.length} lock(s) after`);
}
const refusals = await readProbeRefusals();
for (const p of refusals) {
  const v = VERIFIERS.find((x) => x.version === p.version)!;
  const { rebuild: r } = await proofCase(p.tx, v, pqcKey);
  console.log(`probe v${p.version} refusal ${p.error} (epoch ${p.epoch}): ${r.words} words from ${r.stageTxs.length} stage txs`);
}
// The recorded court refusals (evidence/stark/onchain-epoch-*.json): their receipts.
const evidence = join(here, "..", "..", "evidence", "stark");
for (const f of readdirSync(evidence).filter((x) => /^onchain-epoch-\d+\.json$/.test(x))) {
  const rec = JSON.parse(readFileSync(join(evidence, f), "utf8")) as { refusedBeforeProof?: { tx: string }; gate?: { unprovenLock?: { tx: string } } };
  for (const tx of [rec.refusedBeforeProof?.tx, rec.gate?.unprovenLock?.tx]) if (tx) await receiptSummary(tx);
}

const out = join(here, "..", "public", "stark", "chain");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const recordedAt = new Date().toISOString();
let bytes = 0;
for (const [name, responses] of Object.entries(buckets)) {
  const body = JSON.stringify({ recordedAt, responses });
  bytes += body.length;
  writeFileSync(join(out, `${name}.json`), body);
}
console.log(`proof snapshot: ${Object.keys(buckets).length} files, ${(bytes / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s → ${out}`);

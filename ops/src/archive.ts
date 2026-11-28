// The setoff-1 inbox archive: every inbox entry (sequence, height, poster, payload) in evidence/inbox/setoff-1.jsonl,
// so the inbox can still be replayed after the chain prunes posted data. An archive is never trusted as such: it is
// checked against what the chain keeps longer than the posts, the data hash of every batch (the inbox range
// commitment) and the inbox accumulator at its head.
//
//   tsx src/archive.ts          write or refresh the archive from the chain
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { EMPTY_INBOX_ACC, inboxRangeHash, qledgerAccumulate } from "@qorechain/rdk";
import { bytesToHex, type InboxEntry } from "@setoff/core";

export const ARCHIVE = (rollupId: string) => new URL(`../../evidence/inbox/${rollupId}.jsonl`, import.meta.url).pathname;

interface Line {
  seq: number;
  height: number;
  poster: string;
  payload: string; // base64
}

export function encodeArchive(entries: InboxEntry[]): string {
  return entries
    .map((e) => JSON.stringify({ seq: Number(e.seq), height: Number(e.height), poster: e.poster, payload: Buffer.from(e.payload).toString("base64") } satisfies Line))
    .join("\n") + "\n";
}

export function decodeArchive(text: string): InboxEntry[] {
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l, i) => {
      const x = JSON.parse(l) as Line;
      if (x.seq !== i + 1) throw new Error(`archive line ${i + 1} has sequence ${x.seq}`);
      return { seq: BigInt(x.seq), height: BigInt(x.height), poster: x.poster, payload: new Uint8Array(Buffer.from(x.payload, "base64")) };
    });
}

export function loadArchive(rollupId: string): InboxEntry[] | undefined {
  const f = ARCHIVE(rollupId);
  return existsSync(f) ? decodeArchive(readFileSync(f, "utf8")) : undefined;
}

export interface BatchRange {
  batchIndex: number;
  inboxStart: number;
  inboxEnd: number;
  dataHash: string; // hex
}

/**
 * Checks archived entries against the chain's commitments: every batch whose range the archive covers must carry the
 * range hash recomputed from the archive, and, when the archive reaches the inbox head, the accumulator must equal the
 * chain's `headAcc`. Returns how much was checked; throws on any mismatch.
 */
export function verifyArchive(
  env: { chainId: string; rollupId: string },
  entries: InboxEntry[],
  batches: BatchRange[],
  head?: { sequence: number; acc: string },
): { batches: number; head: boolean } {
  const accs: Uint8Array[] = [typeof EMPTY_INBOX_ACC === "string" ? Buffer.from(EMPTY_INBOX_ACC, "hex") : EMPTY_INBOX_ACC];
  for (const [i, e] of entries.entries()) {
    accs.push(qledgerAccumulate({ ...env, from: i, accFrom: accs[i], entries: [{ height: e.height, poster: e.poster, payload: e.payload }] }));
  }
  let checked = 0;
  for (const b of batches) {
    if (b.inboxEnd > entries.length) continue;
    const h = inboxRangeHash({ ...env, from: b.inboxStart, to: b.inboxEnd, accFrom: accs[b.inboxStart], accTo: accs[b.inboxEnd] });
    if (bytesToHex(h) !== b.dataHash.toLowerCase()) throw new Error(`archive does not match batch ${b.batchIndex}'s data hash`);
    checked++;
  }
  let headOk = false;
  if (head && head.sequence === entries.length) {
    if (bytesToHex(accs[entries.length]) !== head.acc.toLowerCase()) throw new Error("archive does not match the inbox accumulator at the head");
    headOk = true;
  }
  if (!checked && !headOk) throw new Error("nothing on chain to check the archive against");
  return { batches: checked, head: headOk };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readInbox, chainBatches } = await import("./inbox.ts");
  const { CHAIN_ID, rdk } = await import("./chain.ts");
  const rollupId = process.env.ROLLUP_ID ?? "setoff-1";
  const entries = await readInbox(rollupId);
  const inbox = await rdk.rest.getInbox(rollupId);
  const r = verifyArchive({ chainId: CHAIN_ID, rollupId }, entries, await chainBatches(rollupId), { sequence: inbox.headSequence, acc: inbox.headAcc });
  mkdirSync(dirname(ARCHIVE(rollupId)), { recursive: true });
  writeFileSync(ARCHIVE(rollupId), encodeArchive(entries));
  console.log(`archived ${entries.length} entries of ${rollupId}; checked against ${r.batches} batch data hashes${r.head ? " and the head accumulator" : ""}`);
}

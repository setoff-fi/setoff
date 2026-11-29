// A watcher's verdict on each batch of a qledger-v1 rollup, from its own re-execution of the public inbox: "honest" when
// the published state root is the one re-execution gives, "wrong" otherwise. These are what a bonded watcher signs for
// WatchtowerBond (SETOFF/v1/attest). Only batches whose record the chain still serves are judged (a pruned record has
// no published root to judge), and judging stops at the first wrong batch: the chain rolls the inbox back past it.
import { EMPTY_INBOX_ACC, QledgerLedger, executeQledger, qledgerAccumulate, type QledgerEntry } from "@qorechain/rdk";
import { VERDICT, bytesToHex, hexToBytes, type Verdict } from "@setoff/core";
import { CHAIN_ID } from "./chain.ts";
import { allBatches } from "./batches.ts";
import { readInboxOrArchive } from "./inbox.ts";

export interface BatchVerdict {
  batchIndex: number;
  status: string;
  stateRoot: Uint8Array; // the published root the verdict is about
  verdict: Verdict;
  reexecuted: string;
}

export async function verdicts(rollupId: string): Promise<BatchVerdict[]> {
  const env = { chainId: CHAIN_ID, rollupId };
  const { entries } = await readInboxOrArchive(rollupId);
  const qe = entries.map((e) => ({ height: Number(e.height), poster: e.poster, payload: e.payload }) as unknown as QledgerEntry);
  const sorted = [...(await allBatches(rollupId))].sort((a, b) => a.inboxStart - b.inboxStart);
  const ledger = new QledgerLedger();
  let acc: Uint8Array | string = EMPTY_INBOX_ACC;
  let done = 0;
  const out: BatchVerdict[] = [];
  for (const b of sorted) {
    if (b.inboxEnd > qe.length) break; // the inbox read ends before this batch
    const more = qe.slice(done, b.inboxEnd);
    executeQledger(env, ledger, more);
    acc = qledgerAccumulate({ ...env, from: done, accFrom: acc, entries: more });
    done = b.inboxEnd;
    if (b.onChain === false) continue;
    const published = b.stateRoot.replace(/^0x/, "").toLowerCase();
    const reexecuted = bytesToHex(ledger.root());
    const verdict = published === reexecuted ? VERDICT.honest : VERDICT.wrong;
    out.push({ batchIndex: b.batchIndex, status: b.status, stateRoot: hexToBytes(published), verdict, reexecuted });
    if (verdict === VERDICT.wrong) break;
  }
  return out;
}

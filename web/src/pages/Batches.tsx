import { useState } from "react";
import type { BatchView, ReceiptVerification, SettlementReceipt } from "@qorechain/rdk";
import { receiptFor, tamper, verifyReceipt } from "../chain.ts";
import { useChain } from "../data.tsx";
import { Check, ErrorNote, Hash, Loading, Section } from "../ui.tsx";

const CHECKS: [keyof ReceiptVerification["checks"], string][] = [
  ["rollupLayerBinding", "The rollup is bound to its layer on chain"],
  ["batchStateRoot", "The batch on chain carries this state root"],
  ["anchorOnChain", "An anchor on chain matches every field"],
  ["creatorAuthority", "The signing key was read from chain"],
  ["pqcSignature", "The ML-DSA-87 signature verifies"],
  ["chainBinding", "The receipt names this chain"],
];

type Run = { state: "idle" | "running" | "done" | "error"; receipt?: SettlementReceipt; result?: ReceiptVerification; tampered?: ReceiptVerification; error?: string };

function ReceiptPanel({ batch }: { batch: BatchView }) {
  const [run, setRun] = useState<Run>({ state: "idle" });
  const verify = async () => {
    setRun({ state: "running" });
    try {
      const receipt = await receiptFor(batch.batchIndex);
      const result = await verifyReceipt(receipt);
      setRun({ state: "done", receipt, result });
    } catch (e) {
      setRun({ state: "error", error: (e as Error).message });
    }
  };
  const breakIt = async () => {
    if (!run.receipt) return;
    setRun((r) => ({ ...r, state: "running" }));
    try {
      const tampered = await verifyReceipt(tamper(run.receipt));
      setRun((r) => ({ ...r, state: "done", tampered }));
    } catch (e) {
      setRun((r) => ({ ...r, state: "error", error: (e as Error).message }));
    }
  };

  return (
    <div className="receipt">
      <div className="receipt-actions">
        <button type="button" onClick={verify} disabled={run.state === "running"}>
          {run.state === "running" ? "Verifying against the chain…" : "Verify the settlement receipt"}
        </button>
        {run.receipt && (
          <button type="button" className="ghost" onClick={breakIt} disabled={run.state === "running"}>
            Flip one byte of the signature and verify again
          </button>
        )}
      </div>
      {run.error && <ErrorNote message={run.error} />}
      {run.result && (
        <div className="receipt-grid">
          <div>
            <h4>Receipt as built</h4>
            <ul className="plain checks">
              {CHECKS.map(([k, label]) => (
                <li key={k}>
                  <Check ok={run.result!.checks[k]} yes={label} no={label} />
                </li>
              ))}
            </ul>
            <p>
              <Check ok={run.result.valid} yes="Valid: reproduced from live chain state" no={`Not valid: ${run.result.reason ?? "a check failed"}`} />
            </p>
          </div>
          {run.tampered && (
            <div>
              <h4>One byte changed</h4>
              <ul className="plain checks">
                {CHECKS.map(([k, label]) => (
                  <li key={k}>
                    <Check ok={run.tampered!.checks[k]} yes={label} no={label} />
                  </li>
                ))}
              </ul>
              <p>
                <Check ok={run.tampered.valid} yes="Valid" no="Rejected, as it should be" />
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function Batches() {
  const { snapshot, error, loading, refresh } = useChain();
  const [openIdx, setOpenIdx] = useState<number>();
  if (loading && !snapshot) return <Loading what="the batches" />;
  if (!snapshot) return <ErrorNote message={error ?? "Nothing to show yet."} onRetry={refresh} />;
  const anchorAt = new Map(snapshot.anchors.map((a) => [a.mainChainHeight, a]));
  const batches = [...snapshot.batches].reverse();

  return (
    <>
      <header className="page-head">
        <h1>Batches and receipts</h1>
        <p className="lede">
          Each batch settles a range of the inbox on QoreChain and is anchored in the same transaction with the
          operator's ML-DSA-87 signature. Anyone can challenge a wrong batch for an hour; after that it is final and
          its settlement receipt can be checked by anyone, here in your browser.
        </p>
      </header>
      <Section title={`${batches.length} batches, ${snapshot.anchors.length} anchors`}>
        {batches.length === 0 && <p className="state">No batch yet.</p>}
        <ol className="batches">
          {batches.map((b) => {
            const anchor = anchorAt.get(b.submittedAt);
            const isOpen = openIdx === b.batchIndex;
            return (
              <li key={b.batchIndex} className={`batch ${b.status}`}>
                <div className="batch-row">
                  <span className="batch-num">Batch {b.batchIndex}</span>
                  <span className={`status ${b.status}`}>{b.status === "finalized" ? "Final" : b.status === "submitted" ? "In challenge window" : b.status}</span>
                  <span>
                    Inbox {b.inboxStart + 1}–{b.inboxEnd}, {b.txCount} {b.txCount === 1 ? "entry" : "entries"}
                  </span>
                  <span>
                    State root <Hash value={b.stateRoot} />
                  </span>
                  <span>{anchor ? "Anchored with ML-DSA-87" : "Anchor not found"}</span>
                  <button type="button" className="ghost" aria-expanded={isOpen} onClick={() => setOpenIdx(isOpen ? undefined : b.batchIndex)}>
                    {isOpen ? "Close" : "Receipt"}
                  </button>
                </div>
                {isOpen && (
                  <>
                    {b.status !== "finalized" && (
                      <p className="muted receipt-wait">
                        Submitted at block {b.submittedAt.toLocaleString()}. The receipt already proves the anchor; the batch itself becomes final when the one-hour challenge window closes.
                      </p>
                    )}
                    <ReceiptPanel batch={b} />
                  </>
                )}
              </li>
            );
          })}
        </ol>
      </Section>
    </>
  );
}

import { useEffect, useState } from "react";
import type { AnchorView } from "@qorechain/rdk";
import { ANCHOR_VERIFIER, recordedAnchor, verifyOnChain, type RecordedAnchor } from "../anchors.ts";
import { evidenceUrl, explorerAddress } from "../config.ts";
import { ReceiptStamp } from "../Stamp.tsx";
import { routeParam } from "../tour.ts";
import { useChain } from "../data.tsx";
import { timeLabel } from "../format.ts";
import { Check, ErrorNote, Hash, Loading, Section } from "../ui.tsx";

function OnChainCheck({ anchor }: { anchor?: AnchorView }) {
  const [res, setRes] = useState<{ real?: boolean; flipped?: boolean; busy?: boolean; error?: string }>({});
  if (!anchor) return <p className="muted">No anchor found for this batch, so there is nothing to check on chain.</p>;
  const run = async (flip: boolean) => {
    setRes((r) => ({ ...r, busy: true, error: undefined }));
    try {
      const ok = await verifyOnChain(anchor, flip);
      setRes((r) => ({ ...r, busy: false, [flip ? "flipped" : "real"]: ok }));
    } catch (e) {
      setRes((r) => ({ ...r, busy: false, error: (e as Error).message }));
    }
  };
  return (
    <div className="onchain">
      <button type="button" onClick={() => void run(false)} disabled={res.busy}>
        Verify on chain
      </button>
      {res.real !== undefined && <Check ok={res.real} yes="AnchorVerifier: valid (pqcVerify on qorechain-diana)" no="AnchorVerifier: invalid" />}
      <button type="button" className="ghost" onClick={() => void run(true)} disabled={res.busy}>
        Change one byte of the state root
      </button>
      {res.flipped !== undefined && <Check ok={!res.flipped} yes="Refused by the contract, as it should be" no="Accepted (unexpected)" />}
      {res.error && <span className="check bad">{res.error}</span>}
    </div>
  );
}

/** `#/batches?batch=0&verify=1` opens batch 0 and verifies its receipt at once. */
function deepBatch(): number | undefined {
  const b = routeParam(window.location.hash, "batch");
  return b !== undefined && /^\d+$/.test(b) ? Number(b) : undefined;
}

export function Batches() {
  const deep = routeParam(window.location.hash, "verify") === "1" ? deepBatch() : undefined;
  const { snapshot, error, loading, refresh } = useChain();
    const [openIdx, setOpenIdx] = useState<number | undefined>(() => deepBatch());
  const [recorded, setRecorded] = useState<Map<number, RecordedAnchor>>();
  const [recordedError, setRecordedError] = useState<string>();
  const heights = snapshot ? snapshot.batches.map((b) => b.batchIndex).join(",") : "";

  useEffect(() => {
    if (!heights) return;
    let gone = false;
    void Promise.all(heights.split(",").map(async (h) => [Number(h), await recordedAnchor(Number(h))] as const))
      .then((rows) => !gone && setRecorded(new Map(rows)))
      .catch((e) => !gone && setRecordedError((e as Error).message));
    return () => {
      gone = true;
    };
  }, [heights]);

  const ready = !!snapshot;
  useEffect(() => {
    if (ready && deep !== undefined) document.getElementById(`batch-${deep}`)?.scrollIntoView({ block: "start" });
  }, [ready, deep]);

  if (loading && !snapshot) return <Loading what="the batches" />;
  if (!snapshot) return <ErrorNote message={error ?? "Nothing to show yet."} onRetry={refresh} />;
  const anchorOf = new Map(snapshot.anchors.map((a) => [a.layerHeight, a]));
  const batches = [...snapshot.batches].reverse();
  const nRecorded = recorded ? [...recorded.values()].filter((r) => r.recordedAt > 0).length : undefined;

  return (
    <>
      <header className="page-head">
        <h1>Batches and receipts</h1>
        <p className="lede">
          Each batch settles a range of the inbox on QoreChain and is anchored in the same transaction with the
          operator's ML-DSA-87 signature. Anyone can challenge a wrong batch for an hour; after that it is final. Its
          settlement receipt is checked three ways: by the RDK, here in your browser, and on chain by the{" "}
          <a href={explorerAddress(ANCHOR_VERIFIER)} target="_blank" rel="noreferrer">
            AnchorVerifier
          </a>{" "}
          contract, which runs <code>pqcVerify</code> itself.
        </p>
      </header>
      <Section
        title={`${batches.length} batches, ${snapshot.anchors.length} anchors`}
        aside={nRecorded !== undefined ? <span className="muted">{nRecorded} recorded on chain by the AnchorVerifier</span> : recordedError ? <span className="muted">AnchorVerifier unreachable</span> : undefined}
      >
        {batches.length === 0 && <p className="state">No batch yet.</p>}
        <ol className="batches">
          {batches.map((b) => {
            const anchor = anchorOf.get(b.batchIndex);
            const rec = recorded?.get(b.batchIndex);
            const isOpen = openIdx === b.batchIndex;
            return (
              <li key={b.batchIndex} id={`batch-${b.batchIndex}`} className={`batch ${b.status}`}>
                <div className="batch-row">
                  <span className="batch-num">Batch {b.batchIndex}</span>
                  <span className={`status ${b.status}`}>{b.status === "finalized" ? "Final" : b.status === "submitted" ? "In challenge window" : b.status}</span>
                  <span>
                    Inbox {b.inboxStart + 1}–{b.inboxEnd}, {b.txCount} {b.txCount === 1 ? "entry" : "entries"}
                  </span>
                  <span>
                    State root <Hash value={b.stateRoot} />
                  </span>
                  <span>
                    {anchor ? (
                      "Anchored with ML-DSA-87"
                    ) : (
                      <>
                        Standby batch, not anchored by design (
                        <a href={evidenceUrl("failover.md")} target="_blank" rel="noreferrer">
                          failover drill
                        </a>
                        ;{" "}
                        <a href="https://github.com/qorechain/qorechain-rdk/issues/4" target="_blank" rel="noreferrer">
                          qorechain-rdk#4
                        </a>
                        )
                      </>
                    )}
                    {rec && rec.recordedAt > 0 && (
                      <span className="row-meta" title={`Recorded ${timeLabel(new Date(rec.recordedAt * 1000).toISOString())}`}>
                        {" "}· recorded on chain by the AnchorVerifier
                      </span>
                    )}
                  </span>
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
                    <OnChainCheck anchor={anchor} />
                    {anchor ? (
                      <ReceiptStamp batchIndex={b.batchIndex} autoVerify={deep === b.batchIndex} />
                    ) : (
                      <p className="muted receipt-wait">
                        A standby submitter posted this batch while the operator was down; only the rollup's creator can
                        sign an anchor, so no settlement receipt exists for it. The batches around it are anchored.
                      </p>
                    )}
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

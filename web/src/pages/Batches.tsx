import { useEffect, useState } from "react";
import type { AnchorView, BatchView, ReceiptVerification, SettlementReceipt } from "@qorechain/rdk";
import { ANCHOR_VERIFIER, recordedAnchor, verifyOnChain, type RecordedAnchor } from "../anchors.ts";
import { receiptFor, tamper, verifyReceipt } from "../chain.ts";
import { explorerAddress } from "../config.ts";
import { useChain } from "../data.tsx";
import { failedChecks, receiptForgeries, type CheckKey } from "../forge.ts";
import { timeLabel } from "../format.ts";
import { Check, ErrorNote, Hash, Loading, Section } from "../ui.tsx";

const CHECKS: [CheckKey, string][] = [
  ["rollupLayerBinding", "The rollup is bound to its layer on chain"],
  ["batchStateRoot", "The batch on chain carries this state root"],
  ["anchorOnChain", "An anchor on chain matches every field"],
  ["creatorAuthority", "The signing key was read from chain"],
  ["pqcSignature", "The ML-DSA-87 signature verifies"],
  ["chainBinding", "The receipt names this chain"],
];
const CHECK_LABEL = Object.fromEntries(CHECKS) as Record<CheckKey, string>;

/** Any registered account other than the rollup's creator: the observer. */
const NOT_THE_CREATOR = "qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp";

type Run = { state: "idle" | "running" | "done" | "error"; receipt?: SettlementReceipt; result?: ReceiptVerification; tampered?: ReceiptVerification; error?: string };
type ForgeRun = { id: string; label: string; change: string; result?: ReceiptVerification; error?: string }[];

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

function ReceiptPanel({ batch }: { batch: BatchView }) {
  const [run, setRun] = useState<Run>({ state: "idle" });
  const [forged, setForged] = useState<ForgeRun>();
  const verify = async () => {
    setRun({ state: "running" });
    setForged(undefined);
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
  const forgeAll = async () => {
    if (!run.receipt) return;
    const list = receiptForgeries(run.receipt, NOT_THE_CREATOR);
    setForged(list.map(({ id, label, change }) => ({ id, label, change })));
    for (const f of list) {
      let entry: ForgeRun[number];
      try {
        entry = { id: f.id, label: f.label, change: f.change, result: await verifyReceipt(f.receipt) };
      } catch (e) {
        entry = { id: f.id, label: f.label, change: f.change, error: (e as Error).message };
      }
      setForged((prev) => prev?.map((p) => (p.id === f.id ? entry : p)));
    }
  };

  return (
    <div className="receipt">
      <div className="receipt-actions">
        <button type="button" onClick={verify} disabled={run.state === "running"}>
          {run.state === "running" ? "Verifying against the chain…" : "Verify the settlement receipt"}
        </button>
        {run.receipt && (
          <>
            <button type="button" className="ghost" onClick={breakIt} disabled={run.state === "running"}>
              Flip one byte of the signature and verify again
            </button>
            <button type="button" className="ghost" onClick={() => void forgeAll()} disabled={run.state === "running"}>
              Forge it: five ways
            </button>
          </>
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
      {forged && (
        <div className="forge">
          <h4>Five forgeries of this receipt, each verified in your browser against the chain</h4>
          <ul className="forge-list">
            {forged.map((f) => (
              <li key={f.id}>
                <span>{f.label}</span>
                {f.result ? (
                  <Check ok={!f.result.valid} yes="Refused" no="Accepted (unexpected)" />
                ) : f.error ? (
                  <span className="check bad">Error</span>
                ) : (
                  <span className="check pending">Checking…</span>
                )}
                <span className="row-meta">
                  {f.result
                    ? f.result.valid
                      ? "every check passed"
                      : `fails: ${failedChecks(f.result).map((k) => CHECK_LABEL[k].toLowerCase()).join("; ") || f.result.reason || "verification"}`
                    : f.error ?? ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function Batches() {
  const { snapshot, error, loading, refresh } = useChain();
  const [openIdx, setOpenIdx] = useState<number>();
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
                  <span>
                    {anchor ? "Anchored with ML-DSA-87" : "Anchor not found"}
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

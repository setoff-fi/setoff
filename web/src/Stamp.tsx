// "Verify a receipt": the six checks of a settlement receipt run in this browser against the chain, revealed one by
// one, ending in a stamp; then any of five forged copies runs the same checks and gets refused.
import { useEffect, useRef, useState } from "react";
import type { ReceiptVerification, SettlementReceipt } from "@qorechain/rdk";
import { receiptFor, verifyReceipt } from "./chain.ts";
import { failedChecks, receiptForgeries, type CheckKey } from "./forge.ts";
import { dataSource } from "./net.ts";
import { shortHash } from "./format.ts";

export const RECEIPT_CHECKS: [CheckKey, string, string][] = [
  ["rollupLayerBinding", "Rollup bound to its layer", "setoff-1 is registered on qorechain-diana with this layer"],
  ["batchStateRoot", "State root on chain", "the batch QoreChain stored carries this exact state root"],
  ["anchorOnChain", "Anchor matches", "an anchor on chain matches every field of the receipt"],
  ["creatorAuthority", "Signer read from chain", "the ML-DSA-87 key is the rollup creator's, read from the PQC registry"],
  ["pqcSignature", "ML-DSA-87 signature", "the post-quantum signature verifies over the anchor"],
  ["chainBinding", "Bound to this chain", "the receipt names qorechain-diana, so it cannot be replayed elsewhere"],
];

/** Not the rollup's creator: the published observer, a registered account. */
const NOT_THE_CREATOR = "qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp";
const STEP_MS = 320;

type Field = "stateRoot" | "pqcSignature" | "creator" | "layerHeight" | "chainId";
const FIELD: Record<string, Field> = { root: "stateRoot", sig: "pqcSignature", creator: "creator", height: "layerHeight", chain: "chainId" };

interface Shown {
  id: string; // "real" or a forgery id
  label: string;
  result?: ReceiptVerification;
  error?: string;
  ms?: number;
  revealed: number; // how many checks are shown
  change?: { field: Field; from: string; to: string };
}

const clip = (v: string | number) => {
  const s = String(v);
  return s.length > 18 ? `…${s.slice(-12)}` : s;
};

/** Where the two values first differ, shown around that spot. */
function around(a: string, b: string): [string, string] {
  if (a.length < 24) return [a, b];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 6);
  return [`…${a.slice(from, i + 6)}…`, `…${b.slice(from, i + 6)}…`];
}

export function ReceiptStamp({ batchIndex, compact, autoVerify }: { batchIndex: number; compact?: boolean; autoVerify?: boolean }) {
  const [receipt, setReceipt] = useState<SettlementReceipt>();
  const [shown, setShown] = useState<Shown>();
  const [busy, setBusy] = useState(false);
  const [tally, setTally] = useState<{ tried: string[]; refused: string[] }>({ tried: [], refused: [] });
  const timer = useRef<ReturnType<typeof setInterval>>();
  const zone = useRef<HTMLDivElement>(null);
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => () => clearInterval(timer.current), []);

  const reveal = (s: Shown) => {
    clearInterval(timer.current);
    if (reduced) return setShown({ ...s, revealed: RECEIPT_CHECKS.length });
    setShown({ ...s, revealed: 0 });
    let n = 0;
    timer.current = setInterval(() => {
      n++;
      setShown((p) => (p ? { ...p, revealed: n } : p));
      if (n >= RECEIPT_CHECKS.length) clearInterval(timer.current);
    }, STEP_MS);
  };

  const run = async (id: string) => {
    setBusy(true);
    clearInterval(timer.current);
    const label = id === "real" ? `Batch ${batchIndex}, as the chain settled it` : "";
    setShown({ id, label, revealed: -1 });
    const t0 = performance.now();
    try {
      const r = receipt ?? (await receiptFor(batchIndex));
      setReceipt(r);
      if (id === "real") {
        const result = await verifyReceipt(r);
        reveal({ id, label, result, ms: performance.now() - t0, revealed: 0 });
      } else {
        const f = receiptForgeries(r, NOT_THE_CREATOR).find((x) => x.id === id)!;
        const field = FIELD[id];
        const [from, to] = around(String(r[field]), String(f.receipt[field]));
        const t1 = performance.now();
        const result = await verifyReceipt(f.receipt);
        setTally((t) => ({
          tried: t.tried.includes(id) ? t.tried : [...t.tried, id],
          refused: result.valid || t.refused.includes(id) ? t.refused : [...t.refused, id],
        }));
        reveal({ id, label: f.label, result, ms: performance.now() - t1, revealed: 0, change: { field, from, to } });
      }
    } catch (e) {
      setShown({ id, label, error: (e as Error).message, revealed: 0 });
    } finally {
      setBusy(false);
    }
  };

  // A deep link (#/batches?batch=0&verify=1) shows the verdict without a click.
  const auto = useRef(autoVerify);
  const fromDeepLink = useRef(!!autoVerify);
  useEffect(() => {
    if (!auto.current) return;
    auto.current = false;
    void run("real");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const forgeries = receipt ? receiptForgeries(receipt, NOT_THE_CREATOR) : [];
  const tryAll = async () => {
    for (const f of forgeries) {
      await run(f.id);
      await new Promise((r) => setTimeout(r, reduced ? 300 : STEP_MS * RECEIPT_CHECKS.length + 700));
    }
  };
  const done = shown?.result && shown.revealed >= RECEIPT_CHECKS.length;
  const valid = shown?.result?.valid;
  const failed = shown?.result ? new Set(failedChecks(shown.result)) : new Set<CheckKey>();
  const passed = shown?.result ? RECEIPT_CHECKS.length - failed.size : 0;
  const firstFailed = RECEIPT_CHECKS.find(([k]) => failed.has(k))?.[0];
  // On narrow screens the stamp sits below the checks: bring it into view when it lands.
  useEffect(() => {
    if (done && fromDeepLink.current) {
      // Opened from a deep link: bring the verdict itself on screen, wherever the batch sits in the list.
      fromDeepLink.current = false;
      zone.current?.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    } else if (done && window.innerWidth < 900) zone.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [done, shown?.id, reduced]);
  const where = dataSource() === "snapshot" ? "against the recorded chain responses shipped with this page" : "against qorechain-diana, live";

  return (
    <div className={`stamp-card ${compact ? "compact" : ""}`}>
      <div className="stamp-body">
        <div className="stamp-head">
          <p className="kicker">Settlement receipt · batch {batchIndex}</p>
          <p className="stamp-title">{shown?.label || `Six checks, run in your browser ${where}`}</p>
          {shown?.change && (
            <p className="stamp-diff">
              <code>{shown.change.field}</code> <span className="was">{clip(shown.change.from)}</span> → <span className="now">{clip(shown.change.to)}</span>
            </p>
          )}
        </div>
        <ol className="stamp-checks" aria-live="polite">
          {RECEIPT_CHECKS.map(([k, label, why], i) => {
            const state = !shown || shown.revealed === -1 ? (shown ? "checking" : "idle") : i < shown.revealed ? (failed.has(k) ? "bad" : "ok") : shown.result ? "checking" : "idle";
            return (
              <li key={k} className={`sc ${state}`}>
                <span className="sc-mark" aria-hidden="true" />
                <span className="sc-label">
                  {label}
                  {state === "bad" && k === firstFailed && <span className="caught">caught</span>}
                </span>
                <span className="sc-why">{why}</span>
                <span className="sr-only">{state === "ok" ? "passed" : state === "bad" ? "failed" : state === "checking" ? "checking" : ""}</span>
              </li>
            );
          })}
        </ol>
        {shown?.error && <p className="check bad">{shown.error}</p>}
        <div className="stamp-actions">
          <button type="button" onClick={() => void run("real")} disabled={busy}>
            {shown?.id === "real" && busy ? "Reading the chain…" : shown ? "Verify the real receipt again" : "Verify the receipt"}
          </button>
          {receipt && (
            <div className="forge-chips" role="group" aria-label="Forge a copy">
              <span className="muted">Forge a copy:</span>
              {forgeries.map((f) => (
                <button key={f.id} type="button" className={`chip ${shown?.id === f.id ? "on" : ""} ${tally.refused.includes(f.id) ? "done" : ""}`} onClick={() => void run(f.id)} disabled={busy} title={f.label}>
                  {f.change}
                </button>
              ))}
              <button type="button" className="ghost all" onClick={() => void tryAll()} disabled={busy}>
                Try all five
              </button>
            </div>
          )}
          {tally.tried.length > 0 && (
            <p className="forge-tally" aria-live="polite">
              <strong>{tally.tried.length}</strong> of 5 forgeries tried, <strong>{tally.refused.length}</strong> refused
            </p>
          )}
        </div>
      </div>
      <div className="stamp-zone" aria-live="polite" ref={zone}>
        {done ? (
          <div key={`${shown!.id}-${String(valid)}`} className={`stamp ${valid ? "verified" : "refused"}`} role="img" aria-label={valid ? `Verified, ${passed} of 6 checks` : `Refused, ${failed.size} of 6 checks failed`}>
            <span className="stamp-ring">
              <span className="stamp-top">{valid ? "setoff-1 · ML-DSA-87" : "forged copy"}</span>
              <strong>{valid ? "Verified" : "Refused"}</strong>
              <span className="stamp-count">{passed} / 6 checks</span>
              <span className="stamp-bottom">{shown?.ms !== undefined ? `${shown.ms < 1000 ? `${Math.max(1, Math.round(shown.ms))} ms` : `${(shown.ms / 1000).toFixed(2)} s`} in this browser` : ""}</span>
            </span>
          </div>
        ) : (
          <div className={`stamp-wait ${shown && !shown.error ? "running" : ""}`} aria-hidden="true">
            <span>{shown && !shown.error ? "checking" : "not yet checked"}</span>
          </div>
        )}
        {done && receipt && (
          <p className="stamp-foot muted">
            State root <code title={receipt.stateRoot}>{shortHash(receipt.stateRoot)}</code>, layer height {receipt.layerHeight}
          </p>
        )}
      </div>
    </div>
  );
}

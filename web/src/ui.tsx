import { useEffect, useState, type ReactNode } from "react";
import { evmReceiptCurl, explorerAddress, explorerTx } from "./config.ts";
import { bytesLabel, qor, relative, shortHash, who } from "./format.ts";
import type { Freshness } from "./data.tsx";
import { dataSource, recordingStamp, type Stamp } from "./net.ts";
import { stampLine } from "./summary.ts";

/** The recording's one stamp (public/summary.json), once it has loaded. */
export function useStamp(): Stamp | undefined {
  const [stamp, setStamp] = useState<Stamp>();
  useEffect(() => {
    let alive = true;
    void recordingStamp().then((s) => alive && setStamp(s)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return stamp;
}

/**
 * Where the page's data came from: "Recorded 3 min ago, reading live…" while the live read runs behind the
 * recording shipped with the page, then "Live". `data-freshness` carries the source for tests.
 */
export function FreshnessBadge({ f, error }: { f?: Freshness; error?: string }) {
  const stamp = useStamp();
  if (!f) return null;
  const recorded = f.source === "recorded";
  const busy = !!f.pending && !error;
  // The recording's one stamp ("recorded at <UTC>, block N"), the same on every page.
  const when = stamp && (!f.recordedAt || f.recordedAt === stamp.recordedAt) ? stampLine(stamp).replace(/^recorded/, "") : f.recordedAt ? ` ${relative(f.recordedAt)}` : "";
  const text = !recorded ? "Live" : `Recorded${when}${busy ? (dataSource() === "snapshot" ? ", re-checking every signature…" : ", reading live…") : error ? "; the live read failed" : ""}`;
  return (
    <span className={`freshness ${recorded ? "recorded" : "live"}${busy ? " pending" : ""}`} data-freshness={f.source} role="status">
      <span className="freshness-dot" aria-hidden="true" />
      {text}
    </span>
  );
}

export function TxLink({ hash }: { hash: string }) {
  const [copied, setCopied] = useState<string>();
  const url = explorerTx(hash);
  const copy = (what: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(undefined), 1200);
    });
  };
  return (
    <span className="tx">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" title={`${hash}: the transaction as the testnet REST returns it`}>
          {shortHash(hash)}
        </a>
      ) : (
        <code title={`${hash} (EVM lane: check it with eth_getTransactionReceipt)`}>{shortHash(hash)}</code>
      )}
      <button type="button" className="copy" aria-label={`Copy transaction hash ${hash}`} onClick={() => copy("hash", hash)}>
        {copied === "hash" ? "Copied" : "Copy"}
      </button>
      {!url && (
        <button type="button" className="copy" aria-label={`Copy a JSON-RPC command that reads the receipt of ${hash}`} title="Copies a curl command: eth_getTransactionReceipt on the testnet EVM RPC" onClick={() => copy("rpc", evmReceiptCurl(hash))}>
          {copied === "rpc" ? "Copied" : "RPC check"}
        </button>
      )}
    </span>
  );
}

export function Hash({ value, n = 8 }: { value: string; n?: number }) {
  return (
    <code className="hash" title={value}>
      {shortHash(value, n)}
    </code>
  );
}

export function Who({ address }: { address: string }) {
  const name = who(address);
  const plain = address.startsWith("deposit:") ? address.slice(8) : address;
  return (
    <a className="who" href={explorerAddress(plain)} target="_blank" rel="noreferrer" title={plain}>
      {name}
    </a>
  );
}

export function Amount({ uqor, sign }: { uqor: bigint | number | string; sign?: boolean }) {
  const v = BigInt(uqor);
  return (
    <span className="amount">
      {sign && v > 0n ? "+" : ""}
      {qor(v)} <span className="unit">QOR</span>
    </span>
  );
}

/** A sealed post drawn as an engraved strip whose length follows its size in bytes. */
export function SealedStrip({ size, max = 6144 }: { size: number; max?: number }) {
  const pct = Math.max(6, Math.min(100, (size / max) * 100));
  return (
    <span className="strip-wrap" title={`${bytesLabel(size)} of ciphertext`}>
      <span className="strip" style={{ width: `${pct}%` }} />
    </span>
  );
}

export function Check({ ok, yes, no }: { ok: boolean | undefined; yes: string; no: string }) {
  if (ok === undefined) return <span className="check pending">Not checked yet</span>;
  return <span className={`check ${ok ? "ok" : "bad"}`}>{ok ? yes : no}</span>;
}

export function Section({ title, aside, children, id }: { title: string; aside?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="section" id={id} aria-labelledby={id ? `${id}-h` : undefined}>
      <header className="section-head">
        <h2 id={id ? `${id}-h` : undefined}>{title}</h2>
        {aside && <div className="section-aside">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

/** Grey placeholder lines in the shape of the content to come. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} style={{ width: `${92 - ((i * 37) % 40)}%`, animationDelay: `${i * 80}ms` }} />
      ))}
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <div className="state loading" role="status">
      <p>
        <span className="spinner" aria-hidden="true" /> Reading {what} from qorechain-diana and checking every signature in
        this browser…
      </p>
      <div className="skeleton-hero" aria-hidden="true">
        <Skeleton rows={3} />
        <span className="skeleton-card" />
      </div>
      <Skeleton rows={6} />
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state error" role="alert">
      <p>{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Read the chain again
        </button>
      )}
    </div>
  );
}

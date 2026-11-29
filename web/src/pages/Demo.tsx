// One clearing cycle, played back (or run live on the dev server) with the outsider's and a member's view side by side.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Replay, SeenObligation } from "@setoff/core";
import type { ChainEntry } from "../chain.ts";
import { PERSONAS } from "../config.ts";
import { replayAs, useChain } from "../data.tsx";
import { DEMO_READER } from "../demo-reader.ts";
import {
  PHASES, demoRows, mmss, neverMoved, parseDemoLog, phaseAt, phaseStarts, roleName, runFacts, withNames,
  type DemoEvent, type DemoRow, type PostEvent, type RecordedRun,
} from "../demoRun.ts";
import { bytesLabel, hex, qor } from "../format.ts";
import { ReceiptStamp } from "../Stamp.tsx";
import { routeParam } from "../tour.ts";
import { Amount, TxLink, Who } from "../ui.tsx";

const SPEEDS = [1, 4, 16] as const;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const DEV = import.meta.env.DEV;

type Live = { state: "off" } | { state: "confirm" } | { state: "running"; startedAt: number } | { state: "failed"; message: string };

function useRecordedRun() {
  const [run, setRun] = useState<RecordedRun>();
  const [error, setError] = useState<string>();
  const load = useCallback(() =>
    fetch(`${import.meta.env.BASE_URL}demo/last-run.json`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<RecordedRun>) : Promise.reject(new Error(`no recorded run (${r.status})`))))
      .then(setRun)
      .catch((e: Error) => setError(e.message)), []);
  useEffect(() => void load(), [load]);
  return { run, error, reload: load };
}

/** Whether this page is served by the dev server with the live runner (never in the static build). */
function useRunner() {
  const [status, setStatus] = useState<{ available: boolean; reason?: string; running: boolean }>();
  useEffect(() => {
    if (!DEV) return;
    fetch("/api/demo/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : undefined))
      .then(setStatus)
      .catch(() => undefined);
  }, []);
  return status;
}

/** The same inbox replayed with the published observer key, here in the browser. */
function useMemberReplay(entries: ChainEntry[] | undefined, operator: string | undefined) {
  const [member, setMember] = useState<Replay>();
  const n = entries?.length ?? 0;
  useEffect(() => {
    if (!entries || !operator || !DEMO_READER) return;
    let gone = false;
    void replayAs(entries, operator, { ...DEMO_READER, label: "Observer" }).then((r) => !gone && setMember(r)).catch(() => undefined);
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, operator]);
  return member;
}

function personaByPrefix(prefix: string) {
  return PERSONAS.find((p) => p.addresses.some((a) => a.startsWith(prefix)));
}

function Cipher({ entry, bytes }: { entry?: ChainEntry; bytes: number }) {
  const h = entry ? hex(entry.payload.slice(64, 64 + 54)) : undefined;
  return (
    <div className="cipher">
      <code aria-label={`${bytesLabel(bytes)} of ciphertext`}>{h ? h.match(/.{1,4}/g)!.join(" ") : "reading the chain…"}</code>
      <span className="cipher-meta">
        {bytesLabel(bytes)} ciphertext · who? to whom? how much? <em>sealed</em>
      </span>
    </div>
  );
}

function Opened({ o }: { o?: SeenObligation }) {
  if (!o) return <p className="muted unsealing">Opening with the epoch key…</p>;
  const ob = o.obligation;
  return (
    <div className="opened-ob">
      <p>
        <Who address={ob.debtor} /> owes <Who address={ob.creditor} /> <Amount uqor={ob.amount} />
      </p>
      {ob.memo && <p className="memo">“{ob.memo}”</p>}
      <span className={`check ${o.status === "valid" ? "ok" : "bad"}`}>{o.status === "valid" ? "debtor's ML-DSA-87 signature verifies" : o.status}</span>
    </div>
  );
}

interface Ctx {
  byTx: Map<string, ChainEntry>;
  member?: Replay;
  outsider?: Replay;
  epoch?: number;
  t: number;
}

function obligationAt(r: Replay | undefined, seq: bigint | undefined): SeenObligation | undefined {
  if (!r || seq === undefined) return undefined;
  for (const v of r.epochs.values()) {
    const o = v.obligations.find((x) => x.seq === seq);
    if (o) return o;
  }
  return undefined;
}

function Chips({ posts, t, render }: { posts: PostEvent[]; t: number; render: (p: PostEvent) => ReactNode }) {
  return (
    <ul className="chips">
      {posts.map((p) => (
        <li key={p.txHash} className={p.t <= t ? "in" : "ghost"}>
          {render(p)}
        </li>
      ))}
    </ul>
  );
}

function rowText(row: DemoRow): { who: string; what: string } {
  if (row.kind === "batch") return { who: "Operator", what: `submits batch ${row.batch.batch}, anchored with ML-DSA-87` };
  if (row.kind === "keys") return { who: "Operator", what: "seals the epoch key to each member (ML-KEM-1024)" };
  if (row.kind === "cosigns") return { who: "Each member", what: "recomputes the plan from what it opened and co-signs (ML-DSA-87)" };
  const p = row.post, w = p.what;
  switch (w.type) {
    case "open": return { who: "Operator", what: `opens epoch ${w.epoch}` };
    case "sealed": return { who: roleName(w.debtor), what: `signs what it owes ${roleName(w.creditor)}; ${p.actor === w.debtor ? "posts it sealed from its own account" : "relayed sealed by the operator"}` };
    case "statement": return { who: "Operator", what: "publishes the net payment plan" };
    case "transfer": return { who: roleName(p.actor), what: `pays its net on the ledger (qledger-v1, ML-DSA-44)` };
    default: return { who: roleName(p.actor), what: p.text };
  }
}

function ChainCell({ row, c }: { row: DemoRow; c: Ctx }) {
  if (row.kind === "keys") {
    return (
      <Chips
        posts={row.posts}
        t={c.t}
        render={(p) => (
          <span title={p.what.type === "key" && p.what.registryKey ? `Sealed to the ML-KEM-1024 key ${p.what.registryKey}… registered on chain` : undefined}>
            {p.what.type === "key" ? roleName(p.what.to) : ""} <span className="muted">{bytesLabel(p.bytes)}</span>
          </span>
        )}
      />
    );
  }
  if (row.kind === "cosigns") {
    return <Chips posts={row.posts} t={c.t} render={(p) => <>{roleName(p.actor)} <code>{p.what.type === "cosign" ? p.what.hashPrefix.slice(0, 8) : ""}…</code></>} />;
  }
  if (row.kind === "batch") return <p>Batch {row.batch.batch}: {row.batch.entries} inbox entries settled, state root signed with the operator's ML-DSA-87 key</p>;
  const p = row.post, w = p.what, entry = c.byTx.get(p.txHash);
  if (w.type === "sealed") return <Cipher entry={entry} bytes={p.bytes} />;
  if (w.type === "open") return <p>Epoch {w.epoch} opened, its members listed by address, signed by the operator</p>;
  if (w.type === "transfer") {
    const to = personaByPrefix(w.to);
    return <p>Ledger transfer: <strong>{w.qor} QOR</strong> to {to ? to.name : w.to}</p>;
  }
  if (w.type === "statement") {
    let stmt: { debtor: string; creditor: string; amount: bigint }[] | undefined;
    for (const v of c.outsider?.epochs.values() ?? []) {
      const s = v.statements.find((x) => entry && x.seq === entry.seq);
      if (s) stmt = s.statement.payments;
    }
    return stmt ? (
      <div>
        <p>Net plan, public: {stmt.length} payment{stmt.length === 1 ? "" : "s"}</p>
        <ul className="plan">
          {stmt.map((x, i) => (
            <li key={i}>
              <Who address={x.debtor} /> pays <Who address={x.creditor} /> <Amount uqor={x.amount} />
            </li>
          ))}
        </ul>
      </div>
    ) : (
      <p>Net plan published ({bytesLabel(p.bytes)})</p>
    );
  }
  return <p>{p.text}</p>;
}

function MemberCell({ row, c }: { row: DemoRow; c: Ctx }) {
  if (row.kind === "post" && row.post.what.type === "sealed") {
    const entry = c.byTx.get(row.post.txHash);
    return <Opened o={obligationAt(c.member, entry?.seq)} />;
  }
  if (row.kind === "post" && row.post.what.type === "statement") {
    const entry = c.byTx.get(row.post.txHash);
    for (const v of c.member?.epochs.values() ?? []) {
      const s = v.statements.find((x) => entry && x.seq === entry.seq);
      if (s && v.expected) {
        const same = s.hash.every((b, i) => b === v.expected!.hash[i]);
        return <span className={`check ${same ? "ok" : "bad"}`}>{same ? `Recomputed from the ${v.expected.statement.count} obligations it opened: the same plan` : "Does not match: no member co-signs"}</span>;
      }
    }
    return <p className="muted">Recomputing the plan…</p>;
  }
  if (row.kind === "keys") {
    const fromRegistry = row.posts.some((p) => p.what.type === "key" && p.what.registryKey);
    return (
      <p className="muted">
        Each envelope opens with one member's ML-KEM-1024 key only{fromRegistry ? ", the key it registered on chain" : ""}. This page opens the
        observer's, published on purpose.
      </p>
    );
  }
  if (row.kind === "cosigns") {
    const court = row.posts.find((p) => p.what.type === "cosign" && p.what.court)?.what;
    return (
      <span className="check ok">
        The same plan hash this member computed{court && court.type === "cosign" ? `, signed for the ClearingCourt ${court.court}…` : ""}
      </span>
    );
  }
  return <p className="muted">Public: the same for everyone</p>;
}

export function Demo() {
  const { snapshot, entries, outsider, refresh } = useChain();
  const { run, error: runError, reload } = useRecordedRun();
  const runner = useRunner();
  const member = useMemberReplay(entries, snapshot?.rollup.creator);
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  const [liveLines, setLiveLines] = useState<string[]>();
  const [live, setLive] = useState<Live>({ state: "off" });
  const lines = liveLines ?? run?.lines ?? [];
  const events = useMemo<DemoEvent[]>(() => parseDemoLog(lines), [lines]);
  const facts = useMemo(() => runFacts(events), [events]);
  const rows = useMemo(() => demoRows(events), [events]);
  const starts = useMemo(() => phaseStarts(events), [events]);
  const duration = Math.max(facts.duration, 1);

  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(4);
  const started = useRef(false);
  const follow = useRef(true);

  // Autoplay the recorded run once it is loaded (at the end for reduced motion).
  useEffect(() => {
    if (!run || started.current || liveLines) return;
    started.current = true;
    if (reduced || routeParam(window.location.hash, "at") === "end") {
      follow.current = false;
      setT(duration);
    }
    else setPlaying(true);
  }, [run, duration, reduced, liveLines]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setT((p) => {
        const n = Math.min(duration, p + dt * speed);
        if (n >= duration) setPlaying(false);
        return n;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, duration]);

  // While a live run streams, the playhead follows it and the chain is re-read as posts land.
  const running = live.state === "running";
  useEffect(() => {
    if (running) setT(facts.duration);
  }, [running, facts.duration]);
  const lastRefresh = useRef(0);
  const posts = events.filter((e) => e.kind === "post" || e.kind === "batch").length;
  useEffect(() => {
    if (!running || posts === 0) return;
    const now = Date.now();
    if (now - lastRefresh.current < 8000) return;
    lastRefresh.current = now;
    refresh();
  }, [running, posts, refresh]);

  const attach = useCallback(() => {
    const es = new EventSource("/api/demo/stream");
    const got: string[] = [];
    setLiveLines([]);
    es.addEventListener("hello", (ev) => {
      const d = JSON.parse((ev as MessageEvent).data) as { startedAt?: string };
      setLive({ state: "running", startedAt: d.startedAt ? Date.parse(d.startedAt) : Date.now() });
    });
    es.addEventListener("line", (ev) => {
      got.push((JSON.parse((ev as MessageEvent).data) as { text: string }).text);
      setLiveLines([...got]);
    });
    es.addEventListener("end", (ev) => {
      es.close();
      const { code } = JSON.parse((ev as MessageEvent).data) as { code: number | null };
      if (code === 0) {
        setLive({ state: "off" });
        setT(Number.MAX_SAFE_INTEGER);
        refresh();
        // The run just saved is the recorded run now: show it as one (scrubbable, from the file).
        void reload().then(() => setLiveLines(undefined));
      } else {
        const tail = got.filter((l) => !/^\d\d:\d\d:\d\d/.test(l.trim())).slice(-2).join(" ");
        setLive({ state: "failed", message: `The run stopped (exit ${code ?? "?"}). ${tail}`.trim() });
      }
    });
    es.onerror = () => {
      es.close();
      setLive((l) => (l.state === "running" ? { state: "failed", message: "Lost the connection to the dev server." } : l));
    };
  }, [refresh, reload]);

  useEffect(() => {
    if (runner?.running && live.state === "off" && !liveLines) attach();
  }, [runner, live.state, liveLines, attach]);

  const startLive = async () => {
    setPlaying(false);
    const res = await fetch("/api/demo/run", { method: "POST" });
    if (res.status === 202 || res.status === 409) return attach();
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setLive({ state: "failed", message: body.error ?? `The dev server answered ${res.status}` });
  };

  const now = Math.min(t, duration);
  const phase = phaseAt(events, now);
  const visible = events.filter((e) => e.t <= now);
  const narr = [...visible].reverse().find((e) => e.kind === "step");
  const ended = facts.complete && now >= duration && !running;

  const byTx = useMemo(() => new Map((entries ?? []).map((e) => [e.txHash.toUpperCase(), e])), [entries]);
  const ctx: Ctx = { byTx, member, outsider, epoch: facts.epoch, t: now };

  // Running tally from the member's view (amounts) and the public plan.
  let gross = 0n, opened = 0, sealedSeen = 0;
  for (const r of rows) {
    if (r.kind !== "post" || r.post.what.type !== "sealed" || r.t > now) continue;
    sealedSeen++;
    const o = obligationAt(member, byTx.get(r.post.txHash)?.seq);
    if (o) {
      opened++;
      gross += o.obligation.amount;
    }
  }
  const sealedTotal = rows.filter((r) => r.kind === "post" && r.post.what.type === "sealed").length;
  const transfers = rows.filter((r) => r.kind === "post" && r.post.what.type === "transfer" && r.t <= now) as Extract<DemoRow, { kind: "post" }>[];
  const moved = transfers.reduce((s, r) => s + (r.post.what.type === "transfer" ? r.post.what.qor : 0), 0);
  const planSeen = visible.some((e) => e.kind === "plan" || (e.kind === "post" && e.what.type === "statement"));
  const plan = events.find((e): e is Extract<DemoEvent, { kind: "plan" }> => e.kind === "plan");
  // What an outsider replaying the chain reads of this epoch's obligations, from its own replay (none).
  const outsiderRead = facts.epoch !== undefined ? (outsider?.epochs.get(BigInt(facts.epoch))?.obligations.length ?? 0) : 0;

  // Follow the newest row while playing, until the visitor scrolls on their own.
  useEffect(() => {
    const stop = () => (follow.current = false);
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchmove", stop, { passive: true });
    return () => {
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
    };
  }, []);
  const shownRows = rows.filter((r) => r.t <= now).length;
  useEffect(() => {
    if (!follow.current || (!playing && !running) || shownRows === 0) return;
    const el = document.querySelectorAll(".lane-row")[shownRows - 1];
    el?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [shownRows, playing, running, reduced]);
  useEffect(() => {
    if (ended && follow.current) document.querySelector(".finale")?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [ended, reduced]);
  // Keep the current step visible in the rail when it scrolls sideways (narrow screens).
  const rail = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const li = rail.current?.querySelector<HTMLElement>("li.now");
    if (rail.current && li) rail.current.scrollLeft = Math.max(0, li.offsetLeft - 24);
  }, [phase]);

  const recordedDate = run ? new Date(run.recordedAt) : undefined;
  const elapsed = live.state === "running" ? Math.max(0, (Date.now() - live.startedAt) / 1000) : 0;
  const [, force] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => force((x) => x + 1), 1000);
    return () => clearInterval(id);
  }, [running]);

  return (
    <div className="demo">
      <header className="page-head demo-head">
        <p className="kicker">Demo · one clearing cycle on qorechain-diana</p>
        <h1>Five debts go in sealed. Two payments come out.</h1>
        <p className="lede">
          One real epoch of setoff-1, every step a transaction. Each row shows what anyone reading the chain gets, next to
          the same bytes opened in this browser with a member's ML-KEM-1024 key (the observer's, published on purpose).
          Scrub the timeline or jump to a step, then verify the batch's receipt and try to forge it.
        </p>
      </header>

      <div className="player" role="group" aria-label="Playback">
        <button type="button" className="play" onClick={() => { follow.current = true; if (now >= duration) { setT(0); setPlaying(true); } else setPlaying((p) => !p); }} disabled={running || !events.length} aria-label={playing ? "Pause" : now >= duration ? "Replay from the start" : "Play"}>
          {playing ? "❚❚" : now >= duration ? "↺" : "▶"}
        </button>
        <div className="player-mid">
          <p className="narration" aria-live="polite">
            {narr && narr.kind === "step" ? cap(withNames(narr.title)) : events.length ? "Press play" : running ? "Starting the run on the testnet…" : runError ? `No recorded run: ${runError}` : "Loading the recorded run…"}
          </p>
          <div className="scrub">
            <input
              type="range" min={0} max={duration} step={0.25} value={now} disabled={running}
              aria-label="Time in the cycle" aria-valuetext={`${mmss(now)} of ${mmss(duration)}`}
              onChange={(e) => {
                setPlaying(false);
                setT(Number(e.target.value));
              }}
            />
            <div className="scrub-ticks" aria-hidden="true">
              {PHASES.map((p) =>
                starts[p.id] !== undefined ? <span key={p.id} className={phase === p.id ? "on" : ""} style={{ left: `${(starts[p.id]! / duration) * 100}%` }} /> : null,
              )}
            </div>
          </div>
        </div>
        <div className="player-end">
          <span className="clock">{running ? `live ${mmss(elapsed)}` : `${mmss(now)} / ${mmss(duration)}`}</span>
          <div className="speeds" role="radiogroup" aria-label="Speed">
            {SPEEDS.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={speed === s} className={speed === s ? "on" : ""} onClick={() => setSpeed(s)} disabled={running} title={s === 1 ? "Real time" : undefined}>
                {s}×
              </button>
            ))}
          </div>
        </div>
      </div>

      <ol className="phase-rail" aria-label="Steps of the cycle" ref={rail}>
        {PHASES.map((p, i) => {
          const at = starts[p.id];
          const idx = PHASES.findIndex((x) => x.id === phase);
          const state = phase === "done" || (idx > i) ? "done" : idx === i ? "now" : "todo";
          return (
            <li key={p.id} className={state}>
              <button type="button" className="rail-btn" disabled={at === undefined || running} onClick={() => { setPlaying(false); setT((at ?? 0) + 0.01); }}>
                <span className="rail-n">{i + 1}</span>
                {p.label}
              </button>
            </li>
          );
        })}
      </ol>

      <div className="tally" aria-live="off">
        <div>
          <span>Owed, gross <em>members only</em></span>
          <strong>{opened ? `${qor(gross)} QOR` : "—"}</strong>
          <small>{opened} of {sealedSeen} obligations opened here</small>
        </div>
        <div>
          <span>Readable by an outsider</span>
          <strong className="seal-num">{Math.min(outsiderRead, sealedSeen)} of {sealedSeen}</strong>
          <small>{sealedSeen ? `${bytesLabel(rows.filter((r) => r.kind === "post" && r.post.what.type === "sealed" && r.t <= now).reduce((s, r) => s + (r.kind === "post" ? r.post.bytes : 0), 0))} of ciphertext` : "nothing posted yet"}</small>
        </div>
        <div>
          <span>Moved on the ledger</span>
          <strong className="open-num">{transfers.length ? `${moved} QOR` : planSeen ? "0 QOR" : "—"}</strong>
          <small>{planSeen ? `${transfers.length} of ${plan?.payments ?? facts.summary?.payments ?? "?"} net payments` : "waiting for the net plan"}</small>
        </div>
      </div>

      <div className="lanes" role="table" aria-label="Each post of the cycle, as the chain sees it and as a member sees it">
        <div className="lanes-head" role="row">
          <span role="columnheader">Step</span>
          <span role="columnheader">What the chain shows anyone</span>
          <span role="columnheader">What a member opens</span>
        </div>
        {rows.map((r) => {
          const shown = r.t <= now;
          const { who, what } = rowText(r);
          const tx = r.kind === "post" ? r.post.txHash : r.kind === "batch" ? r.batch.txHash : undefined;
          const sealed = r.kind === "post" && r.post.what.type === "sealed";
          return (
            <div key={r.id} role="row" className={`lane-row ${shown ? "in" : "ghost"} ${sealed ? "is-sealed" : ""}`} aria-hidden={!shown}>
              <div role="cell" className="lane-step">
                <span className="lane-clock">{mmss(r.t)}</span>
                <p>
                  <strong>{who}</strong> {what}
                </p>
                {shown && tx && <TxLink hash={tx} />}
              </div>
              <div role="cell" className="lane-chain">{shown ? <ChainCell row={r} c={ctx} /> : null}</div>
              <div role="cell" className="lane-member">{shown ? <MemberCell row={r} c={ctx} /> : null}</div>
            </div>
          );
        })}
        {!rows.length && <p className="state">{running ? "Waiting for the first transaction…" : ""}</p>}
      </div>

      <section className={`finale ${ended ? "in" : ""}`} aria-labelledby="finale-h">
        {facts.summary ? (
          <>
            <h2 id="finale-h">
              {facts.summary.obligations} obligations, {facts.summary.grossQor} QOR <span aria-hidden="true">→</span> {facts.summary.payments} payments,{" "}
              {facts.summary.settledQor} QOR
            </h2>
            <p className="finale-big">
              <strong>{neverMoved(facts.summary.grossQor, facts.summary.settledQor)}%</strong> of the value never moved. An outsider replaying the
              same inbox read <strong>{facts.outsider?.readable ?? 0} of {facts.outsider?.sealed ?? sealedTotal}</strong> obligations.
            </p>
          </>
        ) : (
          <h2 id="finale-h">The result appears when the batch lands</h2>
        )}
      </section>

      {facts.batch !== undefined && (
        <section className="section" id="receipt" aria-labelledby="receipt-h">
          <header className="section-head">
            <h2 id="receipt-h">Now check batch {facts.batch} yourself</h2>
            <span className="section-aside muted">The same checks the RDK runs, here in your browser</span>
          </header>
          <ReceiptStamp batchIndex={facts.batch} />
        </section>
      )}

      <section className="section run-live" aria-labelledby="live-h">
        <header className="section-head">
          <h2 id="live-h">{runner?.available ? "Run a new cycle on the testnet" : "Where this run comes from"}</h2>
        </header>
        <p className="note">
          {recordedDate && !liveLines ? (
            <>
              Recorded {recordedDate.toUTCString().slice(5, 22)} UTC with <code>npm run demo</code> in <code>ops/</code>
              {run?.source?.startsWith("evidence/") ? <> (log in <code>{run.source}</code>)</> : null}. Every row links to its transaction.
            </>
          ) : liveLines ? (
            <>Streaming from <code>npm run demo</code> on this machine; each row appears when its transaction is in a block.</>
          ) : null}{" "}
          {!runner?.available && (
            <>
              With a clone, keys and a funded operator, <code>npm run dev</code> in <code>web/</code> adds a button here that runs
              a fresh epoch on qorechain-diana (about two minutes) and streams it into this page.
            </>
          )}
        </p>
        {runner?.available && (
          <div className="live-actions">
            {live.state === "off" && (
              <button type="button" className="button" onClick={() => setLive({ state: "confirm" })}>
                Run a new cycle on qorechain-diana
              </button>
            )}
            {live.state === "confirm" && (
              <>
                <button type="button" className="button seal-btn" onClick={() => void startLive()}>
                  Yes, open a new epoch now
                </button>
                <button type="button" className="ghost" onClick={() => setLive({ state: "off" })}>
                  Cancel
                </button>
                <span className="muted">About 20 transactions with the operator's and members' local testnet keys; one run at a time.</span>
              </>
            )}
            {live.state === "running" && <span className="live-badge"><span className="pulse" aria-hidden="true" /> Running on the testnet, {mmss(elapsed)} (about 2:00)</span>}
            {live.state === "failed" && (
              <>
                <span className="check bad">{live.message}</span>
                <button type="button" className="ghost" onClick={() => { setLive({ state: "off" }); setLiveLines(undefined); }}>
                  Back to the recorded run
                </button>
              </>
            )}
          </div>
        )}
        {runner && !runner.available && DEV && <p className="muted">Live runs are off on this machine: {runner.reason}.</p>}
      </section>
    </div>
  );
}

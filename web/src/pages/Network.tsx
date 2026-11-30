// The public watchtower for the whole QoreChain testnet: every rollup the RDK module lists (any VM), its batches, its
// ML-DSA-87 anchors checked on chain, every fraud challenge ever sent against it, and our fleet watcher's re-execution
// verdicts. Live in dev and preview (and with VITE_REST / VITE_EVM); the static build reads public/network.json.
import { Fragment, useEffect, useMemo, useState } from "react";
import { evidenceUrl, explorerAddress, explorerTx } from "../config.ts";
import { FLEET_AUDIT, FLEET_RACES, HAS_RACES } from "../fleetFiles.ts";
import { fleetFor, reexecuted, withRow, type FleetAudit, type FleetVerdicts } from "../fleetEvidence.ts";
import { relative, shortAddr, shortHash } from "../format.ts";
import { dataSource } from "../net.ts";
import { OUR_WATCHERS, fraudSplit, fraudSplitLine, loadNetwork, networkHealth, ourLabel, type AnchorCheck, type Challenge, type NetRollup, type NetworkView } from "../network.ts";
import { ANCHOR_REGISTRY, readRegistry, type RegistryView } from "../registry.ts";
import { readSummary, stampLine, summaryRegistry, type Summary } from "../summary.ts";
import { useStamp } from "../ui.tsx";
import "../network.css";

const BASE = String(import.meta.env.BASE_URL ?? "./");

async function recorded(): Promise<NetworkView | undefined> {
  const r = await fetch(`${BASE}network.json`).catch(() => undefined);
  if (!r?.ok) return undefined;
  return (await r.json().catch(() => undefined)) as NetworkView | undefined;
}

interface Net {
  view?: NetworkView;
  source: "live" | "recorded";
  reading: boolean;
  error?: string;
}

function useNetwork(tick: number): Net {
  const [s, set] = useState<Net>({ source: dataSource() === "snapshot" ? "recorded" : "live", reading: true });
  useEffect(() => {
    let live = true;
    void (async () => {
      const base = await recorded();
      if (!live) return;
      if (dataSource() === "snapshot") {
        set({ view: base, source: "recorded", reading: false, error: base ? undefined : "This build has no network recording. Run `npm run snapshot` in web/ before building." });
        return;
      }
      if (base) set({ view: base, source: "recorded", reading: true });
      try {
        let first = true;
        const done = await loadNetwork({
          baseline: base,
          onUpdate: (v) => {
            if (!live) return;
            // Keep showing the recording until the live read has its rollups' batches, then switch over.
            if (first && base && v.rollups.some((r) => r.batches === undefined)) return;
            first = false;
            set({ view: v, source: "live", reading: true });
          },
        });
        if (live) set({ view: done, source: "live", reading: false });
      } catch (e) {
        if (live) set((p) => ({ ...p, reading: false, error: (e as Error).message }));
      }
    })();
    return () => {
      live = false;
    };
  }, [tick]);
  return s;
}

function Addr({ a, full }: { a: string; full?: boolean }) {
  const label = ourLabel(a);
  return (
    <a className={`nw-addr${label ? " is-ours" : ""}`} href={explorerAddress(a)} target="_blank" rel="noreferrer" title={a}>
      <code>{full ? a : shortAddr(a)}</code>
      {label && <span className="nw-ours">{label}</span>}
    </a>
  );
}

function Tx({ hash }: { hash: string }) {
  const url = explorerTx(hash);
  return url ? (
    <a className="nw-tx" href={url} target="_blank" rel="noreferrer" title={hash}>
      <code>{shortHash(hash)}</code>
    </a>
  ) : (
    <code className="nw-tx" title={hash}>{shortHash(hash)}</code>
  );
}

function Pip({ c }: { c: AnchorCheck }) {
  const v = c.verdict;
  const text = v === "valid" ? "valid" : v === "invalid" ? "invalid" : v === "unverifiable" ? "no verdict" : "checking";
  return (
    <span className={`nw-pip ${v ?? "pending"}`} title={`anchor ${c.height}: ${text}${c.reason ? ` (${c.reason})` : ""}`}>
      <span className="sr-only">{`anchor ${c.height} ${text}`}</span>
    </span>
  );
}

function anchorSummary(r: NetRollup): string {
  const a = r.anchors;
  if (!a) return r.error ? "not read" : "reading";
  if (a.count === 0) return "none";
  const checked = a.checks.filter((c) => c.verdict);
  const valid = checked.filter((c) => c.verdict === "valid").length;
  const n = a.count === null ? "many" : String(a.count);
  return checked.length ? `${n}, latest ${valid}/${checked.length} valid` : `${n}, checking`;
}

function fleetSummary(f: FleetVerdicts): { text: string; cls: string } {
  const wrong = f.races.filter((r) => r.verdict === "wrong").length;
  const honest = f.races.filter((r) => r.verdict === "honest").length;
  const parts: string[] = [];
  if (f.audit) parts.push(f.audit.batches ? `${f.audit.reproduced}/${f.audit.batches} reproduced` : "no batch then");
  if (honest || wrong) parts.push(`${honest + wrong} judged live${wrong ? `, ${wrong} wrong` : ""}`);
  if (!parts.length) return { text: "not re-executed", cls: "dim" };
  const ok = f.audit ? f.audit.reproduced === f.audit.batches : true;
  return { text: parts.join(" · "), cls: wrong ? "warn" : ok ? "ok" : "warn" };
}

function statusCls(s?: string) {
  if (!s) return "dim";
  if (/final/.test(s)) return "ok";
  if (/reject|revert|fraud/.test(s)) return "bad";
  return "pending";
}

function RollupDetail({ r, challenges, fleet, audit }: { r: NetRollup; challenges: Challenge[]; fleet: FleetVerdicts; audit: FleetAudit }) {
  return (
    <div className="nw-detail">
      <dl className="nw-facts">
        <div><dt>Creator</dt><dd><Addr a={r.creator} full /></dd></div>
        <div><dt>VM</dt><dd>{r.vm}{r.proofSystem ? `, ${r.proofSystem} proofs` : ""}{r.settlement ? `, ${r.settlement}` : ""}</dd></div>
        <div><dt>Created at block</dt><dd>{r.createdHeight.toLocaleString()}</dd></div>
        <div><dt>Status</dt><dd>{r.status}{r.challengeWindowSec ? `, ${Math.round(r.challengeWindowSec / 60)} min challenge window` : ""}</dd></div>
        {r.latest && (
          <div><dt>Latest batch</dt><dd>#{r.latest.index}, {r.latest.status}{r.latest.submittedAt ? `, submitted at block ${r.latest.submittedAt.toLocaleString()}` : ""}{r.latest.finalizedAt ? `, final at ${r.latest.finalizedAt.toLocaleString()}` : ""}</dd></div>
        )}
      </dl>
      <div className="nw-detail-cols">
        <div>
          <h4>Anchors checked on chain</h4>
          {r.anchors?.checks.length ? (
            <ul className="nw-list">
              {r.anchors.checks.map((c) => (
                <li key={c.height}>
                  <Pip c={c} />
                  <span>height {c.height}</span>
                  <code className="dim">{shortHash(c.stateRoot, 6)}</code>
                  <span className={c.verdict === "valid" ? "ok" : c.verdict === "invalid" ? "bad" : "dim"}>
                    {c.verdict === "valid" ? "ML-DSA-87 valid" : c.verdict === "invalid" ? "signature invalid" : c.verdict === "unverifiable" ? "no verdict" : c.reason ? "not checked" : "checking"}
                  </span>
                  {c.reason && <small className="nw-reason">{c.reason}</small>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="dim">{r.anchors ? "No anchor on chain." : "Reading…"}</p>
          )}
          {r.anchors?.note && <p className="dim nw-small">Anchors {r.anchors.note}.</p>}
        </div>
        <div>
          <h4>Fraud challenges</h4>
          {challenges.length ? (
            <ul className="nw-list">
              {challenges.map((c) => (
                <li key={c.tx + c.batch} className={c.ours ? "is-ours" : undefined}>
                  <span className={c.outcome === "upheld" ? "ok" : "bad"}>{c.outcome}</span>
                  <span>batch {c.batch}, block {c.height.toLocaleString()}</span>
                  <Addr a={c.challenger} />
                  {c.reason && <small className="nw-reason">{c.reason}</small>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="dim">None on record.</p>
          )}
        </div>
        <div>
          <h4>Fleet watcher re-execution</h4>
          {fleet.audit ? (
            <p className="nw-small">
              {fleet.audit.at ? `Every batch re-executed from the recorded inbox, ${stampLine({ recordedAt: fleet.audit.at, block: 0 })}` : `Audit ${audit.at ? new Date(audit.at).toUTCString().slice(5, 22) : ""} UTC`}: {fleet.audit.result}
              {fleet.audit.inbox !== undefined ? ` (inbox ${fleet.audit.inbox.toLocaleString()} entries)` : ""}.
            </p>
          ) : (
            <p className="dim nw-small">{r.vm === "qledger-v1" ? "Not in the last audit." : `Not re-executed: the fleet watcher replays qledger-v1 only, this rollup runs ${r.vm}.`}</p>
          )}
          {fleet.races.length > 0 && (
            <ul className="nw-list">
              {fleet.races.slice(0, 12).map((b) => (
                <li key={`${b.batch}-${b.height ?? ""}-${b.text}`}>
                  <span className={b.verdict === "honest" ? "ok" : b.verdict === "wrong" ? "bad" : "dim"}>{b.verdict === "honest" ? "reproduced" : b.verdict === "wrong" ? "wrong" : "judged"}</span>
                  <span>batch {b.batch}</span>
                  {b.ms !== undefined && <span className="dim">{b.ms} ms</span>}
                  {b.winner && (b.winner.startsWith("qor1") ? <Addr a={b.winner} /> : <span className="dim">{b.winner}</span>)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

type Filter = "all" | "ours" | "refused";
const LEDGER_ROWS = 25;

export function Network() {
  const [tick, setTick] = useState(0);
  const net = useNetwork(tick);
  const view = net.view;
  const [open, setOpen] = useState<string>();
  const [filter, setFilter] = useState<Filter>("all");
  const [allRows, setAllRows] = useState(false);
  const [reg, setReg] = useState<RegistryView>();
  const [regError, setRegError] = useState<string>();
  const [summary, setSummary] = useState<Summary>();
  const stamp = useStamp();
  useEffect(() => {
    let live = true;
    void readSummary().then((s) => live && setSummary(s));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    void (async () => {
      // The static copy: the registry as the recording's summary has it (no fetch of the full recording).
      const sum = dataSource() === "snapshot" ? await readSummary() : undefined;
      return sum ? summaryRegistry(sum) : readRegistry();
    })().then((r) => live && setReg(r)).catch((e) => live && setRegError((e as Error).message));
    return () => {
      live = false;
    };
  }, [tick]);
  // setoff-1: every batch the recording holds, re-executed from its recorded inbox by the snapshot step.
  const audit = useMemo<FleetAudit>(() => {
    const re = summary?.setoff1;
    if (!summary || !re) return FLEET_AUDIT;
    const result = `${re.reproduced} reproduced${re.differ.length ? `, ${re.differ.length} differ (batch ${re.differ.join(", ")})` : ""}`;
    return withRow(FLEET_AUDIT, { rollup: summary.rollup, inbox: re.inbox, batches: re.batches, reproduced: re.reproduced, result, at: summary.recordedAt });
  }, [summary]);

  const health = useMemo(() => (view ? networkHealth(view) : undefined), [view]);
  const byRollup = useMemo(() => {
    const m = new Map<string, Challenge[]>();
    for (const c of view?.challenges ?? []) m.set(c.rollup, [...(m.get(c.rollup) ?? []), c]);
    return m;
  }, [view]);
  const reexec = reexecuted(audit, FLEET_RACES);
  const fleetRollups = audit.rows.filter((r) => r.batches > 0).length;
  const frauds = useMemo(() => (view ? fraudSplit(view.challenges) : undefined), [view]);
  const ledger = useMemo(() => {
    const all = [...(view?.challenges ?? [])].reverse();
    return filter === "ours" ? all.filter((c) => c.ours) : filter === "refused" ? all.filter((c) => c.outcome === "refused") : all;
  }, [view, filter]);
  const maxCatch = Math.max(1, ...(health?.catchers.map((c) => c.upheld + c.refused) ?? [1]));
  const maxBatches = Math.max(1, ...(view?.rollups.map((r) => r.batches ?? 0) ?? [1]));

  return (
    <div className="nw">
      <section className="nw-hero" aria-labelledby="nw-h">
        <div className="nw-wrap">
          <p className="nw-kicker">Public watchtower · qorechain-diana</p>
          <h1 id="nw-h">
            Every rollup on the QoreChain testnet, <span>watched in the open.</span>
          </h1>
          <p className="nw-lede">
            All {view ? view.rollups.length : ""} rollups the chain lists, whatever their VM: their batches, their ML-DSA-87 anchors
            checked by the chain's own pqcVerify precompile, and every fraud challenge ever sent against them, upheld or
            refused, with the account that sent it. Our watchers are marked; every other address is a watcher we do not run.
          </p>
          <p className="nw-source" aria-live="polite">
            <span className={`nw-dot ${net.error ? "down" : net.reading ? "busy" : ""}`} aria-hidden="true" />
            {net.source === "recorded" && view ? (
              <>
                {stamp ? `R${stampLine(stamp).slice(1)}` : `Recorded ${relative(view.recordedAt)} at block ${view.height.toLocaleString()}`}
                {dataSource() === "snapshot" ? " (static copy)" : ", reading the chain live…"}
              </>
            ) : view ? (
              <>Live at block {view.height.toLocaleString()}{net.reading ? ", still reading" : `, read ${relative(view.recordedAt)}`}</>
            ) : net.error ? (
              "The testnet did not answer"
            ) : (
              "Reading qorechain-diana"
            )}
            {!net.reading && dataSource() !== "snapshot" && (
              <button type="button" className="nw-btn" onClick={() => setTick((t) => t + 1)}>
                Read again
              </button>
            )}
          </p>
          {net.error && <p className="nw-error" role="alert">{net.error}</p>}

          <h2 className="nw-h2" id="nw-health">Network health</h2>
          <div className="nw-stats" aria-labelledby="nw-health">
            <div>
              <strong>{health?.rollups ?? "·"}</strong>
              <span>rollups watched{health ? `: ${health.byVm.map((v) => `${v.n} ${v.vm}`).join(", ")}` : ""}</span>
            </div>
            <div>
              <strong>{health ? health.batches.toLocaleString() : "·"}</strong>
              <span>batches submitted, {health?.active ?? "·"} rollups active</span>
            </div>
            <div>
              <strong>{reexec.toLocaleString()}</strong>
              <span>batches re-executed by our fleet watcher from public inboxes ({fleetRollups} rollups){HAS_RACES ? ", audit and live races" : ""}</span>
            </div>
            <div>
              <strong>
                {health ? health.anchorsValid : "·"}
                <em>/{health?.anchorsChecked ?? "·"}</em>
              </strong>
              <span>latest anchors valid under pqcVerify, of {health ? health.anchors.toLocaleString() : "·"}{view?.rollups.some((r) => r.anchors?.count === null) ? "+" : ""} on chain</span>
            </div>
            <div className="nw-stat-seal">
              <strong>{health?.upheld ?? "·"}</strong>
              <span>
                frauds caught: challenges upheld, bonds slashed, on {health?.rollupsWithFraud ?? "·"} rollups
                {frauds ? `: ${fraudSplitLine(frauds)}` : ""}
              </span>
            </div>
            <div>
              <strong>{health?.refused ?? "·"}</strong>
              <span>challenges refused by the chain (late, or the batch was honest){view && !view.challengesDone ? ", still scanning" : ""}</span>
            </div>
          </div>

          <div className="nw-catchers">
            <h3>Who caught them</h3>
            <p className="nw-dim">
              Every account that ever sent a challenge, by upheld count. Watchers are shown by address only.
              {health ? ` ${health.oursUpheld} of ${health.upheld} upheld challenges came from our watchers.` : ""}
            </p>
            <ol>
              {(health?.catchers ?? []).map((c) => (
                <li key={c.address} className={c.ours ? "is-ours" : undefined}>
                  <Addr a={c.address} />
                  <span className="nw-bar" aria-hidden="true">
                    <span className="up" style={{ width: `${(c.upheld / maxCatch) * 100}%` }} />
                    <span className="ref" style={{ width: `${(c.refused / maxCatch) * 100}%` }} />
                  </span>
                  <span className="nw-count">
                    {c.upheld} upheld{c.refused ? `, ${c.refused} refused` : ""}
                    <small>{c.rollups.length} rollup{c.rollups.length === 1 ? "" : "s"}</small>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section className="nw-sec" aria-labelledby="nw-rollups">
        <div className="nw-wrap">
          <header className="nw-sec-head">
            <h2 id="nw-rollups">Every rollup</h2>
            <p className="nw-dim">Select a rollup for its creator, anchor verdicts, challenges and the fleet watcher's verdicts.</p>
          </header>
          {!view && !net.error && <div className="nw-skel" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <span key={i} />)}</div>}
          {view && (
            <table className="nw-table nw-rollups">
              <thead>
                <tr>
                  <th scope="col">Rollup</th>
                  <th scope="col">VM</th>
                  <th scope="col" className="num">Batches</th>
                  <th scope="col">Latest batch</th>
                  <th scope="col">Anchors</th>
                  <th scope="col">Challenges</th>
                  <th scope="col">Fleet re-execution</th>
                </tr>
              </thead>
              <tbody>
                {view.rollups.map((r) => {
                  const ch = byRollup.get(r.id) ?? [];
                  const up = ch.filter((c) => c.outcome === "upheld").length;
                  const f = fleetFor(r.id, audit, FLEET_RACES);
                  const fs = fleetSummary(f);
                  const isOpen = open === r.id;
                  return (
                    <Fragment key={r.id}>
                      <tr className={`nw-row${isOpen ? " open" : ""}${r.status !== "active" ? " stopped" : ""}`}>
                        <th scope="row" data-label="Rollup">
                          <button type="button" className="nw-toggle" aria-expanded={isOpen} aria-controls={`nw-d-${r.id}`} onClick={() => setOpen(isOpen ? undefined : r.id)}>
                            <code>{r.id}</code>
                            {r.status !== "active" && <span className="nw-tag">{r.status}</span>}
                          </button>
                          <small className="nw-creator" title={r.creator}>by {shortAddr(r.creator)}</small>
                        </th>
                        <td data-label="VM"><span className={`nw-vm ${r.vm === "qledger-v1" ? "q" : ""}`}>{r.vm}</span></td>
                        <td data-label="Batches" className="num"><span>
                          {r.batches === undefined ? <span className="dim">…</span> : r.batches.toLocaleString()}
                          <span className="nw-meter" aria-hidden="true"><span style={{ width: `${Math.max(r.batches ? 2 : 0, Math.sqrt((r.batches ?? 0) / maxBatches) * 100)}%` }} /></span>
                        </span></td>
                        <td data-label="Latest batch">
                          {r.latest ? <span className={`nw-st ${statusCls(r.latest.status)}`}>#{r.latest.index} {r.latest.status}</span> : <span className="dim">{r.batches === 0 ? "none yet" : r.error ? "not read" : "…"}</span>}
                        </td>
                        <td data-label="Anchors"><span>
                          <span className="nw-pips">{r.anchors?.checks.map((c) => <Pip key={c.height} c={c} />)}</span>
                          <span className="nw-anchor-text">{anchorSummary(r)}</span>
                        </span></td>
                        <td data-label="Challenges">
                          {ch.length ? (
                            <span>
                              <b className="seal">{up}</b> upheld{ch.length - up ? `, ${ch.length - up} refused` : ""}
                              {ch.some((c) => c.ours) && <span className="nw-ours">ours</span>}
                            </span>
                          ) : (
                            <span className="dim">none</span>
                          )}
                        </td>
                        <td data-label="Fleet"><span className={fs.cls}>{fs.text}</span></td>
                      </tr>
                      {isOpen && (
                        <tr className="nw-detail-row" id={`nw-d-${r.id}`}>
                          <td colSpan={7}>
                            <RollupDetail r={r} challenges={ch} fleet={f} audit={audit} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="nw-note">
            Batches: the latest batch index + 1, from <code>/qorechain/rdk/v1/latest_batch</code>. Anchors: the newest three of each
            rollup are checked by an <code>eth_call</code> of AnchorProbe, which deploys an AnchorVerifier for that rollup inside the call
            and runs the creator's ML-DSA-87 signature through the chain's pqcVerify precompile; at most two calls a second,
            retried with back-off, and each verdict is cached. Re-execution: <a href={evidenceUrl("fleet-audit.md")}>the fleet audit</a>
            {HAS_RACES ? <> and <a href={evidenceUrl("fleet-races.md")}>the fleet watcher's races</a></> : ""}, qledger-v1 rollups only; setoff-1 is re-executed in full, every batch from its recorded inbox, each time the app is recorded (<code>scripts/snapshot-summary.ts</code>).
          </p>
        </div>
      </section>

      <section className="nw-sec" aria-labelledby="nw-ledger">
        <div className="nw-wrap">
          <header className="nw-sec-head">
            <h2 id="nw-ledger">Every fraud challenge</h2>
            <div className="nw-filter" role="group" aria-label="Show">
              {(["all", "ours", "refused"] as Filter[]).map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                  {f === "all" ? "All" : f === "ours" ? "Our watchers" : "Refused"}
                </button>
              ))}
            </div>
          </header>
          {view && (
            <table className="nw-table nw-ledger">
              <thead>
                <tr>
                  <th scope="col" className="num">Block</th>
                  <th scope="col">Rollup</th>
                  <th scope="col" className="num">Batch</th>
                  <th scope="col">Challenger</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {(allRows ? ledger : ledger.slice(0, LEDGER_ROWS)).map((c) => (
                  <tr key={c.tx + c.batch} className={c.ours ? "is-ours" : undefined}>
                    <td data-label="Block" className="num">{c.height.toLocaleString()}</td>
                    <th scope="row" data-label="Rollup"><code>{c.rollup}</code></th>
                    <td data-label="Batch" className="num">{c.batch}</td>
                    <td data-label="Challenger"><Addr a={c.challenger} /></td>
                    <td data-label="Outcome">
                      {c.outcome === "upheld" ? (
                        <span className="ok">Upheld{c.slashed ? `, ${(Number(c.slashed) / 1e6).toLocaleString()} QOR slashed` : ""}</span>
                      ) : (
                        <span className="bad" title={c.reason}>Refused<small className="nw-reason">{c.reason}</small></span>
                      )}
                    </td>
                    <td data-label="Tx"><Tx hash={c.tx} /></td>
                  </tr>
                ))}
                {ledger.length === 0 && (
                  <tr>
                    <td colSpan={6} className="dim">{view.challengesDone ? "None." : "Scanning…"}</td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
          {ledger.length > LEDGER_ROWS && (
            <button type="button" className="nw-btn nw-more" aria-expanded={allRows} onClick={() => setAllRows((x) => !x)}>
              {allRows ? `Show the latest ${LEDGER_ROWS}` : `Show all ${ledger.length}`}
            </button>
          )}
          <p className="nw-note">
            Upheld challenges are every <code>rdk_fraud_upheld</code> event on chain. A refused challenge is a failed transaction,
            and the chain indexes a failed transaction only by its sender: so the accounts scanned are every account with an
            upheld challenge and our {OUR_WATCHERS.length} watchers ({view ? `${view.scanned.length} accounts` : ""}
            {view?.scannedTo ? ` up to block ${view.scannedTo.toLocaleString()}` : ""}). Challenges a node refused at CheckTx never reach a block.
          </p>
        </div>
      </section>

      <section className="nw-sec" aria-labelledby="nw-registry">
        <div className="nw-wrap">
          <header className="nw-sec-head">
            <h2 id="nw-registry">The AnchorRegistry</h2>
            <a href={explorerAddress(ANCHOR_REGISTRY)} target="_blank" rel="noreferrer" className="nw-dim">
              <code>{ANCHOR_REGISTRY.slice(0, 10)}…{ANCHOR_REGISTRY.slice(-4)}</code>
            </a>
          </header>
          <p className="nw-note nw-note-top">
            Anyone may record any rollup's anchor in this open contract: it rebuilds the sign bytes, checks the creator's ML-DSA-87
            signature with pqcVerify and refuses anything else. A second root for the same height latches a conflict forever; a
            root is final once two watchtowers sign it. No owner, no upgrade.
            {reg && ` ${reg.recorded} anchors of ${reg.rollups.length} rollups recorded, ${reg.final} final, ${reg.conflicts} conflicts.`}
          </p>
          {regError && <p className="nw-error" role="alert">{regError}</p>}
          {reg && (
            <ul className="nw-reg">
              {reg.rollups.map((r) => (
                <li key={r.layerId}>
                  <code>{r.layerId}</code>
                  <span>{r.anchors} recorded, {r.final} final</span>
                  <span className={r.conflicted ? "bad" : r.final === r.anchors ? "ok" : "dim"}>{r.conflicted ? "conflict" : r.final === r.anchors ? "final" : "awaiting quorum"}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="nw-note">
            <a href={evidenceUrl("anchor-registry.md")}>How the registry was deployed and tested</a>.
          </p>
        </div>
      </section>
    </div>
  );
}

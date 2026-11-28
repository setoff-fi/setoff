// The whole of qorechain-diana as Setoff's watchtowers see it: the AnchorRegistry (every rollup's ML-DSA-87 anchors,
// checked by pqcVerify on chain, attested final by a quorum of two watchtowers) and the fleet audit (every batch of
// every qledger-v1 rollup re-executed from its public inbox).
import { useEffect, useState } from "react";
import { evidenceUrl, explorerAddress, explorerTx } from "../config.ts";
import { FLEET, FLEET_AUDIT_AT, fleetOthers } from "../fleet.ts";
import { ANCHOR_REGISTRY, readRegistry, type RegistryView } from "../registry.ts";
import { ErrorNote, Section, Skeleton } from "../ui.tsx";


function Meter({ part, whole, label }: { part: number; whole: number; label: string }) {
  const pct = whole ? Math.round((part / whole) * 100) : 0;
  return (
    <span className="meter" role="img" aria-label={`${label}: ${part} of ${whole}`}>
      <span className="meter-fill" style={{ width: `${pct}%` }} />
    </span>
  );
}

export function Network() {
  const [reg, setReg] = useState<RegistryView>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setError(undefined);
    readRegistry().then((r) => live && setReg(r)).catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [tick]);
  const fleet = fleetOthers();
  const finalRollups = reg ? reg.rollups.filter((r) => r.final > 0).length : 0;
  const maxBatches = Math.max(...FLEET.map((r) => r.batches ?? 0));

  return (
    <>
      <section className="page-head">
        <p className="kicker">Beyond setoff-1</p>
        <h1>Setoff's watchtowers check the whole network, not only their own rollup</h1>
        <p className="lede">
          A clearing house is only as safe as the chain it settles on. So the Setoff watchtowers re-execute the other
          qledger-v1 rollups on qorechain-diana from their public inboxes, and notarise their ML-DSA-87 anchors in an
          open contract that anyone can query from Solidity. Every record so far was sent by our relayer.
        </p>
      </section>

      <div className="bigstats">
        <div>
          <strong>{reg ? reg.rollups.length : "·"}</strong>
          <span>rollups notarised</span>
        </div>
        <div>
          <strong>{reg ? reg.recorded : "·"}</strong>
          <span>anchors checked by pqcVerify on chain</span>
        </div>
        <div>
          <strong>{reg ? reg.final : "·"}</strong>
          <span>attested final by 2 of 2 watchtowers{reg ? `, ${finalRollups} rollups` : ""}</span>
        </div>
        <div>
          <strong>
            {fleet.reproduced}/{fleet.checked}
          </strong>
          <span>checked batches of {fleet.rollups} other rollups re-executed, all reproduced ({fleet.notCovered} rollups not covered)</span>
        </div>
      </div>

      <Section
        title="The AnchorRegistry"
        aside={
          <a href={explorerAddress(ANCHOR_REGISTRY)} target="_blank" rel="noreferrer" className="mono">
            {ANCHOR_REGISTRY.slice(0, 10)}…{ANCHOR_REGISTRY.slice(-4)}
          </a>
        }
      >
        <p className="note">
          Anyone may record any rollup's anchor: the contract rebuilds the anchor's sign bytes, checks the creator's
          ML-DSA-87 signature with the pqcVerify precompile and refuses anything else. A second, different root for the
          same height latches a conflict forever. A root becomes final when both watchtowers sign it. No owner, no
          upgrade. {reg && reg.conflicts === 0 && <strong>No conflict recorded so far.</strong>}
        </p>
        {error && <ErrorNote message={error} onRetry={() => setTick((t) => t + 1)} />}
        {!reg && !error && <Skeleton rows={8} />}
        <div className="gap" />
        {reg && (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Rollup</th>
                <th scope="col" className="num">Anchors</th>
                <th scope="col" className="num">Final</th>
                <th scope="col" className="wide-only">Latest height</th>
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {reg.rollups.map((r) => {
                const latest = reg.entries.find((e) => e.layerId === r.layerId && e.height === r.latest);
                return (
                  <tr key={r.layerId} className={r.layerId === "setoff-1" ? "ours" : undefined}>
                    <th scope="row">
                      <code>{r.layerId}</code>
                    </th>
                    <td className="num">{r.anchors}</td>
                    <td className="num">{r.final}</td>
                    <td className="wide-only">
                      {latest && explorerTx(latest.recordTx) ? (
                        <a href={explorerTx(latest.recordTx)} target="_blank" rel="noreferrer">
                          {String(r.latest)}
                        </a>
                      ) : (
                        String(r.latest)
                      )}
                    </td>
                    <td>
                      {r.conflicted > 0 ? (
                        <span className="check bad">Conflict</span>
                      ) : r.final === r.anchors ? (
                        <span className="check ok">Final</span>
                      ) : (
                        <span className="check pending">Recorded, awaiting quorum</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="note">
          Read live from the contract's events. Rollups still inside their challenge window stay "recorded" until the
          watchtowers attest them. <a href={evidenceUrl("anchor-registry.md")}>How it was deployed and tested</a>.
        </p>
      </Section>

      <Section title="The fleet audit" aside={<span className="muted">{new Date(FLEET_AUDIT_AT).toUTCString().slice(5, 22)} UTC</span>}>
        <p className="note">
          For each active qledger-v1 rollup, the watchtower fetches the public inbox, checks it against the chain's
          inbox accumulator, re-executes every batch the chain still holds and compares the state root. Read-only:
          nothing is sent. Run it yourself: <code>npm run fleet -- audit</code>.
        </p>
        <ol className="fleet">
          {FLEET.map((r) => (
            <li key={r.rollup} className={r.rollup === "setoff-1" ? "ours" : undefined}>
              <code>{r.rollup}</code>
              {r.batches ? <Meter part={r.reproduced} whole={maxBatches} label={r.rollup} /> : <span className="meter empty" />}
              <span className="fleet-result">
                {r.note ? <span className="muted">{r.note}</span> : r.batches ? `${r.reproduced}/${r.batches} reproduced` : <span className="muted">no batch yet</span>}
              </span>
            </li>
          ))}
        </ol>
        <p className="note">
          <a href={evidenceUrl("fleet-audit.md")}>The full audit output</a>.
        </p>
      </Section>
    </>
  );
}

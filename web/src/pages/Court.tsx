import { useCallback, useEffect, useRef, useState } from "react";
import { COURT, readCourt, type CourtState } from "../court.ts";
import { countdown, hashKey, weiToUqor, type ClaimRow } from "../courtModel.ts";
import { explorerAddress, POLL_MS } from "../config.ts";
import { useChain } from "../data.tsx";
import { timeLabel } from "../format.ts";
import { Amount, ErrorNote, Hash, Loading, Section, TxLink, Who } from "../ui.tsx";

function useCourt() {
  const [state, set] = useState<{ court?: CourtState; error?: string; loading: boolean }>({ loading: true });
  const busy = useRef(false);
  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const court = await readCourt();
      set({ court, loading: false });
    } catch (e) {
      set((p) => ({ ...p, loading: false, error: (e as Error).message }));
    } finally {
      busy.current = false;
    }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    return () => clearInterval(id);
  }, [load]);
  return { ...state, reload: load };
}

function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

const iso = (sec: number) => new Date(sec * 1000).toISOString();

function ClaimStatusCell({ row, now }: { row: ClaimRow; now: number }) {
  const s = row.status;
  if (s.kind === "disproved")
    return (
      <span>
        <span className="status finalized">Disproved</span>
        <span className="row-meta"> with the watchtower's attestation (batch {String(s.batchIndex)}), <TxLink hash={s.tx} /></span>
      </span>
    );
  if (s.kind === "executed")
    return (
      <span>
        <span className="status rejected">Executed</span>
        <span className="row-meta">
          {" "}paid <Amount uqor={weiToUqor(s.paidWei)} /> from the debtor's margin
          {s.shortfallWei > 0n && <>, <Amount uqor={weiToUqor(s.shortfallWei)} /> short</>}, <TxLink hash={s.tx} />
        </span>
      </span>
    );
  return (
    <span>
      <span className="status submitted">Open</span>
      <span className="row-meta"> {now >= row.unlockAt ? "dispute window over: executable" : `executable in ${countdown(row.unlockAt, now)}`}</span>
    </span>
  );
}

export function Court() {
  const { court, error, loading, reload } = useCourt();
  const { outsider } = useChain();
  const now = useNow();
  const statementSeq = (h: string) => {
    for (const v of outsider?.epochs.values() ?? []) for (const s of v.statements) if (hashKey(s.hash) === hashKey(h)) return s.seq;
    return undefined;
  };

  return (
    <>
      <header className="page-head">
        <h1>The ClearingCourt</h1>
        <p className="lede">
          Margin for every member and a bond for the operator, held on the QoreChain EVM lane. Margin and bond move only
          with ML-DSA-87 signatures that the contract checks itself with the <code>pqcVerify</code> precompile, against the
          keys <code>pqcKeyStatus</code> reads from the chain. The relayer that submits the transactions only carries them: no
          classical key can move a single QOR.
        </p>
      </header>

      {loading && !court && <Loading what="the ClearingCourt" />}
      {error && !court && <ErrorNote message={`The EVM lane did not answer: ${error}`} onRetry={() => void reload()} />}

      {court && (
        <>
          <Section title="Contract" aside={<a href={explorerAddress(COURT)} target="_blank" rel="noreferrer"><Hash value={COURT} n={10} /></a>}>
            <dl className="facts">
              <div>
                <dt>Operator bond</dt>
                <dd>
                  <Amount uqor={weiToUqor(court.bondWei)} />
                  <small>Slashed whole for two different statements in one epoch</small>
                </dd>
              </div>
              <div>
                <dt>Margin held</dt>
                <dd>
                  <Amount uqor={weiToUqor(court.totalMarginWei)} />
                  <small>Across {court.members.length} members</small>
                </dd>
              </div>
              <div>
                <dt>Claims</dt>
                <dd>
                  {court.claims.length}
                  <small>{court.claims.filter((c) => c.status.kind === "open").length} open</small>
                </dd>
              </div>
              <div>
                <dt>Dispute window</dt>
                <dd>
                  {countdown(court.disputeWindow, 0)}
                  <small>Longer than the rollup's 1 h challenge window</small>
                </dd>
              </div>
              <div>
                <dt>Withdrawal delay</dt>
                <dd>
                  {countdown(court.withdrawalDelay, 0)}
                  <small>Margin stays claimable meanwhile</small>
                </dd>
              </div>
              <div>
                <dt>Bound keys</dt>
                <dd>
                  <Who address={court.operator} />, <Who address={court.watchtower} />
                  <small>Statements and payment attestations</small>
                </dd>
              </div>
            </dl>
          </Section>

          <Section title="Equivocation">
            {court.slashes.length === 0 ? (
              <p className="muted">The operator has never been slashed.</p>
            ) : (
              <ul className="plain">
                {court.slashes.map((s) => {
                  const a = statementSeq(s.statementA), b = statementSeq(s.statementB);
                  return (
                    <li key={s.tx} className="alert-line">
                      Epoch {String(s.epoch)}: the operator signed two different statements (
                      {a !== undefined && b !== undefined ? (
                        <a href="#/inbox">inbox #{String(a)} and #{String(b)}</a>
                      ) : (
                        <>
                          <Hash value={s.statementA} /> and <Hash value={s.statementB} />
                        </>
                      )}
                      ). Both ML-DSA-87 signatures were checked on chain and the whole bond, <Amount uqor={weiToUqor(s.amountWei)} />, went to{" "}
                      <Who address={s.reporter} />. <TxLink hash={s.tx} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section title="Margin">
            <table className="split-table court-table">
              <thead>
                <tr>
                  <th scope="col">Member</th>
                  <th scope="col">Margin</th>
                  <th scope="col">Open claims</th>
                  <th scope="col">Withdrawal requested</th>
                </tr>
              </thead>
              <tbody>
                {court.members.map((m) => (
                  <tr key={m.member}>
                    <td><Who address={m.member} /></td>
                    <td><Amount uqor={weiToUqor(m.marginWei)} /></td>
                    <td>{String(m.openClaims)}</td>
                    <td>
                      {m.pending.amountWei > 0n ? (
                        <>
                          <Amount uqor={weiToUqor(m.pending.amountWei)} />{" "}
                          <span className="row-meta">
                            signed with ML-DSA-87, {now >= m.pending.readyAt ? "can be paid out now" : `payable in ${countdown(m.pending.readyAt, now)}`}
                          </span>
                        </>
                      ) : (
                        <span className="muted">None</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section title="Claims" aside={<span className="muted">A creditor's claim on an unpaid net: the operator's statement plus the debtor's co-signature</span>}>
            {court.claims.length === 0 ? (
              <p className="muted">No claim has been opened.</p>
            ) : (
              <table className="split-table court-table">
                <thead>
                  <tr>
                    <th scope="col">Payment</th>
                    <th scope="col">Debtor → creditor</th>
                    <th scope="col">Amount</th>
                    <th scope="col">Opened</th>
                    <th scope="col">Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {court.claims.map((c) => (
                    <tr key={c.claimId}>
                      <td>
                        Epoch {String(c.epoch)}, #{c.index}
                        <div className="row-meta">statement <Hash value={c.statementHash} n={6} /></div>
                      </td>
                      <td>
                        <Who address={c.debtor} /> → <Who address={c.creditor} />
                      </td>
                      <td><Amount uqor={weiToUqor(c.amountWei)} /></td>
                      <td>
                        {timeLabel(iso(c.openedAt))}
                        <div className="row-meta"><TxLink hash={c.openTx} /></div>
                      </td>
                      <td><ClaimStatusCell row={c} now={now} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="note">
              A debtor that paid cancels a claim with the watchtower's ML-DSA-87 attestation that its transfer is in a
              finalized batch; otherwise, after the dispute window, the creditor is paid from the debtor's margin.
            </p>
          </Section>
        </>
      )}
    </>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { LIVE_MEMBERS, readCourts, type CourtInfo, type CourtState } from "../court.ts";
import { claimCounts, countdown, hashKey, weiToUqor, type ClaimRow } from "../courtModel.ts";
import { explorerAddress, POLL_MS } from "../config.ts";
import { recordedThenLive, useChain, type Freshness } from "../data.tsx";
import type { Source } from "../net.ts";
import { timeLabel, who } from "../format.ts";
import { Amount, ErrorNote, FreshnessBadge, Hash, Loading, Section, TxLink, Who } from "../ui.tsx";

/** The equivocation drill of epoch 2 (evidence/statement-drill.md), in court v2: the slash the home page shows. */
export const COURT_V2_SLASH = {
  court: "0xa0d0254976df3a71cd7b169b0719b157826b6366",
  tx: "0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3",
  epoch: 2,
};

type Courts = { info: CourtInfo; state?: CourtState; error?: string }[];

function useCourts(scope: "live" | "history") {
  const [state, set] = useState<{ courts?: Courts; error?: string; loading: boolean; freshness?: Freshness }>({ loading: true });
  const busy = useRef(false);
  const shown = useRef(false);
  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const read = async (source: Source) => {
        const courts = await readCourts(undefined, source, scope);
        if (courts.every((c) => !c.state)) throw new Error(courts[0].error ?? "no court answered");
        return courts;
      };
      await recordedThenLive(read, (courts, freshness) => {
        shown.current = true;
        set({ courts, loading: false, freshness });
      }, !shown.current);
    } catch (e) {
      set((p) => ({ ...p, loading: false, error: (e as Error).message }));
    } finally {
      busy.current = false;
    }
  }, [scope]);
  useEffect(() => {
    void load();
    const id = setInterval(() => document.visibilityState === "visible" && void load(), scope === "live" ? POLL_MS * 3 : POLL_MS * 30);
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

function ClaimStatusCell({ row, now, quorum }: { row: ClaimRow; now: number; quorum: number }) {
  const s = row.status;
  if (s.kind === "disproved")
    return (
      <span>
        <span className="status finalized">Disproved</span>
        <span className="row-meta">
          {" "}with {quorum > 1 ? `${quorum} watchtowers' attestations` : "the watchtower's attestation"} that the debtor paid (batch {String(s.batchIndex)})
          {s.at !== undefined && <> at {timeLabel(iso(s.at))}</>}, <TxLink hash={s.tx} />
        </span>
      </span>
    );
  if (s.kind === "executed")
    return (
      <span>
        <span className="status rejected">Executed</span>
        {s.payout && <span className="status finalized">Paid out</span>}
        <span className="row-meta">
          {" "}<Amount uqor={weiToUqor(s.paidWei)} /> taken from the debtor's margin{s.at !== undefined && <> at {timeLabel(iso(s.at))}</>}
          {s.shortfallWei > 0n && <>, <Amount uqor={weiToUqor(s.shortfallWei)} /> short</>}, <TxLink hash={s.tx} />
          {s.payout ? (
            <>
              ; the creditor withdrew <Amount uqor={weiToUqor(s.payout.amountWei)} /> (withdrawOwed){s.payout.at !== undefined && <> at {timeLabel(iso(s.payout.at))}</>}, <TxLink hash={s.payout.tx} />
            </>
          ) : (
            s.paidWei > 0n && <>; owed to the creditor until it is withdrawn</>
          )}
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

function Facts({ c }: { c: CourtState }) {
  const v4 = c.info.n >= 4;
  return (
    <dl className="facts">
      <div>
        <dt>Operator bond</dt>
        <dd>
          <Amount uqor={weiToUqor(c.bondWei)} />
          <small>{v4 ? `Equivocation: ${c.reporterSharePercent}% to the reporter, the rest burned` : "Slashed whole for two different statements in one epoch"}</small>
        </dd>
      </div>
      <div>
        <dt>Margin held</dt>
        <dd>
          <Amount uqor={weiToUqor(c.totalMarginWei)} />
          <small>
            {c.info.live ? (
              <>
                {c.members.filter((m) => LIVE_MEMBERS.includes(m.member) && m.marginWei > 0n).length} trading members (the daemon
                trades all of them every cycle; own seeds from epoch 44):{" "}
                {c.members.filter((m) => LIVE_MEMBERS.includes(m.member) && m.marginWei > 0n).map((m, i) => (
                  <span key={m.member}>
                    {i > 0 && ", "}
                    {who(m.member)} <Amount uqor={weiToUqor(m.marginWei)} />
                  </span>
                ))}
                {c.members.some((m) => !LIVE_MEMBERS.includes(m.member)) && (
                  <>
                    ; still holding margin from epoch 43 (accounts on the operator's shared seed):{" "}
                    {c.members.filter((m) => !LIVE_MEMBERS.includes(m.member)).map((m, i) => (
                      <span key={m.member}>
                        {i > 0 && ", "}
                        {who(m.member)} <Amount uqor={weiToUqor(m.marginWei)} />
                      </span>
                    ))}
                  </>
                )}
              </>
            ) : (
              <>Across {c.members.length} members</>
            )}
            {c.totalOwedWei !== undefined && c.totalOwedWei > 0n && <>, <Amount uqor={weiToUqor(c.totalOwedWei)} /> owed to creditors</>}
          </small>
        </dd>
      </div>
      <div>
        <dt>Claims</dt>
        <dd>
          {c.claims.length}
          <small>{claimCounts(c.claims)}</small>
        </dd>
      </div>
      <div>
        <dt>Dispute window</dt>
        <dd>
          {countdown(c.disputeWindow, 0)}
          <small>Longer than the rollup's 1 h challenge window</small>
        </dd>
      </div>
      {c.claimWindow !== undefined ? (
        <div>
          <dt>Claim window</dt>
          <dd>
            {countdown(c.claimWindow, 0)}
            <small>A claim is accepted only this long after settleBy</small>
          </dd>
        </div>
      ) : (
        <div>
          <dt>Withdrawal delay</dt>
          <dd>
            {countdown(c.withdrawalDelay, 0)}
            <small>Margin stays claimable meanwhile</small>
          </dd>
        </div>
      )}
      <div>
        <dt>{c.watchtowers.length > 1 ? `Watchtowers, quorum ${c.quorum} of ${c.watchtowers.length}` : "Watchtower"}</dt>
        <dd>
          {c.watchtowers.map((w, i) => (
            <span key={w}>
              {i > 0 && ", "}
              <Who address={w} />
            </span>
          ))}
          <small>
            Operator <Who address={c.operator} />
            {c.operatorKeyHash && (
              <>
                , key pinned <Hash value={c.operatorKeyHash} n={6} />
              </>
            )}
          </small>
        </dd>
      </div>
    </dl>
  );
}

function Slashes({ c, statementSeq }: { c: CourtState; statementSeq: (h: string) => bigint | undefined }) {
  if (c.slashes.length === 0)
    return (
      <p className="muted">
        The operator has never been slashed in this court. The 300 QOR slash on the home page was in court v2 (
        <a href={explorerAddress(COURT_V2_SLASH.court)} target="_blank" rel="noreferrer"><code>{COURT_V2_SLASH.court.slice(0, 10)}…</code></a>): epoch{" "}
        {COURT_V2_SLASH.epoch}, two statements signed by the operator, slashed in <TxLink hash={COURT_V2_SLASH.tx} />.
      </p>
    );
  return (
    <ul className="plain">
      {c.slashes.map((s) => {
        const a = statementSeq(s.statementA), b = statementSeq(s.statementB);
        return (
          <li key={s.tx} className="alert-line">
            Epoch {String(s.epoch)}: the operator signed two different statements (
            {a !== undefined && b !== undefined ? (
              <a href="#/inbox">
                inbox #{String(a)} and #{String(b)}
              </a>
            ) : (
              <>
                <Hash value={s.statementA} /> and <Hash value={s.statementB} />
              </>
            )}
            ). Both ML-DSA-87 signatures were checked on chain and <Amount uqor={weiToUqor(s.amountWei)} /> went to <Who address={s.reporter} />.{" "}
            <TxLink hash={s.tx} />
          </li>
        );
      })}
    </ul>
  );
}

function Margins({ c, now }: { c: CourtState; now: number }) {
  const v4 = c.info.n >= 4;
  const v5 = c.info.n >= 5;
  return (
    <table className="split-table court-table margins-table">
      <thead>
        <tr>
          <th scope="col">Member</th>
          <th scope="col">Margin</th>
          <th scope="col">Open claims</th>
          {v4 && <th scope="col">{v5 ? "Pinned key, per-payment locks, owed" : "Pinned key, lock, owed"}</th>}
          <th scope="col">Withdrawal requested</th>
        </tr>
      </thead>
      <tbody>
        {c.members.map((m) => (
          <tr key={m.member}>
            <td data-label="Member">
              <Who address={m.member} />
              {c.info.live && !LIVE_MEMBERS.includes(m.member) && <div className="row-meta">epoch 43 account, operator's shared seed</div>}
            </td>
            <td data-label="Margin">
              <Amount uqor={weiToUqor(m.marginWei)} />
            </td>
            <td data-label="Open claims">{String(m.openClaims)}</td>
            {v4 && (
              <td data-label={v5 ? "Pinned key, per-payment locks, owed" : "Pinned key, lock, owed"}>
                {m.keyHash ? <Hash value={m.keyHash} n={6} /> : <span className="muted">not pinned yet</span>}
                <div className="row-meta">
                  {v5 ? (
                    m.lockedAmountWei && m.lockedAmountWei > 0n ? (
                      <>
                        <Amount uqor={weiToUqor(m.lockedAmountWei)} /> locked by unpaid payments
                      </>
                    ) : (
                      "nothing locked: every payment released"
                    )
                  ) : m.lockedUntil && m.lockedUntil > now ? (
                    `locked for ${countdown(m.lockedUntil, now)}`
                  ) : (
                    "not locked"
                  )}
                  {m.owedWei !== undefined && m.owedWei > 0n && (
                    <>
                      , owed <Amount uqor={weiToUqor(m.owedWei)} />
                    </>
                  )}
                </div>
              </td>
            )}
            <td data-label="Withdrawal requested">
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
  );
}

function Claims({ c, now }: { c: CourtState; now: number }) {
  if (c.claims.length === 0) return <p className="muted">No claim has been opened in this court.</p>;
  return (
    <table className="split-table court-table claims-table">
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
        {c.claims.map((x) => (
          <tr key={x.claimId}>
            <td data-label="Payment">
              Epoch {String(x.epoch)}, #{x.index}
              <div className="row-meta">
                statement <Hash value={x.statementHash} n={6} />
              </div>
            </td>
            <td data-label="Debtor → creditor">
              <Who address={x.debtor} /> → <Who address={x.creditor} />
            </td>
            <td data-label="Amount">
              <Amount uqor={weiToUqor(x.amountWei)} />
            </td>
            <td data-label="Opened">
              {timeLabel(iso(x.openedAt))}
              <div className="row-meta">
                <TxLink hash={x.openTx} />
              </div>
              <div className="row-meta">executable from {timeLabel(iso(x.unlockAt))}</div>
            </td>
            <td data-label="Outcome">
              <ClaimStatusCell row={x} now={now} quorum={c.quorum} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ContractLink({ address }: { address: string }) {
  return (
    <a href={explorerAddress(address)} target="_blank" rel="noreferrer">
      <Hash value={address} n={10} />
    </a>
  );
}

function useStatementSeq() {
  const { outsider } = useChain();
  return (h: string) => {
    for (const v of outsider?.epochs.values() ?? []) for (const s of v.statements) if (hashKey(s.hash) === hashKey(h)) return s.seq;
    return undefined;
  };
}

/** The live court only (deployments `clearingCourt`); the earlier ones are on the History page (CourtHistory). */
export function Court() {
  const { courts, error, loading, reload, freshness } = useCourts("live");
  const now = useNow();
  const statementSeq = useStatementSeq();
  const live = courts?.find((x) => x.info.live);

  return (
    <>
      <header className="page-head">
        <h1>The ClearingCourt</h1>
        <p className="lede">
          Margin for every trading member and a bond for the operator, held on the QoreChain EVM lane. Margin and bond
          leave the court only on ML-DSA-87 signatures that the contract checks itself with the <code>pqcVerify</code>{" "}
          precompile, under the key <code>MemberKeys</code> assigns for the epoch. The EVM relayer that submits these
          transactions signs classically (secp256k1): it cannot take margin or bond out of the court, but it funds the
          members' margins and holds the watchtowers' bond QOR between the native transfer and the bond call, so QOR in
          transit does sit behind a classical key.
        </p>
        <FreshnessBadge f={freshness} error={error} />
      </header>

      {loading && !courts && <Loading what="the ClearingCourt" />}
      {error && !courts && <ErrorNote message={`The EVM lane did not answer: ${error}`} onRetry={() => void reload()} />}

      {live?.state && (
        <>
          <Section title={`Court ${live.info.version}, live${live.state.firstEpoch !== undefined ? ` from epoch ${live.state.firstEpoch}` : ""}`} aside={<ContractLink address={live.info.address} />}>
            <p className="note">{live.info.summary}</p>
            <Facts c={live.state} />
          </Section>
          <Section title="Margin" id="margin" aside={<span className="muted">The live court's trading members (deployments/personas.json), read from the chain</span>}>
            <Margins c={live.state} now={now} />
          </Section>
          <Section title="Claims" aside={<span className="muted">A creditor's claim on an unpaid net: the operator's statement plus the debtor's co-signature</span>}>
            <Claims c={live.state} now={now} />
            <p className="note">
              A debtor that paid cancels a claim with a quorum of watchtower attestations that its transfer executed in a
              finalized batch; otherwise, after the dispute window, the creditor is owed the amount from the debtor's
              margin and collects it by pull.
            </p>
          </Section>
          <Section title="Equivocation">
            <Slashes c={live.state} statementSeq={statementSeq} />
          </Section>
        </>
      )}
      {live?.error && <ErrorNote message={`Court ${live.info.version} did not answer: ${live.error}`} onRetry={() => void reload()} />}
      <p className="muted">
        The earlier courts, with their claims, slashes and margins, are on the <a href="#/history">History</a> page.
      </p>
    </>
  );
}

/** Every court before the live one, newest first (the History page). */
export function CourtHistory() {
  const { courts, error, loading, reload } = useCourts("history");
  const now = useNow();
  const statementSeq = useStatementSeq();
  return (
    <>
      {loading && !courts && <Loading what="the earlier courts" />}
      {error && !courts && <ErrorNote message={`The EVM lane did not answer: ${error}`} onRetry={() => void reload()} />}
      {courts?.map(({ info, state, error: err }) => (
        <Section key={info.address} title={`Court ${info.version}`} aside={<ContractLink address={info.address} />}>
          <p className="note">{info.summary}</p>
          {err && <p className="muted">Could not read it: {err}</p>}
          {state && (
            <>
              <Facts c={state} />
              <h3 className="court-sub">Claims</h3>
              <Claims c={state} now={now} />
              <h3 className="court-sub">Equivocation</h3>
              <Slashes c={state} statementSeq={statementSeq} />
              <h3 className="court-sub">Margin</h3>
              <Margins c={state} now={now} />
            </>
          )}
        </Section>
      ))}
    </>
  );
}

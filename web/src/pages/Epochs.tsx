import { useState } from "react";
import type { EpochView } from "@setoff/core";
import { ALERT } from "@setoff/core";
import type { ChainEntry } from "../chain.ts";
import { cosignVerdict } from "../cosign.ts";
import { courtOfEpoch } from "../deployment.ts";
import { replayAs, useChain } from "../data.tsx";
import { DEMO_READER } from "../demo-reader.ts";
import { forgeStatement, type StatementForgery } from "../forge.ts";
import { hex, percent, qor, timeLabel } from "../format.ts";
import { epochNumbers, positions } from "../model.ts";
import { Amount, Check, ErrorNote, Hash, Loading, Section, Who } from "../ui.tsx";

const ALERT_NAMES: Record<number, string> = {
  [ALERT.statementMismatch]: "Statement does not match the obligations",
  [ALERT.equivocation]: "Two different statements for one epoch",
  [ALERT.missingEpochKey]: "An epoch key was not delivered",
  [ALERT.ledgerFraud]: "A batch was wrong and challenged",
};

function EpochDetail({ v, member }: { v: EpochView; member?: EpochView }) {
  const n = epochNumbers(member ?? v);
  const s = v.statements[0];
  const holders = positions(v);
  const settling = courtOfEpoch(Number(v.epoch));
  return (
    <div className="epoch-detail">
      <div className="netting" aria-label="Netting">
        <div>
          <strong>{n.obligations}</strong>
          <span>obligations</span>
        </div>
        <span className="arrow" aria-hidden="true" />
        <div>
          <strong>{n.payments}</strong>
          <span>payments</span>
        </div>
        <div className="netting-amounts">
          <p>
            Moved on the ledger: <Amount uqor={n.settled} />
          </p>
          {n.gross !== undefined ? (
            <p>
              Gross obligations: <Amount uqor={n.gross} /> (settled {percent(n.settled, n.gross)} of it)
            </p>
          ) : (
            <p className="muted">Gross volume is sealed: open the member view on the inbox page to see it.</p>
          )}
        </div>
      </div>

      <div className="cols">
        <div>
          <h3>Opening</h3>
          {v.opening ? (
            <>
              <p>
                Settle by <time dateTime={new Date(Number(v.opening.settleBy) * 1000).toISOString()}>{timeLabel(new Date(Number(v.opening.settleBy) * 1000).toISOString())}</time>
              </p>
              <ul className="plain">
                {v.opening.members.map((m) => (
                  <li key={m.member}>
                    <Who address={m.member} /> {m.accountId.every((b) => b === 0) ? <span className="muted">(reads the epoch, holds no position)</span> : <Hash value={hex(m.accountId)} n={6} />}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="muted">No signed opening.</p>
          )}
        </div>
        <div>
          <h3>Statement</h3>
          {s ? (
            <>
              <p>
                Hash <Hash value={hex(s.hash)} />, {s.statement.count} obligations, obligations hash <Hash value={hex(s.statement.obligationsHash)} n={6} />
              </p>
              <ol className="plain">
                {s.statement.payments.map((p, i) => (
                  <li key={i}>
                    <Who address={p.debtor} /> pays <Who address={p.creditor} /> <Amount uqor={p.amount} />
                  </li>
                ))}
              </ol>
              {v.statements.length > 1 && (
                <p className="alert-line">
                  {v.statements.length} statements signed for this epoch:{" "}
                  {v.statements.map((x, i) => (
                    <span key={String(x.seq)}>
                      {i > 0 && ", "}
                      <Hash value={hex(x.hash)} n={5} /> at inbox {String(x.seq)}
                      {member?.expected && (hex(member.expected.hash) === hex(x.hash) ? " (the correct one)" : " (wrong)")}
                    </span>
                  ))}
                  . Members co-sign only the one they recompute.
                </p>
              )}
              {member?.expected && (
                <Check
                  ok={hex(member.expected.hash) === hex(s.hash)}
                  yes="Matches the obligations this member can read"
                  no="This first statement does not match the obligations this member can read"
                />
              )}
            </>
          ) : (
            <p className="muted">The operator has not closed this epoch yet.</p>
          )}
        </div>
        <div>
          <h3>Co-signatures</h3>
          {v.cosigns.size === 0 ? (
            <p className="muted">None yet.</p>
          ) : (
            <ul className="plain">
              {[...v.cosigns].map(([m, c]) => {
                const verdict = cosignVerdict(c, v.epoch);
                return (
                  <li key={m} title={verdict.detail}>
                    <Who address={m} /> <Check ok={verdict.ok} yes={verdict.label} no={verdict.label} />
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted">
            {[...v.cosigns.values()].filter((c) => cosignVerdict(c, v.epoch).ok).length} of {holders} members agreed to pay their part
            {settling ? ` (co-signatures for court ${settling.name}, which settles this epoch)` : ""}.
          </p>
        </div>
        <div>
          <h3>Watchtower</h3>
          {v.paid.length === 0 && v.alerts.length === 0 && !v.equivocation && <p className="muted">No attestation or alert yet.</p>}
          <ul className="plain">
            {v.paid.map((p) => (
              <li key={String(p.seq)}>
                Payment {p.paid.index} seen in batch {String(p.paid.batchIndex)} <Check ok={p.valid} yes="attested" no="bad signature" />
              </li>
            ))}
            {v.alerts.map((a) => (
              <li key={String(a.seq)} className="alert-line">
                {ALERT_NAMES[a.alert.code] ?? `Alert ${a.alert.code}`} <Check ok={a.valid} yes="signed" no="bad signature" />
              </li>
            ))}
          </ul>
          {v.equivocation && (
            <p className="alert-line" role="alert">
              The operator signed two different statements for this epoch. Either one can slash its bond in the ClearingCourt.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Forge a statement: open the epoch as the demo reader (the observer), change one payment of the agreed statement,
 * and show what a member and the court do with it.
 */
function ForgeStatement({ epoch, entries, operator }: { epoch: bigint; entries?: ChainEntry[]; operator?: string }) {
  const [run, setRun] = useState<{ busy?: boolean; result?: StatementForgery; note?: string }>({});
  const demo = DEMO_READER;
  if (!demo || !entries || !operator) return null;
  const go = async () => {
    setRun({ busy: true });
    try {
      const r = await replayAs(entries, operator, { address: demo.address, sealSeedHex: demo.sealSeedHex, label: "Demo reader" });
      const v = r.epochs.get(epoch);
      if (!v?.readable) return setRun({ note: `The demo reader is not a member of epoch ${String(epoch)} (it joins from epoch 2).` });
      const result = forgeStatement(v);
      setRun(result ? { result } : { note: "This epoch has no statement to forge yet." });
    } catch (e) {
      setRun({ note: (e as Error).message });
    }
  };
  const f = run.result;
  return (
    <div className="forge">
      <h4>Forge a statement</h4>
      <p className="muted">
        Opens this epoch with the observer's published key, adds 1 QOR to the first payment of the statement the members
        co-signed, and recomputes what a member and the ClearingCourt would.
      </p>
      <div className="receipt-actions">
        <button type="button" onClick={() => void go()} disabled={run.busy}>
          {run.busy ? "Opening the sealed obligations…" : "Change one payment by 1 QOR"}
        </button>
      </div>
      {run.note && <p className="muted">{run.note}</p>}
      {f && (
        <div className="forge-statement">
          <div>
            <h4>The statement members co-signed</h4>
            <ol className="plain">
              {f.original.payments.map((p, i) => (
                <li key={i}>
                  <Who address={p.debtor} /> pays <Who address={p.creditor} /> <Amount uqor={p.amount} />
                </li>
              ))}
            </ol>
            <p>
              Hash <Hash value={f.agreedHash} />
            </p>
            <Check ok={f.expectedHash === f.agreedHash} yes="Equals the statement recomputed from the sealed obligations" no="Does not match the obligations" />
          </div>
          <div>
            <h4>The forgery</h4>
            <ol className="plain">
              {f.forged.payments.map((p, i) => (
                <li key={i}>
                  <Who address={p.debtor} /> pays <Who address={p.creditor} /> <Amount uqor={p.amount} />
                  {i === 0 && <span className="alert-line"> (changed)</span>}
                </li>
              ))}
            </ol>
            <p>
              Hash <Hash value={f.forgedHash} />
            </p>
            <ul className="plain checks">
              <li>
                <Check ok={!f.matchesObligations} yes="A member recomputing from the sealed obligations gets a different hash: it refuses to co-sign" no="Matches (unexpected)" />
              </li>
              <li>
                <Check
                  ok={f.cosignatures === 0}
                  yes={`${f.cosignatures} co-signatures over this hash: the court has no debtor signature to accept a claim on it`}
                  no={`${f.cosignatures} co-signatures`}
                />
              </li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

export function Epochs() {
  const { outsider, member, entries, snapshot, error, loading, refresh } = useChain();
  const [open, setOpen] = useState<string>();
  if (loading && !outsider) return <Loading what="the epochs" />;
  if (!outsider) return <ErrorNote message={error ?? "Nothing to show yet."} onRetry={refresh} />;
  const epochs = [...outsider.epochs.values()].filter((v) => v.opening).sort((a, b) => (a.epoch < b.epoch ? 1 : -1));
  const selected = open ?? (epochs[0] ? String(epochs[0].epoch) : undefined);

  return (
    <>
      <header className="page-head">
        <h1>Epochs</h1>
        <p className="lede">
          An epoch opens with a signed member list, collects sealed obligations, and closes with one statement: the net
          payments every member co-signs. Anyone can check the signatures; only members can check the arithmetic.
        </p>
      </header>
      {epochs.length === 0 ? (
        <p className="state">No epoch has been opened on setoff-1 yet.</p>
      ) : (
        <Section title={`${epochs.length} epoch${epochs.length > 1 ? "s" : ""}`}>
          <div className="epoch-list" role="tablist" aria-label="Epochs">
            {epochs.map((v) => {
              const n = epochNumbers(v);
              const id = String(v.epoch);
              return (
                <button key={id} role="tab" aria-selected={selected === id} className="epoch-tab" type="button" onClick={() => setOpen(id)}>
                  <span className="epoch-num">Epoch {id}</span>
                  <span>
                    {v.statements.length ? `${n.obligations} → ${n.payments} payments, ${qor(n.settled)} QOR` : "Open"}
                  </span>
                </button>
              );
            })}
          </div>
          {epochs
            .filter((v) => String(v.epoch) === selected)
            .map((v) => (
              <div key={String(v.epoch)}>
                <EpochDetail v={v} member={member?.epochs.get(v.epoch)?.readable ? member.epochs.get(v.epoch) : undefined} />
                {v.statements.length > 0 && <ForgeStatement key={String(v.epoch)} epoch={v.epoch} entries={entries} operator={snapshot?.rollup.creator} />}
              </div>
            ))}
        </Section>
      )}
    </>
  );
}

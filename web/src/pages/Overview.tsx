import { useChain } from "../data.tsx";
import { bytesLabel, qor, relative } from "../format.ts";
import { entryKind, epochNumbers, epochTimeline, latestEpoch, totals } from "../model.ts";
import { Amount, ErrorNote, Loading, SealedStrip, Section, TxLink, Who } from "../ui.tsx";

export function Overview() {
  const { snapshot, entries, outsider, error, loading, refresh } = useChain();
  if (loading && !snapshot) return <Loading what="setoff-1" />;
  if (!snapshot || !entries || !outsider) return <ErrorNote message={error ?? "Nothing to show yet."} onRetry={refresh} />;

  const epoch = latestEpoch(outsider.epochs);
  const sealed = entries.filter((e) => entryKind(e) === "sealed obligation");
  const t = totals(outsider.epochs);
  const latest = snapshot.batches.at(-1);
  const finalized = snapshot.batches.filter((b) => b.status === "finalized").length;
  const n = epoch ? epochNumbers(epoch) : undefined;
  const steps = epoch ? epochTimeline(epoch, entries, snapshot.batches) : [];
  const bySeq = new Map(entries.map((e) => [e.seq, e]));
  const epochSealed = epoch ? sealed.filter((e) => e.seq > (epoch.openingSeq ?? 0n) && (!epoch.statements[0] || e.seq < epoch.statements[0].seq)) : [];

  return (
    <>
      <section className="hero" aria-labelledby="hero-h">
        <div className="hero-copy">
          <h1 id="hero-h">Members clear all day in sealed posts. Only net positions settle.</h1>
          <p className="lede">
            Setoff is a private clearing house on a QoreChain rollup. Every obligation between members is sealed with
            ML-KEM-1024 to the members of the epoch. At the close, only the net payments reach the ledger, a
            qledger-v1 rollup protected by fraud proofs and ML-DSA-87 anchors.
          </p>
          <p className="hero-links">
            <a className="button" href="#/inbox">Compare the two views of the inbox</a>
            <a href="#/epochs">Read the epochs</a>
          </p>
        </div>
        {epoch && n && (
          <figure className="ticket" aria-label={`Epoch ${epoch.epoch} as the chain shows it`}>
            <figcaption>
              <span>Epoch {String(epoch.epoch)}, as anyone sees it</span>
              <span className="muted">{epochSealed.length} sealed posts</span>
            </figcaption>
            <ol className="ticket-rows">
              {epochSealed.map((e) => (
                <li key={String(e.seq)}>
                  <span className="seq">{String(e.seq)}</span>
                  <SealedStrip size={e.size} />
                  <span className="size">{bytesLabel(e.size)}</span>
                </li>
              ))}
            </ol>
            <div className="ticket-foot">
              <div>
                <span className="muted">Obligations</span>
                <strong>{n.obligations}</strong>
              </div>
              <div>
                <span className="muted">Payments after netting</span>
                <strong>{n.payments}</strong>
              </div>
              <div>
                <span className="muted">Moved on the ledger</span>
                <strong>{qor(n.settled)} QOR</strong>
              </div>
            </div>
          </figure>
        )}
      </section>

      <Section title="The rollup right now" aside={<span className="muted">Block {snapshot.height.toLocaleString()}, refreshed every 20 seconds</span>}>
        <dl className="facts">
          <div>
            <dt>Rollup</dt>
            <dd>
              setoff-1, {snapshot.rollup.status}
              <small>qledger-v1, based sequencing, fraud proofs</small>
            </dd>
          </div>
          <div>
            <dt>Inbox</dt>
            <dd>
              {snapshot.inbox.headSequence} entries
              <small>{snapshot.inbox.consumedSequence} consumed by batches</small>
            </dd>
          </div>
          <div>
            <dt>Batches</dt>
            <dd>
              {snapshot.batches.length}
              <small>{latest ? `Latest ${latest.batchIndex}, ${latest.status}; ${finalized} final` : "None yet"}</small>
            </dd>
          </div>
          <div>
            <dt>ML-DSA-87 anchors</dt>
            <dd>
              {snapshot.anchors.length}
              <small>One per batch, signed by the operator</small>
            </dd>
          </div>
          <div>
            <dt>Epochs</dt>
            <dd>
              {[...outsider.epochs.values()].filter((v) => v.opening).length}
              <small>{t.obligations} obligations settled by {t.payments} payments</small>
            </dd>
          </div>
          <div>
            <dt>Settled after netting</dt>
            <dd>
              <Amount uqor={t.settled} />
              <small>Gross volume is visible to members only</small>
            </dd>
          </div>
        </dl>
      </Section>

      {epoch && (
        <Section title={`Follow epoch ${epoch.epoch} from opening to finality`}>
          <ol className="timeline">
            {steps.map((s) => {
              const first = s.seqs.length ? bySeq.get(s.seqs[0]) : undefined;
              return (
                <li key={s.name} className={`step ${s.state}`}>
                  <span className="dot" aria-hidden="true" />
                  <div>
                    <h3>{s.name}</h3>
                    <p>{s.detail}</p>
                    {first && (
                      <p className="step-meta">
                        Inbox {String(first.seq)}
                        {s.seqs.length > 1 ? `–${String(s.seqs[s.seqs.length - 1])}` : ""}, {relative(first.time)}, <TxLink hash={first.txHash} />
                      </p>
                    )}
                    <span className="sr-only">{s.state === "done" ? "Done" : s.state === "current" ? "In progress" : "Not yet"}</span>
                  </div>
                </li>
              );
            })}
          </ol>
          {epoch.opening && (
            <p className="note">
              Members of epoch {String(epoch.epoch)}:{" "}
              {epoch.members.map((m, i) => (
                <span key={m}>
                  {i > 0 && ", "}
                  <Who address={m} />
                </span>
              ))}
              .
            </p>
          )}
        </Section>
      )}
    </>
  );
}

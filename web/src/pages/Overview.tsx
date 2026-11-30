import { PERSONAS, personaNames } from "../config.ts";
import { useChain } from "../data.tsx";
import { fleetOthers } from "../fleet.ts";
import { Netting, useNettingPicture } from "../Netting.tsx";
import { bytesLabel, qor, relative } from "../format.ts";
import { entryKind, epochNumbers, epochTimeline, latestEpoch, totals } from "../model.ts";
import { Amount, ErrorNote, Loading, SealedStrip, Section, TxLink, Who } from "../ui.tsx";
import { TourButton } from "../Tour.tsx";
import { VERIFIERS, recordedStrip } from "../landing.ts";
import { confidentialOf, proofRecords } from "../stark-facts.ts";
import { debtorsPublicPhrase } from "../deployment.ts";

/** The newest committed proof record (evidence/stark/onchain-epoch-<n>.json) for the stamp. */
const STAMP = (() => {
  const r = recordedStrip(proofRecords()).latest;
  const v = VERIFIERS.find((x) => x.version === r.verifier);
  return { ...r, verifierName: v?.name ?? "NettingVerifier", confidential: confidentialOf(r.epoch) === true };
})();

export function Overview() {
  const { snapshot, entries, outsider, error, loading, refresh } = useChain();
  const pic = useNettingPicture();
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
          <p className="kicker">The confidential STARK rollup · verified on-chain · QoreChain</p>
          <h1 id="hero-h">No outsider reads the obligations. <span className="hero-accent">Anyone can verify the netting.</span></h1>
          <a className="stark-stamp" href="https://github.com/setoff-fi/setoff/blob/main/evidence/stark-onchain.md" title={`${STAMP.verifierName} on QoreChain EVM (chain 9800): the transactions`}>
            <span className="stark-stamp-k">QoreChain EVM · chain 9800</span>
            <span className="stark-stamp-big">STARK ✓ verified on-chain</span>
            <span className="stark-stamp-tx">
              netting of {STAMP.confidential ? "confidential " : ""}epoch {STAMP.epoch} by {STAMP.verifierName}, every member co-signed · tx {STAMP.tx.slice(0, 10)}…{STAMP.tx.slice(-4)} · malicious proof refused
            </span>
          </a>

          <p className="lede">
            {personaNames()} post every obligation sealed with ML-KEM-1024, so the chain does not learn
            the gross flows: who owes whom, how much and why (it does see each epoch's members, the net plan and {debtorsPublicPhrase()}). At the close, the members co-sign the netted plan with ML-DSA-87 and only the
            net transfers reach a fraud-proof qledger-v1 rollup. The netting itself is <strong>proven by a post-quantum STARK,
            verified on chain</strong> by a Solidity contract on QoreChain: no elliptic curve, no trusted setup, and the obligations'
            amounts and creditors stay readable only with the epoch key, which the operator holds and seals to the members
            and watchtowers. A court with margin and slashing makes every promise enforceable, and its gate locks margin only for a proven plan.
          </p>
          <p className="hero-links">
            <a className="button" href="#/demo">Watch one clearing cycle ▸</a>
            <TourButton label="Judge tour: the six requirements" />
            <a href="#/batches?batch=0&verify=1">Verify a receipt now</a>
          </p>
          <ul className="hero-proof">
            <li><strong>591 ms</strong> to catch a forged batch from the mempool</li>
            <li><strong>{fleetOthers().reproduced}/{fleetOthers().checked}</strong> checked batches of {fleetOthers().rollups} other rollups re-executed (every qledger-v1 rollup on the testnet)</li>
            <li><strong>0 bytes</strong> of an obligation readable without an epoch key</li>
          </ul>
        </div>
        {pic ? (
          <Netting pic={pic} />
        ) : (
          <div className="nd nd-wait" aria-hidden="true">
            <span className="skeleton-card" />
          </div>
        )}
      </section>

      <section className="personas" aria-label="The members">
        {PERSONAS.map((p) => (
          <article key={p.address} className="persona">
            <span className="persona-badge" aria-hidden="true">{p.short}</span>
            <div>
              <h3>{p.name}</h3>
              <p className="muted">{p.role}</p>
            </div>
          </article>
        ))}
        <p className="persona-note">
          Fictional members, real testnet accounts: a daemon makes them trade, one epoch per cycle (it pauses 30 minutes between cycles when it runs), and every post they make
          is on qorechain-diana.
        </p>
      </section>

      <Section title="Verify it yourself, without a key" id="verify">
        <ol className="verify-steps">
          <li>
            <span className="vs-num">1</span>
            <h3>Read what the chain sees</h3>
            <p>Every obligation is an unreadable sealed post. Open the inbox and compare with what a member sees.</p>
            <a href="#/inbox">Two views of the inbox →</a>
          </li>
          <li>
            <span className="vs-num">2</span>
            <h3>Check a batch in this browser</h3>
            <p>Rebuild a settlement receipt from the chain and verify its ML-DSA-87 anchor, then change one byte.</p>
            <a href="#/batches">Batches and receipts →</a>
          </li>
          <li>
            <span className="vs-num">3</span>
            <h3>Ask the EVM to check it</h3>
            <p>The AnchorVerifier calls the pqcVerify precompile on every anchor; a flipped state root reads false.</p>
            <a href="#/batches">On-chain anchor check →</a>
          </li>
          <li>
            <span className="vs-num">4</span>
            <h3>Run the keyless verifier</h3>
            <p>
              No key, no funds: after <code>npm ci</code>, <code>npm run verify -w ops</code> re-reads every claim from the
              public RPC. A second, separate implementation (Python) by the same team, with no shared code:{" "}
              <code>python3 -m venv .venv &amp;&amp; .venv/bin/pip install dilithium-py==1.5.1 &amp;&amp; .venv/bin/python tools/independent_check.py</code>
            </p>
            <a href="#/trust">What was attacked, and how →</a>
          </li>
        </ol>
      </Section>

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

      {epoch && n && (
        <Section title={`Epoch ${epoch.epoch}, as anyone sees it`} aside={<span className="muted">{epochSealed.length} sealed posts, no names, no amounts</span>}>
          <figure className="ticket">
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
        </Section>
      )}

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
      <Section title="Attacked on testnet, on purpose" id="drill" aside={<a href="#/trust">Every drill, with its transactions →</a>}>
        <div className="race">
          <div className="race-copy">
            <p className="kicker seal">Fraud drill 3 · 28 Nov 2026</p>
            <h3>A forged batch tried to move Tessel Wallet's 43.5 QOR. It never reached a block unchallenged.</h3>
            <p className="muted">
              Drills 1 and 2 were caught by other watchers on the network. For drill 3 the Setoff sentinel read the
              mempool: it re-executed the batch before its block committed and its fraud proof was upheld in the next
              block. The submitter lost its 1,000 QOR bond, half of it paid to our watchtower.
            </p>
          </div>
          <ol className="race-track" aria-label="Drill 3, second by second">
            <li><time>16:45:33</time><span>Sentinel watching the mempool, 73 inbox entries cached</span></li>
            <li><time>16:45:59</time><span>MsgSubmitBatch for setoff-1 batch 8 seen in the mempool</span></li>
            <li className="hit"><time>+591 ms</time><span>State root wrong: fraud proof sent before the block commits</span></li>
            <li className="win"><time>next block</time><span>QoreChain re-executes, rejects batch 8, slashes 1,000 QOR</span></li>
          </ol>
        </div>
      </Section>
    </>
  );
}

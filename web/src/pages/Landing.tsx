// The home page: what Setoff is in one screen, the live proof of it, and where to go next.
import { useEffect, useState, type ReactNode } from "react";
import { REPO, evidenceUrl, evmReceiptCurl, personaNames } from "../config.ts";
import { usePassiveChain } from "../data.tsx";
import { dataSource, recordedFirst, recordingTime } from "../net.ts";
import { readSummary, stampLine, summaryStrip, type Summary } from "../summary.ts";
import { HeroSequence, useHeroPhase } from "../HeroSequence.tsx";
import { TX_GAS_CAP, VERIFIERS, epochRanges, gasLabel, provenHead, readStarkStrip, recordedStrip, unproven, withCounted, type StarkStrip } from "../landing.ts";
import { LIVE_COURT, LIVE_HIDES_DEBTORS, LIVE_VERIFIER, debtorsPublicPhrase, verifierByVersion, verifierFacts, type DeployedVerifier } from "../deployment.ts";
import { proofRecords } from "../stark-facts.ts";
import { relative, shortHash } from "../format.ts";
import { TourButton } from "../Tour.tsx";
import { TOUR } from "../tour.ts";
import { TxLink } from "../ui.tsx";
import numbers from "../../../docs/numbers.json";
import "../landing.css";

const BASE = import.meta.env.BASE_URL;

/** The proven epochs docs:numbers counted on chain (the same source as #/proofs and the docs). */
const COUNTED = numbers.chain.netting.epochs as number[];

/** The newest committed proof record and the proven epochs docs:numbers last read from the chain: shown until the chain answers. */
const RECORDED = recordedStrip(proofRecords(), COUNTED);

/**
 * "25 of 49 epochs so far, up to epoch 49; not every epoch: …", from the proven list and the epochs opened as
 * docs:numbers counted them; never a typed figure.
 */
function provenLine(strip: StarkStrip, opened: number): string {
  const { before, gaps } = unproven(strip.proven);
  const head = provenHead(strip.proven, opened);
  if (!before) return head;
  // Gaps before the live court's first epoch ran under older courts; any later one is just not proven (yet).
  const first = LIVE_COURT.firstEpoch ?? Infinity;
  const older = gaps.filter((e) => e < first);
  const later = gaps.filter((e) => e >= first);
  const parts = [
    before > 1 ? `epochs 1–${before - 1} predate the first on-chain verifier` : "",
    older.length ? `${epochRanges(older)} ran under older courts without a proof the verifier could take (History says why)` : "",
    later.length ? `${epochRanges(later)} have no proof` : "",
  ].filter(Boolean);
  return `${head}; not every epoch: ${parts.join(", and ")}`;
}

/** The verifier that proved an epoch (by version), else the one the live court reads. */
const verifierOf = (version: number) => VERIFIERS.find((v) => v.version === version) ?? LIVE_VERIFIER ?? VERIFIERS[VERIFIERS.length - 1];

/** "120 distinct queries, …": the parameters the verifier really checks, from the deployments file. */
const paramsLine = (v: DeployedVerifier) => verifierFacts(v).join(" · ");

/** Re-renders every `ms` (for "recorded N min ago"). */
function useTick(ms: number) {
  const [, force] = useState(0);
  useEffect(() => {
    const id = setInterval(() => force((x) => x + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/**
 * The strip: the committed figures at once, the recording's summary shipped with the page (public/summary.json,
 * labelled with the recording's stamp) as soon as it loads, and, on a live page, the chain read at the same time; the
 * live verifier's latest proof lands first. The static copy shows the summary: it never fetches the full recording here.
 */
function useStarkStrip(): { strip: StarkStrip; summary?: Summary } {
  const [strip, setRaw] = useState<StarkStrip>(RECORDED);
  const [summary, setSummary] = useState<Summary>();
  // The figures read live keep the epochs docs:numbers counted; the recording's figures stay as of its stamp.
  const set = (next: StarkStrip | ((prev: StarkStrip) => StarkStrip)) =>
    setRaw((prev) => {
      const s = typeof next === "function" ? next(prev) : next;
      if (s.recordedAt) return s;
      // An older read does not move the latest proven epoch back.
      return withCounted(s.latest.epoch < prev.latest.epoch ? { ...s, latest: prev.latest } : s, COUNTED);
    });
  useEffect(() => {
    let alive = true;
    let landed = false;
    const live = (s: StarkStrip) => {
      if (!alive) return;
      landed = true;
      // While only the live verifier is read, the earlier verifiers' epochs (retired contracts: their list no longer
      // changes) come from the figures already shown, so the count and the "not proven" line stay right.
      set((prev) => {
        if (!s.partial) return s;
        const proven = [...new Set([...prev.proven.filter((e) => e < Math.min(...s.proven)), ...s.proven])].sort((a, b) => a - b);
        return { ...s, proven, epochsProven: proven.length };
      });
    };
    const summary = recordedFirst() ? readSummary() : Promise.resolve(undefined);
    void summary.then((sum) => {
      if (!alive || !sum) return;
      setSummary(sum);
      if (!landed) set(summaryStrip(sum));
    });
    void (async () => {
      // The static copy: the summary is the recording's strip. Without one, the strip is read from the full recording.
      if (dataSource() === "snapshot" && (await summary)) return;
      const s = await readStarkStrip("auto", dataSource() === "live" ? live : undefined);
      if (dataSource() === "snapshot") {
        if (alive) set({ ...s, recordedAt: (await summary)?.recordedAt ?? (await recordingTime()) });
      } else live(s);
    })().catch(() => undefined); // the recorded figures stay, labelled as recorded
    return () => {
      alive = false;
    };
  }, []);
  return { strip, summary };
}

function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy lp-copy"
      aria-label={`${label}: ${text}`}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        }).catch(() => setDone(false))
      }
    >
      {done ? "Copied" : label}
    </button>
  );
}

const captions = (v: DeployedVerifier) => [
  { k: "Sealed", t: `Obligations travel under ML-KEM-1024 + X25519: amounts, creditors and memos are ciphertext on chain. Public: each epoch's members, the net plan, and ${debtorsPublicPhrase()}.` },
  {
    k: "Proven",
    t: `A hash-based STARK proves the netting in (honest-verifier) zero knowledge: Keccak-256 FRI, ${v.queries}${v.distinctQueries ? " distinct" : ""} queries${v.saltedLeaves ? ", salted leaves" : ""}, no trusted setup.`,
  },
  {
    k: "Verified",
    t: `${v.name} checks it on QoreChain's EVM${v.deploymentInSeed ? " (the proof is bound to its address and chain id)" : ""}${v.cosign ? `, with every member's ML-DSA-87 ${v.cosign}` : ""}.`,
  },
];

function Hero({ strip, summary }: { strip: StarkStrip; summary?: Summary }) {
  const { phase, ref, reduced } = useHeroPhase();
  const verifier = verifierOf(strip.latest.verifier);
  const CAPTIONS = captions(verifier);
  return (
    <section className="lp-hero" aria-labelledby="lp-h">
      <div className="lp-hero-grid">
        <div className="lp-hero-copy">
          <p className="lp-brand">
            <img src={`${BASE}brand/setoff-mark-ink.svg`} alt="" aria-hidden="true" className="lp-mark" width="86" height="100" />
            <span className="lp-name">Setoff</span>
          </p>
          <p className="lp-kicker">The confidential STARK rollup on QoreChain</p>
          <p className="lp-precise">
            A confidential clearing rollup on QoreChain's qledger-v1 whose netting is proven by an honest-verifier
            zero-knowledge STARK ({LIVE_HIDES_DEBTORS ? "it hides amounts and creditors and names no debtor; nets are public" : "it hides amounts and creditors; debtors and nets are public"}) verified on chain.
          </p>
          <h1 id="lp-h">
            <span>No outsider sees the obligations.</span> <span className="lp-h-2">Anyone can verify the netting.</span>
          </h1>
          <p className="lp-precise lp-sees">
            {LIVE_HIDES_DEBTORS
              ? "The chain sees the net payments; not the amounts, creditors or memos, and the netting proof names no obligation's debtor. Each debtor posts its own sealed obligation, so the inbox still shows who posted and how many. The operator reads every obligation."
              : "The chain sees the net payments and each obligation's debtor; not the amounts, creditors or memos. The operator reads every obligation."}
          </p>
          <p className="lp-lede">
            {personaNames()} owe each other all day. They record every obligation sealed, co-sign
            the net with ML-DSA-87, and an honest-verifier zero-knowledge STARK that QoreChain's EVM verifies on chain proves the
            netting ({provenLine(strip, strip.recordedAt && summary ? summary.epochs : numbers.chain.epochs.total)}). Only the difference moves. The operator reads the obligations (it computes the
            proof); each debtor posts its own, and the public, the chain and non-members do not read them.
          </p>
          <p className="lp-ctas">
            <a className="lp-btn lp-btn-main" href="#/demo">Watch one clearing cycle <span aria-hidden="true">→</span></a>
            <a className="lp-btn" href="#/proofs">Explore the proofs</a>
            <TourButton className="lp-btn lp-btn-ghost" label={`Judge tour, ${TOUR.length} steps`} />
          </p>
        </div>
        <figure className="lp-figure" ref={ref as React.RefObject<HTMLElement>}>
          <HeroSequence phase={phase} epoch={strip.latest.epoch} verifier={verifier.name} />
          <figcaption>
            <ol className="lp-beats">
              {CAPTIONS.map((c, i) => (
                <li key={c.k} className={reduced || phase === i + 1 ? "on" : undefined}>
                  <span className="lp-beat-n" aria-hidden="true">{i + 1}</span>
                  <strong>{c.k}</strong>
                  <span>{c.t}</span>
                </li>
              ))}
            </ol>
          </figcaption>
        </figure>
      </div>
      <LiveStrip strip={strip} summary={summary} />
    </section>
  );
}

function Cell({ k, v, src, children }: { k: string; v: ReactNode; src: ReactNode; children?: ReactNode }) {
  return (
    <div className="lp-cell">
      <dt>{k}</dt>
      <dd>
        <span className="lp-v">{v}</span>
        {children}
        <small className="lp-src">{src}</small>
      </dd>
    </div>
  );
}

function LiveStrip({ strip, summary }: { strip: StarkStrip; summary?: Summary }) {
  // Passive: the home page does not make the static copy fetch its full recording (the summary has its figures).
  const { snapshot: shown, headline, freshness } = usePassiveChain();
  useTick(5000);
  const verifier = verifierOf(strip.latest.verifier);
  // The rollup's figures: the live headline read as soon as it lands, else the recording's summary, else what the
  // page shows.
  const snapshot = headline?.snapshot ?? (summary ? undefined : shown);
  const rollupRecorded = !headline && (!!summary || freshness?.source === "recorded");
  const batches = snapshot ? snapshot.batches.length : summary?.batches.total;
  const finals = snapshot ? snapshot.batches.filter((b) => b.status === "finalized").length : summary?.batches.finalized;
  const anchors = snapshot ? snapshot.anchors.length : summary?.anchors;
  const recorded = strip.source === "record" || !!strip.recordedAt;
  const stamp = summary ? stampLine(summary) : undefined;
  return (
    <div className="lp-live" aria-label="Read from the chain">
      <p className="lp-live-head" data-freshness={recorded ? "recorded" : "live"}>
        <span className={`pulse ${recorded ? "rec" : ""}`} aria-hidden="true" />
        {strip.source === "record"
          ? `Recorded figures (evidence/stark-onchain.md, counted ${numbers.chain.at}); reading the chain…`
          : strip.recordedAt
            ? `${stamp ? `R${stamp.slice(1)}` : `Recorded ${relative(strip.recordedAt)}`}${dataSource() === "snapshot" ? " (static copy)" : "; reading the chain…"}`
            : strip.partial
              ? `Read from QoreChain testnet now: ${verifier.name}'s NettingProven events (the earlier verifiers' epochs as last counted, re-reading…)`
              : "Read from QoreChain testnet now: NettingProven events"}
      </p>
      <dl className="lp-cells">
        <Cell
          k="Latest proven epoch"
          v={`Epoch ${strip.latest.epoch}`}
          src={<span title={verifier.address}>{`${verifier.name} (${paramsLine(verifier)}), block ${strip.latest.block.toLocaleString("en-US")}`}</span>}
        />
        <Cell k="Proof transaction" v={<code title={strip.latest.tx}>{shortHash(strip.latest.tx, 5)}</code>} src={<>{strip.latest.split ? `the last of ${strip.latest.split.txs} (begin, then the queries)` : "proveStaged"} · <Copy text={evmReceiptCurl(strip.latest.tx)} label="RPC check" /></>} />
        {strip.latest.split ? (
          <Cell
            k="Gas charged"
            v={`${gasLabel(strip.latest.split.maxGas)} max`}
            src={`per transaction, under the chain's ${TX_GAS_CAP.toLocaleString("en-US")} cap; ${gasLabel(strip.latest.split.totalGas)} in ${strip.latest.split.txs} transactions: the STARK and every ML-DSA-87 check`}
          />
        ) : (
          <Cell k="Gas charged" v={gasLabel(strip.latest.gas)} src="tx receipt: the STARK and every ML-DSA-87 check" />
        )}
        <Cell k="Epochs proven on chain" v={strip.epochsProven} src={<>NettingProven, every verifier since epoch {strip.proven[0] ?? "…"} (<a href="#/history">History</a>)</>} />
        <Cell
          k="Live court"
          v={`Court ${LIVE_COURT.name}`}
          src={<span title={LIVE_COURT.address}>{`${shortHash(LIVE_COURT.address, 4)}${LIVE_COURT.firstEpoch !== undefined ? `, epochs from ${LIVE_COURT.firstEpoch}` : ""}${LIVE_VERIFIER ? `, reads ${LIVE_VERIFIER.name}` : ""}`}</span>}
        />
        <Cell
          k="Rollup batches"
          v={batches ?? "…"}
          src={
            finals !== undefined
              ? `setoff-1, ${finals} final, ${anchors ?? "…"} ML-DSA-87 anchors${rollupRecorded ? `, ${stamp ?? `recorded ${relative(freshness?.recordedAt)}`}` : headline ? ", live" : ""}`
              : "setoff-1, RDK REST"
          }
        />
      </dl>
    </div>
  );
}

const ICONS: Record<string, ReactNode> = {
  seal: (
    <svg viewBox="0 0 40 40" aria-hidden="true"><rect x="5" y="10" width="30" height="21" rx="1.5" /><path d="M5 11l15 11 15-11" /><circle cx="29" cy="28" r="7" className="fill" /><path d="M26.6 28.4h4.8v3.2h-4.8z M27.6 28.4v-1.4a1.4 1.4 0 0 1 2.8 0v1.4" className="cut" /></svg>
  ),
  cosign: (
    <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M6 30c4-1 6-9 9-9s1 7 4 7 4-6 6-6 2 3 4 3" /><path d="M24 7l8 8-12 12h-8v-8z" /><path d="M6 35h28" /></svg>
  ),
  prove: (
    <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M4 9h32M9 16h22M14 23h12M18 30h4" /><path d="M20 30v5" /><circle cx="20" cy="35.5" r="1.6" className="fill" /></svg>
  ),
  settle: (
    <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 4l13 5v9c0 9-6 15-13 18C13 33 7 27 7 18V9z" /><path d="M13.5 19.5l5 5 8.5-9.5" /></svg>
  ),
};

const STEPS = [
  {
    icon: "seal", title: "Seal every obligation",
    body: "Each member posts what it owes under an epoch key sealed to every member's registered ML-KEM-1024 key (hybrid with X25519). Outsiders read ciphertext: no names, no amounts.",
    link: { href: "#/inbox", label: "Two views of the inbox" },
  },
  {
    icon: "cosign", title: "Net it and co-sign",
    body: "At the close the operator publishes the net plan. Each member recomputes the commitment C from the obligations it opened and co-signs it with ML-DSA-87; a false plan gets no signature.",
    link: { href: "#/epochs", label: "Every epoch" },
  },
  {
    icon: "prove", title: "Prove the netting",
    body: `An honest-verifier zero-knowledge, hash-based STARK (Keccak-256 FRI over Stark252, no elliptic curve) proves the plan is the netting of the committed obligations, ${LIVE_HIDES_DEBTORS ? "revealing no obligation's debtor, amount or creditor (each member co-signs its own salted debt-set root)" : "revealing each obligation's debtor but not its amount or creditor"}. ${LIVE_VERIFIER?.name ?? "The NettingVerifier"} verifies it on chain and checks each co-signature with pqcVerify.`,
    link: { href: "#/proofs", label: "The STARK explorer" },
  },
  {
    icon: "settle", title: "Settle only the difference",
    body: `Only net transfers reach setoff-1, a qledger-v1 rollup with ML-DSA-87 anchors and fraud proofs. Court ${LIVE_COURT.name} refuses to lock margin for a net that is not proven, and slashes what breaks the rules.`,
    link: { href: "#/court", label: "The court" },
  },
];

function HowItWorks() {
  return (
    <section className="lp-sec" aria-labelledby="lp-how">
      <header className="lp-sec-head">
        <p className="lp-eyebrow">How it works</p>
        <h2 id="lp-how">Four steps, one epoch per daemon cycle</h2>
      </header>
      <ol className="lp-steps">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <span className="lp-icon">{ICONS[s.icon]}</span>
            <span className="lp-step-n">0{i + 1}</span>
            <h3>{s.title}</h3>
            <p>{s.body}</p>
            <a href={s.link.href}>{s.link.label} →</a>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Code({ lines, copy, label = "shell" }: { lines: string[]; copy: string; label?: string }) {
  return (
    <div className="lp-code">
      <div className="lp-code-bar"><span>{label}</span><Copy text={copy} /></div>
      <pre><code>{lines.map((l, i) => <span key={i} className={l.startsWith("#") ? "c" : undefined}>{l}{"\n"}</span>)}</code></pre>
    </div>
  );
}

function VerifyYourself({ strip }: { strip: StarkStrip }) {
  const judge = "git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge";
  // The newest epoch with a committed record (evidence/stark/onchain-epoch-<n>.json); --all re-checks every recorded one.
  const py = `python3 tools/stark_verify.py ${RECORDED.latest.epoch}`;
  return (
    <section className="lp-sec" aria-labelledby="lp-verify" id="verify">
      <header className="lp-sec-head">
        <p className="lp-eyebrow">Start here: verify it yourself</p>
        <h2 id="lp-verify">No key, no wallet, no trust in us</h2>
        <p className="lp-precise">
          Live now: court {LIVE_COURT.name} <code title={LIVE_COURT.address}>{shortHash(LIVE_COURT.address, 4)}</code>
          {LIVE_VERIFIER ? <> and {LIVE_VERIFIER.name} <code title={LIVE_VERIFIER.address}>{shortHash(LIVE_VERIFIER.address, 4)}</code></> : null}
          {LIVE_COURT.firstEpoch !== undefined ? `, from epoch ${LIVE_COURT.firstEpoch}` : ""}. Older courts and verifiers are <a href="#/history">history</a>.
        </p>
      </header>
      <div className="lp-verify">
        <article>
          <h3><span className="lp-tag">about two minutes</span> The six requirements</h3>
          <p>One command re-reads every requirement from the public testnet and prints PASS or FAIL for each.</p>
          <Code lines={["git clone https://github.com/setoff-fi/setoff", "cd setoff && npm ci", "cd ops && npm run judge", "# exit code 0 when all six pass"]} copy={judge} />
          <a href={`${REPO}/blob/main/JUDGES.md`} target="_blank" rel="noreferrer">JUDGES.md →</a>
        </article>
        <article>
          <h3><span className="lp-tag">1 call</span> The STARK transaction</h3>
          <p>
            Epoch {strip.latest.epoch}'s proof, accepted by {verifierOf(strip.latest.verifier).name} <code>{shortHash(verifierOf(strip.latest.verifier).address, 4)}</code>
            {strip.latest.split ? ` over ${strip.latest.split.txs} transactions, each under the chain's gas cap; the last one records it` : ""}.
            Ask the chain for its receipt: status 1, <code>NettingProven</code> in the logs.
          </p>
          <Code lines={[`# ${strip.latest.tx}`, "curl -s https://evm-testnet.qore.host \\", "  -d '{\"method\":\"eth_getTransactionReceipt\",…}'"]} copy={evmReceiptCurl(strip.latest.tx)} />
          <a href={evidenceUrl("stark-onchain.md")} target="_blank" rel="noreferrer">Every proof transaction →</a>
        </article>
        <article>
          <h3><span className="lp-tag">Python</span> A second verifier</h3>
          <p>
            No shared code: it rebuilds the proof from the staging calldata, re-runs the STARK, and checks the operator's and
            every member's ML-DSA-87 signature.
          </p>
          <Code lines={[py, "# --all: every proven epoch, and the forged ones rejected"]} copy={py} />
          <a href={`${REPO}/blob/main/tools/stark_verify.py`} target="_blank" rel="noreferrer">tools/stark_verify.py →</a>
        </article>
      </div>
    </section>
  );
}

const ATTACKS = [
  {
    verdict: "Race won", title: "A forged batch, caught from the mempool",
    body: "In a drill, our own rogue submitter posted batch 8 moving Tessel Wallet's 43.5 QOR. Our watchtower judged it before its block committed (from our log); the fraud proof was upheld in the next block (on chain).",
    figure: "591 ms", figureNote: "1,000 QOR bond slashed",
    tx: "770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95", evidence: "fraud-drill-3.md",
  },
  {
    verdict: "Refused on chain", title: "Debts moved to another member",
    body: `Epoch 55's proof with two members' debt-set roots swapped, every member co-signing the swapped set. The signatures were valid; ${verifierByVersion(6)?.name ?? "NettingVerifierV6"}'s STARK refused it, because each obligation slot must sit in its own debtor's root.`,
    figure: "Refused", figureNote: "InvalidProof, recorded by RevertProbe (status 1)",
    tx: "0x0f8bdf721aeadcaded56a31bec6f8366d3d6437c2037925d5112e97ffaf0ba9c", evidence: "stark-onchain.md",
  },
  {
    verdict: "Refused", title: "A false net plan",
    body: "The operator published a plan where Corvid Remit owed 10 QOR instead of 5. All three members recomputed it from the sealed obligations and refused to co-sign; the watchtower raised a signed alert.",
    figure: "0 of 3", figureNote: "co-signatures",
    tx: "356B0918D2F68D0A333D1F5F979E56F09ED63D3C0FF79BEBC6D0C3F811041D39", evidence: "statement-drill.md",
  },
  {
    verdict: "Slashed", title: "Two statements for one epoch",
    body: "Epoch 2, in court v2 (0xa0d02549…): the operator then signed the honest plan too. The court checked both ML-DSA-87 signatures with pqcVerify and slashed the operator's whole bond.",
    figure: "300 QOR", figureNote: "operator bond slashed in court v2, epoch 2",
    tx: "0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3", evidence: "statement-drill.md",
  },
];

function Attacks() {
  return (
    <section className="lp-sec" aria-labelledby="lp-attacks">
      <header className="lp-sec-head">
        <p className="lp-eyebrow">Attacked on testnet, on purpose</p>
        <h2 id="lp-attacks">Every attack refused, with its transaction</h2>
      </header>
      <ul className="lp-attacks">
        {ATTACKS.map((a) => (
          <li key={a.title}>
            <p className="lp-verdict">{a.verdict}</p>
            <p className="lp-fig">
              <strong>{a.figure}</strong>
              <span>{a.figureNote}</span>
            </p>
            <h3>{a.title}</h3>
            <p className="lp-attack-body">{a.body}</p>
            <p className="lp-attack-foot">
              <TxLink hash={a.tx} />
              <a href={evidenceUrl(a.evidence)} target="_blank" rel="noreferrer">Evidence →</a>
            </p>
          </li>
        ))}
      </ul>
      <p className="lp-more"><a href="#/trust">Every drill, the threat model and the known limits →</a></p>
    </section>
  );
}

const DESTINATIONS = [
  { href: "#/demo", k: "Demo", t: "One clearing cycle, step by step, replayed from the chain." },
  { href: "#/proofs", k: "Proofs", t: "Every netting STARK: its statement, commitment and on-chain verdict." },
  { href: "#/court", k: "Court", t: `Margin, claims and slashes. Court ${LIVE_COURT.name} ${shortHash(LIVE_COURT.address, 4)} locks only proven nets.` },
  { href: "#/network", k: "Network", t: "Every rollup on the testnet, re-executed by our watchers." },
  { href: "#/verify", k: "Verify it yourself", t: "The six requirements, one transaction each, and the one command that checks them." },
  { href: REPO, k: "GitHub", t: "The code, the evidence, every claim with its transaction.", ext: true },
];

function Explore() {
  return (
    <section className="lp-sec" aria-labelledby="lp-explore">
      <header className="lp-sec-head">
        <p className="lp-eyebrow">Go deeper</p>
        <h2 id="lp-explore">Everything here is read from the chain</h2>
      </header>
      <ul className="lp-dest">
        {DESTINATIONS.map((d) => (
          <li key={d.k}>
            <a href={d.href} {...(d.ext ? { target: "_blank", rel: "noreferrer" } : {})}>
              <strong>{d.k} <span aria-hidden="true">{d.ext ? "↗" : "→"}</span></strong>
              <span>{d.t}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Closing() {
  return (
    <section className="lp-close" aria-label="Start">
      <div>
        <img src={`${BASE}brand/setoff-mark-ink.svg`} alt="" aria-hidden="true" className="lp-close-mark" width="52" height="60" />
        <p className="lp-close-line">No outsider sees the obligations. <span>Anyone can verify the netting.</span></p>
        <p className="lp-ctas">
          <a className="lp-btn lp-btn-main" href="#/demo">Watch one clearing cycle <span aria-hidden="true">→</span></a>
          <a className="lp-btn" href={REPO} target="_blank" rel="noreferrer">Source on GitHub ↗</a>
        </p>
      </div>
    </section>
  );
}

export function Landing() {
  const { strip, summary } = useStarkStrip();
  return (
    <div className="lp">
      <Hero strip={strip} summary={summary} />
      <div className="lp-body">
        <VerifyYourself strip={strip} />
        <HowItWorks />
        <Attacks />
        <Explore />
      </div>
      <Closing />
    </div>
  );
}

// The netting proofs: every statement a NettingVerifier (v1 to the live one) marked netting proven, read from the chain; any of
// them rebuilt from its staging calldata and re-verified in this tab (core's TypeScript verifier, in a Web Worker),
// step by step, with one flipped byte caught at the step that checks it; epoch 19's RISC Zero receipt next to its
// on-chain proof (the same commitment C); and the refusals: the malicious proof (InvalidProof) and the courts'
// NettingNotProven before a proof.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { bytesToHex, decodeStatement, hexToBytes, qorAddress, sha256 } from "@setoff/core";
import { keccak256 } from "viem";
import { evidenceUrl, REPO, TESTNET_EVM_RPC } from "../config.ts";
import { recordedThenLive, useChain, type Freshness } from "../data.tsx";
import { pqcKey } from "../chain.ts";
import { dataSource, type Source } from "../net.ts";
import { qor, shortHash, who } from "../format.ts";
import { routeParam } from "../tour.ts";
import { PROVED, fetchBundle, verifyInBrowser, type BrowserStarkVerdict } from "../stark.ts";
import {
  VERIFIERS, proofCase, readProbeRefusals, readProvenEpochs, receiptSummary,
  type CaseStage, type ProbeRefusal, type ProvenEpoch, type VerifierInfo,
} from "../stark-chain.ts";
import { CHECKS, checksFor, flipOneByte, flipsFor, whyOf, type CheckEvent, type CheckId, type FlipTarget, type Outcome, type ProofCase } from "../stark-verify.ts";
import { confidentialOf, courtRefusals, verifierRefusals, type CourtRefusal } from "../stark-facts.ts";
import {
  DEBTORS_HIDDEN_FROM, DEBTORS_PUBLIC, DEPLOYED_COURTS, DEPLOYED_VERIFIERS, LIVE_COURT, LIVE_HIDES_DEBTORS, LIVE_VERIFIER, cosignFormOf, courtLabel, verifierByVersion,
} from "../deployment.ts";
import type { WorkerMessage } from "../stark-worker.ts";
import { Check, ErrorNote, FreshnessBadge, Hash, Section, useStamp } from "../ui.tsx";
import { readSummary, stampLine, type Summary } from "../summary.ts";
import { DEMO_READER } from "../demo-reader.ts";
import { epochRanges, unproven } from "../landing.ts";
import numbers from "../../../docs/numbers.json";
import type { Replay } from "@setoff/core";
import "./proofs.css";

/** "Courts v6 to v9": the earlier courts that read a NettingVerifier, oldest to newest (the History page). */
const PROOF_COURTS = (() => {
  const gated = DEPLOYED_COURTS.filter((c) => c.nettingVerifier && !c.live).map((c) => c.name).reverse();
  return gated.length > 1 ? `Courts ${gated[0]} to ${gated[gated.length - 1]}` : `Court ${gated[0] ?? ""}`;
})();

/**
 * Scrolls `el` into the middle of the viewport unless it is already fully visible below the sticky masthead. With
 * `onlyIfCut`, an element entirely out of view is left alone (the reader scrolled away on purpose).
 */
function reveal(el: HTMLElement | null, smooth: boolean, onlyIfCut = false) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const top = document.querySelector(".masthead")?.getBoundingClientRect().bottom ?? 0;
  if (r.top >= top && r.bottom <= window.innerHeight) return;
  if (onlyIfCut && (r.bottom <= top || r.top >= window.innerHeight)) return;
  el.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
}

/**
 * Whether an epoch was confidential: as recorded in evidence/ (the epoch's proof record or the daemon's
 * operations.jsonl), else read from the chain: the published demo reader is listed in the opening of every demo epoch
 * and of no confidential one.
 */
function confidentiality(epoch: number, outsider?: Replay): { conf?: boolean; why: string } {
  const recorded = confidentialOf(epoch);
  if (recorded !== undefined) {
    return { conf: recorded, why: recorded ? "Confidential: recorded in evidence/ (the epoch's obligations are sealed to its members only)" : "Demo: recorded in evidence/ (readable with the published observer key)" };
  }
  const opening = outsider?.epochs.get(BigInt(epoch))?.opening;
  if (opening && DEMO_READER) {
    const demo = opening.members.some((m) => m.member === DEMO_READER!.address);
    return { conf: !demo, why: demo ? "Demo: the epoch's opening on chain lists the published observer (demo reader)" : "Confidential: the epoch's opening on chain does not list the published observer, so only its members hold the key" };
  }
  return { why: "Not recorded: the confidential/demo flag of this epoch is not in evidence/ (no proof record, no daemon cycle line), and its opening has not been read from the chain yet" };
}

const castHint = (hash: string) => `cast receipt ${hash} --rpc-url ${TESTNET_EVM_RPC}`;
const ms = (v: number) => (v < 1000 ? `${Math.max(1, Math.round(v))} ms` : `${(v / 1000).toFixed(2)} s`);
const gas = (g: bigint) => g.toLocaleString("en-US");
/** v7: "begin + 2 queries transactions, at most 10,316,000 gas each, 27,000,000 in all" (the hash shown is the last's). */
const splitLine = (x: NonNullable<ProvenEpoch["split"]>) =>
  `begin + ${x.txs.length - 1} queries transaction${x.txs.length === 2 ? "" : "s"}, at most ${gas(x.maxGas)} gas each, ${gas(x.totalGas)} in all`;

/** An EVM transaction: the hash, a copy button, and the `cast receipt` line that reads it (no explorer opens EVM txs). */
function EvmTx({ hash, label }: { hash: string; label?: string }) {
  const [copied, setCopied] = useState<string>();
  const copy = (what: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(undefined), 1200);
    }).catch(() => setCopied(undefined)); // clipboard refused (no permission): nothing copied, no error
  };
  return (
    <span className="pf-tx">
      {label && <span className="pf-tx-label">{label}</span>}
      <code title={hash}>{shortHash(hash, 8)}</code>
      <button type="button" className="copy" aria-label={`Copy transaction hash ${hash}`} onClick={() => copy("hash", hash)}>
        {copied === "hash" ? "Copied" : "Copy"}
      </button>
      <button type="button" className="copy" aria-label={`Copy a cast command that reads the receipt of ${hash}`} title={castHint(hash)} onClick={() => copy("cast", castHint(hash))}>
        {copied === "cast" ? "Copied" : "cast receipt"}
      </button>
    </span>
  );
}

// ---------------------------------------------------------------- data

interface Recorded extends CourtRefusal {
  receipt?: { ok: boolean; gasUsed: bigint; block: number };
}
interface Data {
  epochs: ProvenEpoch[];
  probes: ProbeRefusal[];
  courts: Recorded[];
}

/** Which proofs a page shows: the live verifier's (the Proofs page) or every earlier one's (the History page). */
export type Scope = "live" | "history";

/** The verifier the live court reads, and the ones before it. */
const LIVE_VERIFIERS = VERIFIERS.filter((v) => v.address === LIVE_VERIFIER?.address);
const EARLIER_VERIFIERS = VERIFIERS.filter((v) => v.address !== LIVE_VERIFIER?.address);
const LIVE_COURT_LABEL = `court ${LIVE_COURT.name}`;
const inScope = (scope: Scope, court: string) => (scope === "live") === court.startsWith(LIVE_COURT_LABEL);

/**
 * NettingVerifierV5's and court v10's refusals on testnet, from evidence/stark-onchain.md and JUDGES.md (reverted or
 * probed calls keep no event to find them by; each receipt is read back from the chain). On the Proofs page while V5
 * is the live verifier, on the History page once a later one is.
 */
const V5 = verifierByVersion(5);
const V5_REFUSALS: Omit<Recorded, "receipt">[] = V5
  ? [
      { epoch: 0, beside: -1, court: V5.name, what: "a proof whose debtor signature was forged", error: "BadDebtorSignature", tx: "0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0" },
      { epoch: 0, beside: -1, court: V5.name, what: "the same proof without the debtors' signatures", error: "MissingDebtorSignature", tx: "0x880ce88c1e622373c2848a43ad9b3d47ef82e3bad67bea823b9af91f31b58a51" },
      { epoch: 44, beside: -1, court: V5.name, what: "member-f's key from before its rotation (MemberKeys, from epoch 44)", error: "BadDebtorSignature", tx: "0x3a55404f0ed636d1d8b505a8a842b2225abc32550220e7253f1e4a6429ad430b" },
      { epoch: 44, beside: -1, court: V5.court ? courtLabel(V5.court) : LIVE_COURT_LABEL, what: "a co-signature under member-f's rotated-out key", error: "BadCosignature", tx: "0x424f853478f333afe7e32b39f0cb8738a6c3f2527dd2c0f96509f9a5b41632ef" },
    ]
  : [];
const V5_IS_LIVE = LIVE_VERIFIER?.version === 5;

/** NettingVerifierV6's refusal on testnet (evidence/stark/onchain-epoch-55.json `forgedSet`), on the Proofs page while V6 is live. */
const V6 = verifierByVersion(6);
const V6_REFUSALS: Omit<Recorded, "receipt">[] = V6
  ? [{ epoch: 55, beside: -1, court: V6.name, what: "epoch 55's proof with two members' debt-set roots swapped, every member co-signing the swapped set", error: "InvalidProof", tx: "0x0f8bdf721aeadcaded56a31bec6f8366d3d6437c2037925d5112e97ffaf0ba9c" }]
  : [];

/**
 * The live verifier's overall security figures (deployments `security.overall`: every term, the binding of C included)
 * and where SECURITY.md derives them. V5's: 125.5 / 83.6, set by its one-element C; V6's two-element C leaves
 * Keccak-256's 128 / 85 as the minimum (docs/V6-DESIGN.md §2.4).
 */
const LIVE_SECURITY = (() => {
  const o = LIVE_VERIFIER?.security?.overall;
  const v6 = LIVE_HIDES_DEBTORS;
  return {
    classical: o?.classical ?? (v6 ? 128 : 125.5),
    quantum: o?.quantumHeuristic ?? (v6 ? 85 : 83.6),
    href: v6 ? `${REPO}/blob/main/docs/SECURITY.md#nettingverifierv6-the-live-verifier-term-by-term` : `${REPO}/blob/main/docs/SECURITY.md#nettingverifierv5-term-by-term`,
  };
})();
/** v7 and later: the refusals recorded with their epochs (evidence/stark/onchain-epoch-*.json: tampered, forgedSet). */
const LIVE_RECORDED_REFUSALS = LIVE_VERIFIER && LIVE_VERIFIER.version >= 7 ? verifierRefusals(LIVE_VERIFIER.address, LIVE_VERIFIER.name) : [];
const LIVE_REFUSALS = V5_IS_LIVE ? V5_REFUSALS : LIVE_VERIFIER?.version === 6 ? V6_REFUSALS : LIVE_RECORDED_REFUSALS;
const EARLIER_REFUSALS = V5_IS_LIVE ? [] : LIVE_VERIFIER?.version === 6 ? V5_REFUSALS : [...V5_REFUSALS, ...V6_REFUSALS];

function useProofs(scope: Scope) {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState<string>();
  const [freshness, setFreshness] = useState<Freshness>();
  const shown = useRef(false);
  const load = useCallback(async () => {
    setError(undefined);
    const read = async (source: Source): Promise<Data> => {
      const epochs = await readProvenEpochs(source, scope === "live" ? LIVE_VERIFIERS : EARLIER_VERIFIERS);
      const probes = scope === "live" ? [] : await readProbeRefusals(source);
      const courts: Recorded[] = [];
      const refusals = [...courtRefusals().filter((r) => inScope(scope, r.court)), ...(scope === "live" ? LIVE_REFUSALS : EARLIER_REFUSALS)];
      for (const r of refusals) courts.push({ ...r, receipt: await receiptSummary(r.tx, source).catch(() => undefined) });
      return { epochs, probes, courts };
    };
    try {
      // The recording shipped with the page first (instant), then the chain in the background.
      await recordedThenLive(read, (d, f) => {
        shown.current = true;
        setData(d);
        setFreshness(f);
      }, !shown.current);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [scope]);
  useEffect(() => void load(), [load]);
  return { data, error, reload: load, freshness };
}

/** "16 are, up to epoch 40; epochs 1–18 predate the first verifier, and 21–23, 30, 32, 38 have no proof". */
function notProvenLine(proven: number[]): string {
  const { before, gaps } = unproven(proven);
  const n = new Set(proven).size;
  const parts = [`${n} ${n === 1 ? "is" : "are"}${n ? `, up to epoch ${Math.max(...proven)}` : ""}`];
  if (before > 1) parts.push(`epochs 1–${before - 1} predate the first verifier`);
  if (gaps.length) parts.push(`${epochRanges(gaps)} have no proof (LIMITS §3 says why)`);
  return parts.join("; ");
}

// ---------------------------------------------------------------- the verifier

type Target =
  | { kind: "epoch"; e: ProvenEpoch }
  | { kind: "refusal"; r: ProbeRefusal };

const targetKey = (t: Target) => (t.kind === "epoch" ? `e${t.e.tx}` : `r${t.r.tx}`);
// v7: the proof is checked with the begin transaction's calldata (proveTx), not the last queries transaction's
const targetTx = (t: Target) => (t.kind === "epoch" ? t.e.proveTx : t.r.tx);
const verifierOf = (t: Target): VerifierInfo => (t.kind === "epoch" ? t.e.verifier : VERIFIERS.find((v) => v.version === t.r.version)!);

interface Rebuild {
  words: number;
  stageTxs: { hash: string; block: number; words: number }[];
  ms: number;
  /** Where the stage calldata, pins and keys were read: the recording shipped with the page, or the chain now. */
  from: "recording" | "chain";
}
type StepState = { state: "idle" | "checking" | "ok" | "bad" | "skipped"; detail?: string; ms?: number; done?: number; total?: number };

interface Run {
  id: number;
  flipped?: string; // where the byte was flipped
  auto?: boolean; // started on load, not by a click
  rebuild?: Rebuild;
  rebuildError?: string;
  /** While the case is being read: what, from where. */
  reading?: string;
  steps: Partial<Record<CheckId, StepState>>;
  outcome?: Outcome;
}

/** How long a live rebuild may take before the page gives up and says so (the public RPC rate-limits). */
const LIVE_REBUILD_MS = 120_000;
/** How long the checks may run in the worker (they take well under a second for every proof so far). */
const CHECKS_MS = 60_000;

function withTimeout<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(why)), ms); })]).finally(() => clearTimeout(timer));
}

/**
 * The proof's case, from the recording shipped with the page first (stark/chain/<prove tx>.json: the stage calldata,
 * the verifier's pins, the keys and the debtors' signatures as read from the chain by `npm run snapshot:proofs`), so
 * the check starts within a second or two; from the chain itself when this build has no such recording (or when asked),
 * with progress, and a clear message instead of an endless wait if the node does not answer in time.
 */
async function buildCase(t: Target, live: boolean, onStage: (s: CaseStage, from: Rebuild["from"]) => void): Promise<{ c: ProofCase; rebuild: Rebuild }> {
  const v = verifierOf(t);
  if (!live) {
    try {
      const r = await proofCase(targetTx(t), v, pqcKey, "recorded", (s) => onStage(s, "recording"));
      return { c: r.c, rebuild: { ...r.rebuild, from: "recording" } };
    } catch (e) {
      if (dataSource() === "snapshot") throw e;
      // not in this build's recording: read it from the chain
    }
  }
  const r = await withTimeout(
    proofCase(targetTx(t), v, pqcKey, "auto", (s) => onStage(s, "chain")),
    LIVE_REBUILD_MS,
    `the chain did not answer within ${LIVE_REBUILD_MS / 1000} s (the public RPC rate-limits reads); try again in a minute, or run python3 tools/stark_verify.py --all`,
  );
  return { c: r.c, rebuild: { ...r.rebuild, from: "chain" } };
}

function runInWorker(c: ProofCase, onEvent: (e: CheckEvent) => void): Promise<Outcome> {
  let w: Worker | undefined;
  const p = new Promise<Outcome>((resolve, reject) => {
    w = new Worker(new URL("../stark-worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (m: MessageEvent<WorkerMessage>) => {
      if (m.data.type === "event") onEvent(m.data.event);
      else {
        w!.terminate();
        if (m.data.type === "done") resolve(m.data.outcome);
        else reject(new Error(m.data.message));
      }
    };
    w.onerror = (e) => {
      w!.terminate();
      reject(new Error(e.message || "the verifier's worker failed"));
    };
    w.postMessage(c);
  });
  return withTimeout(p, CHECKS_MS, `the checks did not finish within ${CHECKS_MS / 1000} s in this browser; stopped`).catch((e) => {
    w?.terminate();
    throw e;
  });
}

function Verifier({ target, autoRun }: { target: Target; autoRun?: boolean }) {
  const [run, setRun] = useState<Run>();
  const [busy, setBusy] = useState(false);
  const [flip, setFlip] = useState<FlipTarget>("random");
  const cache = useRef(new Map<string, Promise<{ c: ProofCase; rebuild: Rebuild }>>());
  const seq = useRef(0);
  const zone = useRef<HTMLDivElement>(null);
  const v = verifierOf(target);
  const steps = useMemo(() => checksFor(v.version), [v.version]);
  const expectRefusal = target.kind === "refusal";
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => setRun(undefined), [target]);

  const go = useCallback(async (flipTarget?: FlipTarget, auto = false, live = false) => {
    const id = ++seq.current;
    setBusy(true);
    setRun({ id, auto, steps: {}, reading: live ? "reading the stage transactions from the chain…" : "loading the proof's recording shipped with this page…" });
    const key = `${targetKey(target)}${live ? ":live" : ""}`;
    const onStage = (st: CaseStage, from: Rebuild["from"]) => {
      if (seq.current !== id) return;
      const where = from === "recording" ? "from the recording" : "from the chain";
      const reading = st.stage === "staging"
        ? `stage transaction ${st.done} of ${st.total} ${where}…`
        : st.stage === "keys" ? `the verifier's pins and the registered ML-DSA-87 keys ${where}…` : `the debtors' attested signatures ${where}…`;
      setRun((p) => (p && p.id === id ? { ...p, reading } : p));
    };
    try {
      if (live) cache.current.delete(key);
      if (!cache.current.has(key)) {
        const p = buildCase(target, live, onStage);
        p.catch(() => cache.current.delete(key));
        cache.current.set(key, p);
      }
      const { c, rebuild } = await cache.current.get(key)!;
      let use = c, flipped: string | undefined;
      if (flipTarget) ({ case: use, where: flipped } = flipOneByte(c, flipTarget));
      const first = steps[0].id;
      setRun({ id, auto, rebuild, flipped, steps: { [first]: { state: "checking" } } });
      const order = steps.map((s) => s.id);
      const outcome = await runInWorker(use, (e) => {
        if (seq.current !== id) return;
        setRun((p) => {
          if (!p || p.id !== id) return p;
          const s = { ...p.steps };
          if (e.kind === "progress") {
            s[e.id] = { ...(s[e.id] ?? { state: "checking" }), state: "checking", done: e.done, total: e.total };
            s.fri = { ...(s.fri ?? { state: "checking" }), state: "checking", done: e.done, total: e.total };
          } else {
            s[e.id] = e.kind === "pass" ? { ...s[e.id], state: "ok", detail: e.detail, ms: e.ms } : { ...s[e.id], state: "bad", detail: e.reason, ms: e.ms };
            const next = order[order.indexOf(e.id) + 1];
            if (e.kind === "pass" && next && !s[next]) s[next] = { state: "checking" };
            if (e.kind === "fail") for (const o of order.slice(order.indexOf(e.id) + 1)) s[o] = { state: "skipped" };
          }
          return { ...p, steps: s };
        });
      });
      if (seq.current === id) setRun((p) => (p && p.id === id ? { ...p, outcome } : p));
    } catch (e) {
      if (seq.current === id) setRun({ id, steps: {}, rebuildError: (e as Error).message });
    } finally {
      if (seq.current === id) setBusy(false);
    }
  }, [target, steps]);

  const auto = useRef(autoRun);
  useEffect(() => {
    if (!auto.current) return;
    auto.current = false;
    void go(undefined, true);
  }, [go]);

  const out = run?.outcome;
  const startedOnLoad = run?.auto;
  useEffect(() => {
    // The stamp in full once the verdict lands; after a run started on load, only if it is half in view.
    if (out) requestAnimationFrame(() => reveal(zone.current, !reduced, startedOnLoad));
  }, [out, reduced, startedOnLoad]);

  const title = target.kind === "epoch" ? `Epoch ${target.e.epoch}'s netting proof` : `The proof ProofProbe${target.r.version >= 2 ? `V${target.r.version}` : ""} saw refused (${target.r.error})`;
  const passed = out ? steps.filter((s) => run?.steps[s.id]?.state === "ok").length : 0;
  const failedLabel = out?.failedAt ? CHECKS.find((c) => c.id === out.failedAt)?.label : undefined;
  const where = dataSource() === "snapshot" ? "from the recorded chain responses shipped with this page" : "from qorechain-diana, live";
  const recording = useStamp();
  const atBlock = recording?.block ? ` (block ${recording.block.toLocaleString("en-US")})` : "";
  const rebuiltLabel = run?.rebuild?.from === "chain" ? "Rebuilt from the chain now" : `Rebuilt from the recording of the chain's transactions${atBlock}`;
  const flips = flipsFor(v.version);

  let stamp: { cls: string; top: string; big: string; count: string } | undefined;
  if (out?.ok) stamp = { cls: "verified", top: `NettingVerifier${v.version >= 2 ? `V${v.version}` : ""} · Stark252`, big: "Verified", count: `${passed} / ${steps.length} checks` };
  else if (out && !run?.flipped && expectRefusal) stamp = { cls: "refused", top: "as the chain refused it", big: "Refused", count: failedLabel ?? "" };
  else if (out) stamp = { cls: "refused", top: run?.flipped ? "one byte flipped" : "not the chain's verdict", big: "Refused", count: failedLabel ? `at ${failedLabel}` : "" };

  return (
    <div className="stamp-card pf-verifier" id="verify">
      <div className="stamp-body">
        <div className="stamp-head">
          <p className="kicker">Verify this proof in your browser · {v.queries} queries · {v.grindingBits}-bit proof of work</p>
          <p className="stamp-title">{title}</p>
          <p className="muted pf-sub">
            Rebuilt {where} from the calldata of its <code>stage</code> transactions (first from the recording of those reads
            shipped with this page, so it starts at once), then checked by core's TypeScript verifier
            (<code>core/src/stark</code>) in a Web Worker, in the order NettingVerifier{v.version >= 2 ? `V${v.version}` : ""} checks it.
          </p>
          {run?.flipped && (
            <p className="stamp-diff">
              <span className="now">Flipped:</span> {run.flipped}
            </p>
          )}
        </div>
        <ol className="stamp-checks pf-checks" aria-live="polite">
          <li className={`sc ${run?.rebuild ? "ok" : run?.rebuildError ? "bad" : run ? "checking" : "idle"}`}>
            <span className="sc-mark" aria-hidden="true" />
            <span className="sc-label">{rebuiltLabel}</span>
            <span className="sc-why">
              {run?.rebuild
                ? `${run.rebuild.words.toLocaleString("en-US")} words (${(run.rebuild.words * 32).toLocaleString("en-US")} bytes) from ${run.rebuild.stageTxs.length} stage transactions, ProofStaged lengths chaining 0 → ${run.rebuild.words.toLocaleString("en-US")}, ${run.rebuild.from === "recording" ? `read from the recording of the chain's transactions shipped with this page${atBlock}${dataSource() !== "snapshot" ? "; “Rebuild from the chain now” reads them live" : ""}` : "read from the chain now"} · ${ms(run.rebuild.ms)}`
                : run?.rebuildError ? `Stopped: ${run.rebuildError}` : run?.reading ?? "the words the verifier read back, decoded from each stage(id, words) call before the prove transaction"}
            </span>
          </li>
          {steps.map((s) => {
            const st = run?.steps[s.id];
            const state = st?.state ?? "idle";
            const progress = st?.total && state === "checking" ? ` · query ${st.done} of ${st.total}` : "";
            return (
              <li key={s.id} className={`sc ${state === "skipped" ? "idle pf-skipped" : state}`}>
                <span className="sc-mark" aria-hidden="true" />
                <span className="sc-label">
                  {s.label}
                  {state === "bad" && <span className="caught">caught</span>}
                </span>
                <span className="sc-why">
                  {state === "ok" || state === "bad" ? (
                    <>
                      {st?.detail}
                      {st?.ms ? <span className="pf-ms"> · {ms(st.ms)}</span> : null}
                    </>
                  ) : state === "skipped" ? (
                    "not reached: the chain stops at the first failed check"
                  ) : (
                    <>
                      {whyOf(s, v.version)}
                      {progress}
                    </>
                  )}
                </span>
                {st?.total && (state === "checking" || state === "ok") ? (
                  <span className="pf-bar" aria-hidden="true">
                    <span style={{ width: `${((state === "ok" ? st.total : st.done ?? 0) / st.total) * 100}%` }} />
                  </span>
                ) : null}
                <span className="sr-only">{state === "ok" ? "passed" : state === "bad" ? "failed" : state === "checking" ? "checking" : ""}</span>
              </li>
            );
          })}
        </ol>
        <div className="stamp-actions">
          <div className="pf-actions">
            <button type="button" onClick={() => void go()} disabled={busy}>
              {busy && !run?.flipped ? "Verifying…" : run ? "Verify the proof again" : "Verify this proof in your browser"}
            </button>
            {dataSource() !== "snapshot" && (
              <button type="button" className="ghost" onClick={() => void go(undefined, false, true)} disabled={busy} title={`Reads every stage transaction, pin and key from qorechain-diana now (stops after ${LIVE_REBUILD_MS / 1000} s if the node does not answer)`}>
                Rebuild from the chain now
              </button>
            )}
            <span className="pf-flip">
              <button type="button" className="ghost pf-flip-btn" onClick={() => void go(flip)} disabled={busy}>
                Flip one byte
              </button>
              <label className="sr-only" htmlFor="pf-flip-where">Where to flip it</label>
              <select id="pf-flip-where" value={flip} onChange={(e) => setFlip(e.target.value as FlipTarget)} disabled={busy}>
                {flips.map((f) => (
                  <option key={f.id} value={f.id}>
                    in {f.label}
                  </option>
                ))}
              </select>
            </span>
          </div>
        </div>
      </div>
      <div className="stamp-zone" aria-live="polite" ref={zone}>
        {stamp ? (
          <div key={`${run!.id}`} className={`stamp ${stamp.cls}`} role="img" aria-label={`${stamp.big}, ${stamp.count}`}>
            <span className="stamp-ring">
              <span className="stamp-top">{stamp.top}</span>
              <strong>{stamp.big}</strong>
              <span className="stamp-count">{stamp.count}</span>
              <span className="stamp-bottom">{out ? `${ms(out.ms)} in this browser` : ""}</span>
            </span>
          </div>
        ) : (
          <div className={`stamp-wait ${busy ? "running" : ""}`} aria-hidden="true">
            <span>{busy ? "checking" : "not yet checked"}</span>
          </div>
        )}
        {out?.ok && target.kind === "epoch" && (
          <div className="pf-same">
            <strong>✓ the same proof the chain accepted</strong>
            <span className="muted">
              NettingProven, block {target.e.block.toLocaleString("en-US")}, {target.e.split ? splitLine(target.e.split) : `${gas(target.e.gasUsed)} gas`}
            </span>
            <EvmTx hash={target.e.tx} />
          </div>
        )}
        {out && !out.ok && (
          <div className="pf-same bad">
            <strong>{run?.flipped ? `✕ caught at: ${failedLabel}` : `✕ ${out.reason}`}</strong>
            {run?.flipped ? <span className="muted">{out.reason}</span> : target.kind === "refusal" && <span className="muted">On chain: ProveRefused({target.r.error}), block {target.r.block.toLocaleString("en-US")}</span>}
            {target.kind === "refusal" && !run?.flipped && <EvmTx hash={target.r.tx} />}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the list

function Members({ e }: { e: ProvenEpoch }) {
  // cosign2 for NettingVerifierV2's four slots, cosign3 for V3 to V5's eight, cosign6 for V6 (deployments `starkParams.members`)
  const form = cosignFormOf(e.verifier.version);
  return (
    <ul className="pf-members">
      {e.members.map((m, i) => (
        <li key={m}>
          <span>{who(m)}</span>
          <span className={`amount ${e.nets[i] < 0n ? "neg" : ""}`}>
            {e.nets[i] > 0n ? "+" : ""}
            {qor(e.nets[i])}
          </span>
          {form && e.call.memberSigs[i]?.length ? (
            <span className="pf-cosign" title={`${form}: ${e.call.memberSigs[i].length.toLocaleString("en-US")}-byte ML-DSA-87 signature in the ${e.call.via === "begin" || e.call.via === "beginFrom" ? "begin" : "proveStaged"} calldata`}>
              {form} ✓
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function EpochRow({ e, refusals, onVerify, selected, outsider }: { e: ProvenEpoch; refusals: Recorded[]; onVerify: () => void; selected: boolean; outsider?: Replay }) {
  const { conf, why } = confidentiality(e.epoch, outsider);
  const before = refusals.filter((r) => r.beside === e.epoch);
  return (
    <li className={`pf-epoch ${selected ? "on" : ""}`}>
      <div className="pf-epoch-head">
        <span className="batch-num">Epoch {e.epoch}</span>
        <span className={`pf-badge ${conf ? "seal" : conf === false ? "open" : ""}`} title={why}>
          {conf ? "confidential" : conf === false ? "demo" : "not recorded"}
          <span className="sr-only"> ({why})</span>
        </span>
        <span className="pf-badge ghost">v{e.verifier.version} · {e.verifier.queries} q · {e.verifier.grindingBits} bits</span>
        <span className="muted pf-count">{e.count} obligations</span>
        <button type="button" className={selected ? "" : "ghost"} onClick={onVerify}>
          {selected ? "In the verifier" : "Verify here"}
        </button>
      </div>
      <div className="pf-epoch-body">
        <Members e={e} />
        <dl className="pf-facts">
          <div>
            <dt>{e.commitment1 !== undefined ? "C0" : "C"}</dt>
            <dd><Hash value={`0x${e.commitment.toString(16).padStart(64, "0")}`} /></dd>
          </div>
          {e.commitment1 !== undefined && (
            <div>
              <dt>C1</dt>
              <dd><Hash value={`0x${e.commitment1.toString(16).padStart(64, "0")}`} /></dd>
            </div>
          )}
          {e.verifier.version >= 6 && (
            <div>
              <dt>Debtors</dt>
              <dd>
                not revealed: each member co-signed its own salted debt-set root R<sub>m</sub>
                {e.call.roots?.length ? ` (${e.call.roots.length / 2} roots in the calldata)` : ""}; the proof shows no obligation's debtor and no per-member count (the inbox still shows who posted each sealed obligation, so who owes and how many)
              </dd>
            </div>
          )}
          <div>
            <dt>Proven</dt>
            <dd>
              block {e.block.toLocaleString("en-US")} · {e.split ? splitLine(e.split) : `${gas(e.gasUsed)} gas`} <EvmTx hash={e.tx} />
              {e.split && e.split.txs.slice(0, -1).map((x) => <EvmTx key={x.tx} hash={x.tx} label={x.what} />)}
            </dd>
          </div>
          {before.map((r) => (
            <div key={r.tx}>
              <dt className="bad">Refused before</dt>
              <dd>
                {r.court}: {r.what} → <strong>{r.error}</strong>
                {r.receipt && ` (receipt: ${r.receipt.ok ? "succeeded" : "reverted"}, ${gas(r.receipt.gasUsed)} gas)`} <EvmTx hash={r.tx} />
              </dd>
            </div>
          ))}
          {e.locks.length > 0 && (
            <div>
              <dt className="ok">Locked after</dt>
              <dd>
                {e.locks.map((l) => (
                  <span key={l.tx} className="pf-lock">
                    {l.court} · payment {l.index} · {who(l.debtor)} <EvmTx hash={l.tx} />
                  </span>
                ))}
              </dd>
            </div>
          )}
        </dl>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- composition (epoch 19)

function Composition({ e19, onVerify }: { e19?: ProvenEpoch; onVerify: () => void }) {
  const { outsider } = useChain();
  const p = PROVED.find((x) => x.epoch === 19)!;
  const [row, setRow] = useState<{ busy?: boolean; error?: string; verdict?: BrowserStarkVerdict; bytes?: number; cycles?: number }>({});
  const run = async () => {
    if (!outsider) return;
    setRow({ busy: true });
    try {
      const b = await fetchBundle(p.file);
      const verdict = await verifyInBrowser(b, outsider.epochs, pqcKey);
      setRow({ verdict, bytes: b.stats.receiptBytes, cycles: b.stats.totalCycles });
    } catch (err) {
      setRow({ error: (err as Error).message });
    }
  };
  const v = row.verdict;
  const chainC = e19 ? `0x${e19.commitment.toString(16).padStart(64, "0")}` : undefined;
  const receiptC = v?.commitment ? `0x${v.commitment}` : undefined;
  const same = chainC && receiptC ? chainC.toLowerCase() === receiptC.toLowerCase() : undefined;
  return (
    <div className="pf-compose">
      <div className="pf-col">
        <p className="kicker">Off chain · RISC Zero receipt (WASM)</p>
        <h3>C commits to the signed obligations</h3>
        <p className="muted">
          A succinct STARK receipt of the guest named by the operator's signature: C is the Poseidon commitment of well-formed
          obligations of the epoch's opening whose SHA-256 leaves fold to the statement's obligationsHash.
        </p>
        <button type="button" onClick={() => void run()} disabled={row.busy || !outsider}>
          {row.busy ? "Verifying…" : v ? "Verify the receipt again" : "Verify the receipt here"}
        </button>
        {row.error && <span className="check bad">{row.error}</span>}
        {v && (
          <div className="pf-col-checks">
            <Check ok={v.stark} yes={`receipt valid (WASM, ${ms(v.verifyMs)})`} no={`receipt refused: ${v.starkError ?? ""}`} />
            {Object.entries(v.journal.checks).map(([k, ok]) => (
              <Check key={k} ok={ok} yes={k} no={`${k}: no`} />
            ))}
            <span className="muted">
              image <Hash value={v.imageId} /> · {row.bytes?.toLocaleString("en-US")} bytes · {row.cycles?.toLocaleString("en-US")} cycles
            </span>
          </div>
        )}
        <p className="pf-c">
          <span className="muted">C in the journal</span> {receiptC ? <code className="pf-c-val">{receiptC}</code> : <span className="muted">verify the receipt to read it</span>}
        </p>
      </div>
      <div className={`pf-eq ${same === true ? "ok" : same === false ? "bad" : ""}`} aria-live="polite">
        <span>{same === true ? "=" : same === false ? "≠" : "?"}</span>
        <small>{same === true ? "the same C" : same === false ? "different C" : "same C?"}</small>
      </div>
      <div className="pf-col">
        <p className="kicker">On chain · NettingVerifier v1</p>
        <h3>The netting of what C commits to is the plan</h3>
        <p className="muted">
          The custom-AIR STARK verified in Solidity: at most 16 obligations committed to by C, each between two listed members,
          net to the statement's payment plan. Rebuilt from calldata and re-verified in the verifier above.
        </p>
        <button type="button" className="ghost" onClick={onVerify} disabled={!e19}>
          Verify epoch 19's on-chain proof
        </button>
        {e19 && (
          <p className="muted pf-col-checks">
            NettingProven block {e19.block.toLocaleString("en-US")}, {gas(e19.gasUsed)} gas <EvmTx hash={e19.tx} />
          </p>
        )}
        <p className="pf-c">
          <span className="muted">C in NettingProven</span> {chainC ? <code className="pf-c-val">{chainC}</code> : <span className="muted">reading…</span>}
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- page

const verifierName = (version: number) => DEPLOYED_VERIFIERS.find((v) => v.version === version)?.name ?? `NettingVerifier v${version}`;

/** The proofs of `scope`: the live verifier's on the Proofs page, the earlier verifiers' on the History page. */
export function Proofs({ scope = "live" }: { scope?: Scope }) {
  const { data, error, reload, freshness } = useProofs(scope);
  const { outsider } = useChain();
  // Coverage as of the recording's stamp (public/summary.json), so no figure on the page is later than the recording.
  const [summary, setSummary] = useState<Summary>();
  useEffect(() => {
    let alive = true;
    void readSummary().then((s) => alive && setSummary(s));
    return () => {
      alive = false;
    };
  }, []);
  const coverage = summary
    ? { when: stampLine(summary), proven: summary.strip.proven, total: summary.epochs }
    : { when: `last counted from the chain, ${numbers.chain.at}`, proven: numbers.chain.netting.epochs as number[], total: numbers.chain.epochs.total };
  const deepEpoch = Number(routeParam(window.location.hash, "epoch"));
  const deepVerify = routeParam(window.location.hash, "verify") === "1";
  const [target, setTarget] = useState<Target>();
  // The target picked on load (the latest proven epoch, or the one the link names) is verified right away.
  const [autoKey, setAutoKey] = useState<string>();
  const latest = useMemo(() => (data?.epochs.length ? data.epochs.reduce((a, b) => (b.block > a.block ? b : a)) : undefined), [data]);
  // The latest epoch picked from the recording moves on to the live latest when the chain has a newer one, unless the
  // reader picked a proof or the link named one.
  const autoPicked = useRef(false);
  useEffect(() => {
    if (!data || !target || !autoPicked.current || !latest || target.kind !== "epoch" || latest.block <= target.e.block) return;
    const t: Target = { kind: "epoch", e: latest };
    setTarget(t);
    setAutoKey(targetKey(t));
  }, [data, target, latest]);
  useEffect(() => {
    if (!data || target) return;
    const deep = data.epochs.find((e) => e.epoch === deepEpoch);
    // A link to an epoch an earlier verifier proved (#/proofs?epoch=19) goes on to the History page.
    if (scope === "live" && !deep && Number.isInteger(deepEpoch) && (numbers.chain.netting.epochs as number[]).includes(deepEpoch)) {
      window.location.hash = `/history?epoch=${deepEpoch}${deepVerify ? "&verify=1" : ""}`;
      return;
    }
    const e = deep ?? (scope === "live" ? latest : undefined);
    if (!e) return;
    const t: Target = { kind: "epoch", e };
    setTarget(t);
    if (scope === "live" ? !deep || deepVerify : deepVerify) setAutoKey(targetKey(t));
    autoPicked.current = scope === "live" && !deep;
  }, [data, target, latest, deepEpoch, deepVerify, scope]);
  const pick = (t: Target) => {
    autoPicked.current = false;
    setTarget(t);
    requestAnimationFrame(() => document.getElementById("verify")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };
  const e19 = data?.epochs.find((e) => e.epoch === 19);
  const byVerifier = DEPLOYED_VERIFIERS.map((v) => ({ name: v.name, n: data?.epochs.filter((e) => e.verifier.version === v.version).length ?? 0 })).filter((x) => x.n > 0);

  return (
    <>
      {scope === "live" ? (
        <header className="page-head">
          <p className="kicker seal">Post-quantum · hash-based · no trusted setup</p>
          <h1>The netting is proven on chain, and you can check it here</h1>
          <p className="lede">
            For each epoch the live court settles, confidential ones included, the operator proves with a STARK that the
            published payment plan is exactly the netting of the epoch's obligations, without revealing their amounts, creditors or
            memos{LIVE_HIDES_DEBTORS ? (
              <>
                {" "}or debtors: from epoch {DEBTORS_HIDDEN_FROM} no obligation's debtor is a public input and no per-member count
                is revealed{DEBTORS_PUBLIC.from !== undefined && DEBTORS_PUBLIC.until !== undefined ? ` (epochs ${DEBTORS_PUBLIC.from}–${DEBTORS_PUBLIC.until} published each debtor and its leaf L)` : ""}.{" "}
              </>
            ) : (
              <> (since epoch {DEBTORS_PUBLIC.from ?? 43} each obligation's debtor and its hiding leaf L are public inputs, so the chain can check the debtor's signature).{" "}</>
            )}
            {LIVE_VERIFIER?.name ?? "The NettingVerifier"} verifies it in Solidity on QoreChain's EVM lane, with Keccak-256
            and ML-DSA-87 only, together with every member's co-signature over the commitment C
            {LIVE_HIDES_DEBTORS ? " and every member's salted debt-set root (one cosign6 per member, its root computed from its own obligations as debtor)" : " and each obligation's debtor signature over its leaf"},
            under the key MemberKeys assigns for the epoch; court {LIVE_COURT.name} refuses to lock a payment until it has. This
            page reads those proofs back from the chain and runs the same checks in your browser.
          </p>
          <p className="muted pf-limits">
            So what the chain proves is: the netting of the obligations every member attested to,{" "}
            {LIVE_HIDES_DEBTORS ? "each in its debtor's co-signed debt set," : "each signed by its debtor,"} is correct. It does not show inclusion (that these are all of the epoch's obligations): each debtor posts its own, and
            members co-sign only a statement that includes every obligation they sent or received. Coverage ({coverage.when}):{" "}
            {new Set(coverage.proven).size} of {coverage.total} epochs proven ({notProvenLine(coverage.proven)}); the proofs of the earlier
            verifiers are on the <a href="#/history">History</a> page. Security of {LIVE_VERIFIER?.name ?? "the live verifier"}: about {LIVE_SECURITY.classical} bits against a
            classical computer, about {LIVE_SECURITY.quantum} bits against a quantum computer (a heuristic, not a proven bound).{" "}
            <a href={LIVE_SECURITY.href} target="_blank" rel="noreferrer">
              Derivation
            </a>
            {" · "}
            <a href={evidenceUrl("stark-onchain.md")} target="_blank" rel="noreferrer">
              Evidence and limits
            </a>
          </p>
        </header>
      ) : (
        <header className="page-head">
          <h2>The earlier netting verifiers</h2>
          <p className="lede">
            Every epoch proven before the live verifier, by {EARLIER_VERIFIERS.map((v) => verifierName(v.version)).join(", ")}, read
            back from their NettingProven events; any of them can be re-verified here. Also: epoch 19's RISC Zero receipt next to
            its on-chain proof, the malicious proofs the ProofProbes saw refused, and the earlier courts' refusals of an
            unproven plan.
          </p>
        </header>
      )}

      <FreshnessBadge f={freshness} error={error} />
      {error && !data && <ErrorNote message={error} onRetry={() => void reload()} />}

      <Section title="Verify this proof in your browser" id="verifier">
        {target ? (
          <Verifier key={targetKey(target)} target={target} autoRun={autoKey === targetKey(target)} />
        ) : (
          <div className="stamp-card pf-verifier pf-wait" role="status">
            <p className="muted">
              <span className="spinner" aria-hidden="true" />{" "}
              {scope === "live"
                ? `Reading ${LIVE_VERIFIER?.name ?? "the live verifier"}'s NettingProven events from qorechain-diana…`
                : deepVerify || Number.isInteger(deepEpoch) ? `Reading the earlier verifiers' NettingProven events from qorechain-diana…` : "Pick an epoch below to re-verify its proof here."}
            </p>
          </div>
        )}
      </Section>

      <Section
        title={
          scope === "live"
            ? data ? `${data.epochs.length} epochs proven by ${LIVE_VERIFIER?.name ?? "the live verifier"}` : `Every epoch ${LIVE_VERIFIER?.name ?? "the live verifier"} proved`
            : data ? `${data.epochs.length} epochs proven by the earlier verifiers` : "Every epoch the earlier verifiers proved"
        }
        id="epochs"
        aside={data && <span className="muted">{scope === "live" ? `read by court ${LIVE_COURT.name}` : byVerifier.map((x) => `${x.n} by ${x.name}`).join(" · ")} · read from NettingProven events</span>}
      >
        {data ? (
          <ol className="pf-epochs">
            {[...data.epochs].reverse().map((e) => (
              <EpochRow key={e.tx} e={e} outsider={outsider} refusals={data.courts} selected={target?.kind === "epoch" && target.e.tx === e.tx} onVerify={() => pick({ kind: "epoch", e })} />
            ))}
          </ol>
        ) : (
          !error && <p className="muted"><span className="spinner" aria-hidden="true" /> Reading the chain in windows of 10,000 blocks…</p>
        )}
      </Section>

      {scope === "history" && (
        <Section title="The composition: epoch 19, two STARKs, one commitment" id="composition">
          <Composition e19={e19} onVerify={() => e19 && pick({ kind: "epoch", e: e19 })} />
        </Section>
      )}

      <Section title="The refusals" id="refusals">
        <div className="pf-refusals">
          {scope === "history" && <div>
            <h3>The STARK refuses a malicious proof, on chain</h3>
            <p className="muted">
              ProofProbe calls proveStaged in a try/catch and records the revert selector in a successful transaction (a reverted
              one keeps no revert data). The malicious prover moved 1 uqor between two members' nets, kept every Merkle root,
              FRI layer and the proof of work consistent, and the operator and all three members signed: the STARK alone refuses it.
            </p>
            <ul className="pf-reflist">
              {data?.probes.map((r) => (
                <li key={r.tx}>
                  <span className="pf-badge seal">{r.error}</span>
                  <span>
                    {r.epoch === 1_000_000 ? "Malicious prover, drill epoch 1,000,000" : `Epoch ${r.epoch}, one word of the proof changed`} · ProofProbe{r.version >= 2 ? `V${r.version}` : ""} · block {r.block.toLocaleString("en-US")}
                    {r.gasBefore !== undefined && ` · ${gas(r.gasBefore)} gas passed to the verifier`}
                  </span>
                  <EvmTx hash={r.tx} />
                  <button type="button" className={target?.kind === "refusal" && target.r.tx === r.tx ? "" : "ghost"} onClick={() => pick({ kind: "refusal", r })}>
                    Verify it here too
                  </button>
                </li>
              ))}
              {!data && <li className="muted">Reading ProveRefused events…</li>}
            </ul>
          </div>}
          <div>
            <h3>{scope === "live" ? `${LIVE_VERIFIER?.name ?? "The verifier"} and court ${LIVE_COURT.name} refuse, on chain` : "The court refuses an unproven plan"}</h3>
            <p className="muted">
              {scope === "live" ? `Court ${LIVE_COURT.name}` : PROOF_COURTS} revert{scope === "live" ? "s" : ""} <code>lock</code> and <code>claim</code> with
              NettingNotProven(H(statement)) until the verifier has proven that statement; the same lock goes through after the
              proof (see each epoch above).{" "}
              {scope === "live" && (LIVE_HIDES_DEBTORS
                ? `${LIVE_VERIFIER?.name ?? "The verifier"} refuses a missing or forged cosign6 (a debt-set root changed after co-signing included), and a key MemberKeys no longer assigns; with every member co-signing two swapped roots, its STARK refuses the proof. `
                : `${LIVE_VERIFIER?.name ?? "The verifier"} refuses a forged or missing debtor signature, and a key MemberKeys no longer assigns. `)}
              {scope === "history" && V5_REFUSALS.length > 0 && `${V5?.name ?? "NettingVerifierV5"} refused a forged or missing debtor signature, and a key MemberKeys no longer assigned. `}
              {scope === "history" && LIVE_VERIFIER?.version !== 6 && V6_REFUSALS.length > 0 && `${V6?.name ?? "NettingVerifierV6"}'s STARK refused two swapped debt-set roots that every member had co-signed. `}
              {scope === "live" && (LIVE_VERIFIER?.version ?? 0) >= 7 && "It verifies over several transactions (begin, then the queries in order): a flipped proof word is refused by the queries transaction that reads it, and the session cannot move past it. "}
              Their receipts are read back from the chain. A reverted receipt carries no revert data, so the error shown for a
              refused lock is what an <code>eth_call</code> replay of the same call at the block before returns
              (<code>npm run proof:check</code> replays each;{" "}
              <a href={`${evidenceUrl("stark-onchain.md")}#replaying-a-refused-lock`} target="_blank" rel="noreferrer">the command</a>).
            </p>
            <ul className="pf-reflist">
              {data?.courts.map((r) => (
                <li key={r.tx}>
                  <span className="pf-badge seal">{r.error}</span>
                  <span>
                    {r.court}: {r.what}
                    {r.receipt && ` · ${r.receipt.ok ? "succeeded" : "reverted"}, ${gas(r.receipt.gasUsed)} gas, block ${r.receipt.block.toLocaleString("en-US")}`}
                  </span>
                  <EvmTx hash={r.tx} />
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="muted pf-cast">
          EVM transactions open in no public explorer: <code>{castHint("<hash>")}</code> (Foundry), or the copy buttons next to
          each hash.
        </p>
      </Section>
    </>
  );
}

/**
 * The live verifier's latest proof, re-verified in this browser: for the Verify page. The listing and the proof come
 * from the recording shipped with the page (stark/chain/), so the check finishes in a second or two; the Proofs page
 * also re-reads them from the chain.
 */
export function LatestProofCheck() {
  const [target, setTarget] = useState<Target>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let gone = false;
    readProvenEpochs("recorded", LIVE_VERIFIERS)
      .then((es) => {
        if (gone) return;
        const e = es[es.length - 1];
        if (e) setTarget({ kind: "epoch", e });
        else setError("This build's recording holds no proof of the live verifier.");
      })
      .catch((e) => !gone && setError(`The proof recording could not be read: ${(e as Error).message}`));
    return () => {
      gone = true;
    };
  }, []);
  if (error) return <ErrorNote message={error} />;
  if (!target) return <p className="muted">Loading the latest proof's recording…</p>;
  return <Verifier key={targetKey(target)} target={target} autoRun />;
}

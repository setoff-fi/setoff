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
  VERIFIERS, debtorSignatures, listedMembers, provenAtOf, readProbeRefusals, readProvenEpochs, rebuildProof, receiptSummary, storedKey, verifierPins,
  type ProbeRefusal, type ProvenEpoch, type VerifierInfo,
} from "../stark-chain.ts";
import { CHECKS, FLIPS, flipOneByte, type CheckEvent, type CheckId, type FlipTarget, type Outcome, type ProofCase } from "../stark-verify.ts";
import { confidentialOf, courtRefusals, type CourtRefusal } from "../stark-facts.ts";
import { DEPLOYED_COURTS, DEPLOYED_VERIFIERS, courtByAddress, cosignFormOf } from "../deployment.ts";
import type { WorkerMessage } from "../stark-worker.ts";
import { Check, ErrorNote, FreshnessBadge, Hash, Section } from "../ui.tsx";
import { DEMO_READER } from "../demo-reader.ts";
import { epochRanges, unproven } from "../landing.ts";
import numbers from "../../../docs/numbers.json";
import type { Replay } from "@setoff/core";
import "./proofs.css";

/** The first verifier that checks every member's co-signature, its court and that court's first epoch (deployments). */
const FIRST_COSIGN = (() => {
  const v = DEPLOYED_VERIFIERS.find((x) => x.cosign && x.court);
  const c = v?.court ? courtByAddress(v.court) : undefined;
  return v && c?.firstEpoch !== undefined ? { verifier: v.name, court: c.name, epoch: c.firstEpoch } : undefined;
})();
/** "Courts v6 to v9": the courts that read a NettingVerifier, oldest to newest. */
const PROOF_COURTS = (() => {
  const gated = DEPLOYED_COURTS.filter((c) => c.nettingVerifier).map((c) => c.name).reverse();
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

function useProofs() {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState<string>();
  const [freshness, setFreshness] = useState<Freshness>();
  const shown = useRef(false);
  const load = useCallback(async () => {
    setError(undefined);
    const read = async (source: Source): Promise<Data> => {
      const [epochs, probes] = [await readProvenEpochs(source), await readProbeRefusals(source)];
      const courts: Recorded[] = [];
      for (const r of courtRefusals()) courts.push({ ...r, receipt: await receiptSummary(r.tx, source) });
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
  }, []);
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
const targetTx = (t: Target) => (t.kind === "epoch" ? t.e.tx : t.r.tx);
const verifierOf = (t: Target): VerifierInfo => (t.kind === "epoch" ? t.e.verifier : VERIFIERS.find((v) => v.version === t.r.version)!);

interface Rebuild {
  words: number;
  stageTxs: { hash: string; block: number; words: number }[];
  ms: number;
}
type StepState = { state: "idle" | "checking" | "ok" | "bad" | "skipped"; detail?: string; ms?: number; done?: number; total?: number };

interface Run {
  id: number;
  flipped?: string; // where the byte was flipped
  auto?: boolean; // started on load, not by a click
  rebuild?: Rebuild;
  rebuildError?: string;
  steps: Partial<Record<CheckId, StepState>>;
  outcome?: Outcome;
}

async function buildCase(t: Target): Promise<{ c: ProofCase; rebuild: Rebuild }> {
  const v = verifierOf(t);
  const t0 = performance.now();
  const r = await rebuildProof(targetTx(t), v);
  const rebuild = { words: r.words.length, stageTxs: r.stageTxs, ms: performance.now() - t0 };
  // v5: keys as MemberKeys assigned them for the statement's epoch when it was proven
  const at = v.version === 5
    ? { epoch: decodeStatement(r.call.statement).epoch, provenAt: await provenAtOf(v, `0x${bytesToHex(sha256(r.call.statement))}`) }
    : undefined;
  const pins = await verifierPins(v, listedMembers(r.call.members), at);
  // a key the registry no longer returns (rotated after the epoch) comes from the verifier's key store
  const keyOf = async (a: string, h?: string) => {
    const k = await pqcKey(qorAddress(hexToBytes(a.replace(/^0x/, ""))));
    if (v.version !== 5 || !h || (k && keccak256(k).toLowerCase() === h.toLowerCase())) return k;
    return (await storedKey(v, h as `0x${string}`)) ?? k;
  };
  const operatorKey = await keyOf(pins.operator, pins.operatorKeyHash);
  const memberKeys = await Promise.all(r.call.members.map((m) => (m.every((b) => b === 0) ? undefined : keyOf(`0x${bytesToHex(m)}`, pins.keyHashOf[`0x${bytesToHex(m)}`]))));
  const debtorSigs = v.version === 5 && pins.signatures ? await debtorSignatures(v, pins.signatures, r.call, BigInt(r.tx.blockNumber), targetTx(t).toLowerCase()) : undefined;
  const c: ProofCase = {
    version: r.call.version, statement: r.call.statement, members: r.call.members, nets: r.call.nets, commitment: r.call.commitment,
    operatorSignature: r.call.operatorSignature, memberSigs: r.call.memberSigs, words: r.words,
    scope: { chainId: pins.chainId, rollupId: pins.rollupId }, imageId: hexToBytes(pins.imageId), court: pins.court, verifier: v.address,
    operatorKey, operatorKeyHash: pins.operatorKeyHash, memberKeys,
    memberKeyHashes: r.call.members.map((m) => pins.keyHashOf[`0x${bytesToHex(m)}`]),
    ...(v.version === 5 ? { leaves: r.call.leaves, debtors: r.call.debtors, debtorSigs } : {}),
  };
  return { c, rebuild };
}

function runInWorker(c: ProofCase, onEvent: (e: CheckEvent) => void): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("../stark-worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (m: MessageEvent<WorkerMessage>) => {
      if (m.data.type === "event") onEvent(m.data.event);
      else {
        w.terminate();
        if (m.data.type === "done") resolve(m.data.outcome);
        else reject(new Error(m.data.message));
      }
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || "the verifier's worker failed"));
    };
    w.postMessage(c);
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
  const steps = CHECKS.filter((c) => (v.version >= 2 || !c.v2only) && (v.version >= 5 || !c.v5only));
  const expectRefusal = target.kind === "refusal";
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => setRun(undefined), [target]);

  const go = useCallback(async (flipTarget?: FlipTarget, auto = false) => {
    const id = ++seq.current;
    setBusy(true);
    setRun({ id, auto, steps: {} });
    const key = targetKey(target);
    try {
      if (!cache.current.has(key)) {
        const p = buildCase(target);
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
  const flips = FLIPS.filter((f) => (v.version >= 2 || !f.v2only) && (v.version >= 5 || !f.v5only));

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
            Rebuilt {where} from the calldata of its <code>stage</code> transactions, then checked by core's TypeScript verifier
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
            <span className="sc-label">Rebuilt from the chain</span>
            <span className="sc-why">
              {run?.rebuild
                ? `${run.rebuild.words.toLocaleString("en-US")} words (${(run.rebuild.words * 32).toLocaleString("en-US")} bytes) from ${run.rebuild.stageTxs.length} stage transactions, ProofStaged lengths chaining 0 → ${run.rebuild.words.toLocaleString("en-US")} · ${ms(run.rebuild.ms)}`
                : run?.rebuildError ?? "the words the verifier read back, decoded from each stage(id, words) call before the prove transaction"}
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
                      {s.why}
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
              NettingProven, block {target.e.block.toLocaleString("en-US")}, {gas(target.e.gasUsed)} gas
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
  // cosign2 for NettingVerifierV2's four slots, cosign3 for V3 and V4's eight (deployments `starkParams.members`)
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
            <span className="pf-cosign" title={`${form}: ${e.call.memberSigs[i].length.toLocaleString("en-US")}-byte ML-DSA-87 signature in the proveStaged calldata`}>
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
            <dt>C</dt>
            <dd><Hash value={`0x${e.commitment.toString(16).padStart(64, "0")}`} /></dd>
          </div>
          <div>
            <dt>Proven</dt>
            <dd>
              block {e.block.toLocaleString("en-US")} · {gas(e.gasUsed)} gas <EvmTx hash={e.tx} />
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

export function Proofs() {
  const { data, error, reload, freshness } = useProofs();
  const { outsider } = useChain();
  const deepEpoch = Number(routeParam(window.location.hash, "epoch"));
  const deepVerify = routeParam(window.location.hash, "verify") === "1";
  const [target, setTarget] = useState<Target>();
  // The target picked on load (the latest proven epoch, or the one the link names) is verified right away.
  const [autoKey, setAutoKey] = useState<string>();
  const latest = useMemo(() => (data?.epochs.length ? data.epochs.reduce((a, b) => (b.block > a.block ? b : a)) : undefined), [data]);
  useEffect(() => {
    if (!data || target) return;
    const deep = data.epochs.find((e) => e.epoch === deepEpoch);
    const e = deep ?? latest;
    if (!e) return;
    const t: Target = { kind: "epoch", e };
    setTarget(t);
    if (!deep || deepVerify) setAutoKey(targetKey(t));
  }, [data, target, latest, deepEpoch, deepVerify]);
  const pick = (t: Target) => {
    setTarget(t);
    requestAnimationFrame(() => document.getElementById("verify")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };
  const e19 = data?.epochs.find((e) => e.epoch === 19);
  // Until the chain answers: the proven epochs docs:numbers last read from it.
  const provenList = data ? data.epochs.map((e) => e.epoch) : numbers.chain.netting.epochs;
  const byVerifier = DEPLOYED_VERIFIERS.map((v) => ({ name: v.name, n: data?.epochs.filter((e) => e.verifier.version === v.version).length ?? 0 })).filter((x) => x.n > 0);

  return (
    <>
      <header className="page-head">
        <p className="kicker seal">Post-quantum · hash-based · no trusted setup</p>
        <h1>The netting is proven on chain, and you can check it here</h1>
        <p className="lede">
          For a proven epoch, confidential ones included, the operator proves with a STARK that the published payment plan
          is exactly the netting of the epoch's obligations, without revealing one of them. A NettingVerifier verifies it in
          Solidity on QoreChain's EVM lane, with Keccak-256 and ML-DSA-87 only, and the courts refuse to lock a payment until
          it has. Not every epoch is proven: {notProvenLine(provenList)}. This page reads every proof back from the chain
          and runs the same checks in your browser.
        </p>
        <p className="muted pf-limits">
          {FIRST_COSIGN ? `Since epoch ${FIRST_COSIGN.epoch} (${FIRST_COSIGN.verifier}, court ${FIRST_COSIGN.court}) every` : "Every"} member also signs C with ML-DSA-87, so what the chain proves is: the
          netting of the obligations every member attested to is correct. Since epoch 43 (NettingVerifierV5, court v10) the
          chain also checks each obligation's debtor ML-DSA-87 signature, over the obligation's leaf the STARK proves,
          under the key MemberKeys assigns for the epoch; before, members checked those. It does not show that the operator
          relayed every obligation it was given. Security of the live verifier, NettingVerifierV5: about 125.5 bits against a classical
          computer (the minimum of 205.1 for the STARK, 128 for Keccak, 125.5 for the commitment C and 125.5 for each
          obligation's leaf, one 251-bit field element each); about 83.6 bits against a quantum computer, a heuristic, not a
          proven bound.{" "}
          <a href={`${REPO}/blob/main/docs/SECURITY.md#nettingverifierv5-the-live-verifier-term-by-term`} target="_blank" rel="noreferrer">
            Derivation
          </a>
          {" · "}
          <a href={evidenceUrl("stark-onchain.md")} target="_blank" rel="noreferrer">
            Evidence and limits
          </a>
        </p>
      </header>

      <FreshnessBadge f={freshness} error={error} />
      {error && !data && <ErrorNote message={error} onRetry={() => void reload()} />}

      <Section title="Verify this proof in your browser" id="verifier">
        {target ? (
          <Verifier key={targetKey(target)} target={target} autoRun={autoKey === targetKey(target)} />
        ) : (
          <div className="stamp-card pf-verifier pf-wait" role="status">
            <p className="muted">
              <span className="spinner" aria-hidden="true" /> Reading the NettingProven events of every NettingVerifier from qorechain-diana…
            </p>
          </div>
        )}
      </Section>

      <Section
        title={data ? `${data.epochs.length} epochs proven on chain` : "Every proven epoch"}
        id="epochs"
        aside={data && <span className="muted">{byVerifier.map((x) => `${x.n} by ${x.name}`).join(" · ")} · read from NettingProven events</span>}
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

      <Section title="The composition: epoch 19, two STARKs, one commitment" id="composition">
        <Composition e19={e19} onVerify={() => e19 && pick({ kind: "epoch", e: e19 })} />
      </Section>

      <Section title="The refusals" id="refusals">
        <div className="pf-refusals">
          <div>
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
          </div>
          <div>
            <h3>The court refuses an unproven plan</h3>
            <p className="muted">
              {PROOF_COURTS} revert <code>lock</code> and <code>claim</code> with NettingNotProven(H(statement)) until the
              verifier has proven that statement; the same lock goes through after the proof (see each epoch above). These
              reverted transactions are the operator's recorded attempts; their receipts are read back from the chain. A
              reverted receipt carries no revert data, so the error shown is what an <code>eth_call</code> replay of the same
              call at the block before returns (<code>npm run proof:check</code> replays each;{" "}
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

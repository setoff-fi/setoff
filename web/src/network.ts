// The whole QoreChain testnet as a public watchtower reads it: every rollup the RDK module lists (any VM), its batches,
// its ML-DSA-87 anchors checked on chain, and every fraud challenge ever sent against it, upheld or refused.
//
// Reads go through the app's transport (net.ts) and two polite queues: the REST at most 3 calls a second, the EVM lane
// at most 2 (anchor checks are eth_calls of AnchorProbe's creation code, see anchorProbe.ts). Verdicts on anchors are
// cached (memory, localStorage, and the recorded network.json), since a given signature over given bytes never changes
// its answer while the creator keeps the same key.
import type { AnchorView } from "@qorechain/rdk";
import { encodeDeployData, type Hex } from "viem";
import { evmAddress } from "@setoff/core";
import dep from "../../deployments/qorechain-diana.json";
import { ANCHOR_PROBE_ABI, ANCHOR_PROBE_BYTECODE } from "./anchorProbe.ts";
import { CHAIN_ID } from "./config.ts";
import { evmRpc, getJson } from "./net.ts";
import { VerdictCache, createLimiter, type Limited } from "./throttle.ts";

// ---------- what the page shows ----------

export type Verdict = "valid" | "invalid" | "unverifiable";

export interface AnchorCheck {
  height: number;
  /** hex, no 0x */
  stateRoot: string;
  verdict?: Verdict; // undefined: not checked yet
  reason?: string;
}

export interface RollupAnchors {
  /** null when the node cannot list them (its reply would pass the 10 MB gRPC cap). */
  count: number | null;
  latestHeight?: number;
  latestMainChainHeight?: number;
  /** The newest anchors, newest first, with their on-chain verdicts. */
  checks: AnchorCheck[];
  note?: string;
}

export interface LatestBatch {
  index: number;
  status: string;
  submittedAt?: number;
  finalizedAt?: number;
  txCount?: number;
}

export interface NetRollup {
  id: string;
  layerId: string;
  creator: string;
  /** execution_vm when set (qledger-v1), else vm_type. */
  vm: string;
  status: string;
  settlement: string;
  proofSystem: string;
  createdHeight: number;
  challengeWindowSec?: number;
  /** Batches submitted so far: the latest batch index + 1 (0 when none). undefined while loading. */
  batches?: number;
  latest?: LatestBatch;
  anchors?: RollupAnchors;
  error?: string;
}

export interface Challenge {
  rollup: string;
  batch: number;
  challenger: string;
  outcome: "upheld" | "refused";
  height: number;
  tx: string;
  time?: string;
  /** upheld: the slashed submitter and amounts (uqor). */
  submitter?: string;
  slashed?: string;
  reward?: string;
  /** refused: the chain's reason. */
  reason?: string;
  ours: boolean;
}

export interface NetworkView {
  recordedAt: string;
  /** The block height when the read started. */
  height: number;
  rollups: NetRollup[];
  challenges: Challenge[];
  /** Refused challenges are found per account: these accounts were scanned, up to `scannedTo`. */
  scanned: string[];
  scannedTo: number;
  /** The challenge reads are done (the view may still be checking anchors). */
  challengesDone: boolean;
}

// ---------- our watchers ----------

type DepRaw = Record<string, unknown>;
const D = dep as unknown as DepRaw;
const addrOf = (x: unknown): string | undefined => (typeof x === "string" ? x : x && typeof x === "object" ? ((x as DepRaw).address as string | undefined) : undefined);

/** Every Setoff watcher account, from deployments/qorechain-diana.json, with the name the deployments file gives it. */
export const OUR_WATCHERS: { address: string; label: string }[] = (() => {
  const out: { address: string; label: string }[] = [];
  const add = (a: string | undefined, label: string) => {
    if (a && a.startsWith("qor1") && !out.some((o) => o.address === a)) out.push({ address: a, label });
  };
  const towers = Array.isArray(D.watchtowers) ? (D.watchtowers as unknown[]) : [];
  towers.forEach((t, i) => add(addrOf(t), `watchtower ${i + 1}`));
  add(addrOf(D.watchtower), "watchtower 1");
  add(addrOf(D.watchtower3), "watchtower 3");
  add(addrOf(D.watchtower4), "watchtower 4");
  add(addrOf(D.watchtowerCi), "watchtower-ci");
  for (const w of (Array.isArray(D.fleetWatchers) ? D.fleetWatchers : []) as DepRaw[]) add(addrOf(w), String(w.label ?? "fleet watcher"));
  const bond = (D.watchtowerBond ?? {}) as DepRaw;
  for (const w of (Array.isArray(bond.teamTestWatchers) ? bond.teamTestWatchers : []) as DepRaw[]) add(addrOf(w), String(w.label ?? "test watcher"));
  return out;
})();

export const isOurs = (a: string) => OUR_WATCHERS.some((w) => w.address === a);

/** The drill submitter: every batch it submitted is one of our own fraud drills (deployments/qorechain-diana.json `rogue`). */
export const ROGUE = typeof D.rogue === "string" ? D.rogue : undefined;

/** The upheld challenges split by who sent them, and how many of each were against our own drills (the rogue's batches). */
export function fraudSplit(challenges: Challenge[], rogue = ROGUE): { ours: number; oursOnDrills: number; others: number; othersOnDrills: number } {
  const upheld = challenges.filter((c) => c.outcome === "upheld");
  const drill = (c: Challenge) => !!rogue && c.submitter === rogue;
  const ours = upheld.filter((c) => c.ours), others = upheld.filter((c) => !c.ours);
  return { ours: ours.length, oursOnDrills: ours.filter(drill).length, others: others.length, othersOnDrills: others.filter(drill).length };
}

/** "8 by our watchers, all on our own drills; 32 by other watchers (5 of them on our drills)". */
export function fraudSplitLine(s: ReturnType<typeof fraudSplit>): string {
  const oursDrills = s.ours === 0 ? "" : s.oursOnDrills === s.ours ? ", all on our own drills" : `, ${s.oursOnDrills} of them on our own drills`;
  const othersDrills = s.others === 0 ? "" : s.othersOnDrills === s.others ? " (all on our drills)" : ` (${s.othersOnDrills} of them on our drills)`;
  return `${s.ours} by our watchers${oursDrills}; ${s.others} by other watchers${othersDrills}`;
}
export const ourLabel = (a: string) => OUR_WATCHERS.find((w) => w.address === a)?.label;

// ---------- folding chain answers (pure) ----------

export interface RawRollup {
  rollup_id: string;
  layer_id?: string;
  creator: string;
  vm_type?: string;
  execution_vm?: string;
  status?: string;
  settlement_mode?: string;
  proof_system?: string;
  created_height?: string;
  challenge_window_sec?: string;
}

export function rollupRow(r: RawRollup): NetRollup {
  return {
    id: r.rollup_id,
    layerId: r.layer_id || r.rollup_id,
    creator: r.creator,
    vm: r.execution_vm || r.vm_type || "unknown",
    status: r.status ?? "",
    settlement: r.settlement_mode ?? "",
    proofSystem: r.proof_system ?? "",
    createdHeight: Number(r.created_height ?? 0),
    challengeWindowSec: r.challenge_window_sec ? Number(r.challenge_window_sec) : undefined,
  };
}

export interface RawEvent {
  type: string;
  attributes?: { key: string; value: string }[];
}

export interface RawTx {
  txhash: string;
  height: string;
  code?: number;
  timestamp?: string;
  raw_log?: string;
  events?: RawEvent[];
  tx?: { body?: { messages?: Record<string, unknown>[] } };
}

const attrs = (ev: RawEvent) => Object.fromEntries((ev.attributes ?? []).map((a) => [a.key, a.value]));
const uqor = (s?: string) => (s ? s.replace(/uqor$/, "") : undefined);

/** Every rdk_fraud_upheld event in these transactions, one challenge each. */
export function upheldFrom(txs: RawTx[]): Challenge[] {
  const out: Challenge[] = [];
  for (const tx of txs) {
    if (tx.code) continue;
    for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_fraud_upheld") continue;
      const a = attrs(ev);
      out.push({
        rollup: a.rollup_id, batch: Number(a.batch_index), challenger: a.challenger, outcome: "upheld", height: Number(tx.height), tx: tx.txhash,
        time: tx.timestamp, submitter: a.submitter, slashed: uqor(a.slashed), reward: uqor(a.challenger_reward), ours: isOurs(a.challenger),
      });
    }
  }
  return out;
}

const CHALLENGE = "/qorechain.rdk.v1.MsgChallengeBatch";

/** MsgChallengeBatch messages of a transaction, also inside an authz MsgExec. */
function challengeMsgs(tx: RawTx): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (m: Record<string, unknown>) => {
    if (m["@type"] === CHALLENGE) out.push(m);
    else if (Array.isArray(m.msgs)) for (const x of m.msgs as Record<string, unknown>[]) walk(x);
  };
  for (const m of tx.tx?.body?.messages ?? []) walk(m);
  return out;
}

/** The chain's reason, without the SDK's wrapping ("failed to execute message; message index: 0: "). */
export function refusalReason(rawLog?: string): string {
  if (!rawLog) return "refused";
  return rawLog.replace(/^failed to execute message; message index: \d+: /, "").trim();
}

/** Failed transactions that carried a MsgChallengeBatch: challenges the chain refused. */
export function refusedFrom(txs: RawTx[]): Challenge[] {
  const out: Challenge[] = [];
  for (const tx of txs) {
    if (!tx.code) continue;
    for (const m of challengeMsgs(tx)) {
      const challenger = String(m.challenger ?? "");
      out.push({
        rollup: String(m.rollup_id ?? ""), batch: Number(m.batch_index ?? 0), challenger, outcome: "refused", height: Number(tx.height), tx: tx.txhash,
        time: tx.timestamp, reason: refusalReason(tx.raw_log), ours: isOurs(challenger),
      });
    }
  }
  return out;
}

/** One list, oldest first, without duplicates (same transaction and batch). */
export function mergeChallenges(...lists: Challenge[][]): Challenge[] {
  const seen = new Map<string, Challenge>();
  for (const l of lists) for (const c of l) seen.set(`${c.tx}|${c.rollup}|${c.batch}`, { ...c, ours: isOurs(c.challenger) });
  return [...seen.values()].sort((a, b) => a.height - b.height || a.tx.localeCompare(b.tx));
}

/** The accounts whose transactions are scanned for refused challenges: anyone with an upheld one, and our watchers. */
export function challengersToScan(upheld: Challenge[]): string[] {
  return [...new Set([...OUR_WATCHERS.map((w) => w.address), ...upheld.map((c) => c.challenger)])];
}

/** A verdict holds for one creator key, one rollup, one height, one state root and one signature. */
export function anchorKey(rollup: Pick<NetRollup, "layerId" | "creator">, a: Pick<AnchorView, "layerHeight" | "stateRoot" | "pqcSignature">): string {
  return `${rollup.creator}|${rollup.layerId}|${a.layerHeight}|${a.stateRoot}|${a.pqcSignature.slice(0, 64)}`;
}

// ---------- health summary (pure) ----------

export interface Catcher {
  address: string;
  upheld: number;
  refused: number;
  rollups: string[];
  ours: boolean;
  label?: string;
}

export interface Health {
  rollups: number;
  byVm: { vm: string; n: number }[];
  active: number;
  batches: number;
  anchors: number;
  anchorsChecked: number;
  anchorsValid: number;
  challenges: number;
  upheld: number;
  refused: number;
  rollupsWithFraud: number;
  oursUpheld: number;
  catchers: Catcher[];
}

export function networkHealth(v: Pick<NetworkView, "rollups" | "challenges">): Health {
  const byVm = new Map<string, number>();
  for (const r of v.rollups) byVm.set(r.vm, (byVm.get(r.vm) ?? 0) + 1);
  const checks = v.rollups.flatMap((r) => r.anchors?.checks ?? []).filter((c) => c.verdict);
  const catchers = new Map<string, Catcher>();
  for (const c of v.challenges) {
    const k = catchers.get(c.challenger) ?? { address: c.challenger, upheld: 0, refused: 0, rollups: [], ours: c.ours, label: ourLabel(c.challenger) };
    if (c.outcome === "upheld") k.upheld++;
    else k.refused++;
    if (!k.rollups.includes(c.rollup)) k.rollups.push(c.rollup);
    catchers.set(c.challenger, k);
  }
  const upheld = v.challenges.filter((c) => c.outcome === "upheld");
  return {
    rollups: v.rollups.length,
    byVm: [...byVm].map(([vm, n]) => ({ vm, n })).sort((a, b) => b.n - a.n),
    active: v.rollups.filter((r) => r.status === "active").length,
    batches: v.rollups.reduce((s, r) => s + (r.batches ?? 0), 0),
    anchors: v.rollups.reduce((s, r) => s + (r.anchors?.count ?? 0), 0),
    anchorsChecked: checks.length,
    anchorsValid: checks.filter((c) => c.verdict === "valid").length,
    challenges: v.challenges.length,
    upheld: upheld.length,
    refused: v.challenges.length - upheld.length,
    rollupsWithFraud: new Set(upheld.map((c) => c.rollup)).size,
    oursUpheld: upheld.filter((c) => c.ours).length,
    catchers: [...catchers.values()].sort((a, b) => b.upheld - a.upheld || b.refused - a.refused || a.address.localeCompare(b.address)),
  };
}

// ---------- reading the chain ----------

/** The REST at most 3 calls a second; the EVM lane at most 2. */
export const restQueue: Limited = createLimiter({ perSecond: 3 });
export const evmQueue: Limited = createLimiter({ perSecond: 2 });

const verdicts = new VerdictCache<{ verdict: Verdict; reason?: string }>(typeof window === "undefined" ? undefined : "setoff.anchorVerdicts.v2");

async function rest<T>(path: string): Promise<{ ok: boolean; status: number; body: T }> {
  return restQueue(async () => {
    const r = await getJson<T>(path);
    if (r.status === 429 || r.status >= 500) throw new Error(`REST answered ${r.status}`);
    return r;
  });
}

/** Every transaction matching a CometBFT query, oldest first, page by page. */
async function search(query: string): Promise<RawTx[]> {
  const out: RawTx[] = [];
  for (let page = 1; page <= 200; page++) {
    const r = await rest<{ tx_responses?: RawTx[]; txs?: { body?: { messages?: Record<string, unknown>[] } }[]; total?: string; message?: string }>(
      `/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(query)}&page=${page}&limit=100&order_by=ORDER_BY_ASC`,
    );
    if (!r.ok) throw new Error(`transaction search refused: ${r.body.message ?? r.status}`);
    const txs = r.body.tx_responses ?? [];
    // The SDK repeats each body under txs[]; tx_responses already carries it in .tx.
    out.push(...txs);
    if (txs.length < 100 || out.length >= Number(r.body.total ?? 0)) break;
  }
  return out;
}

export async function listRollups(): Promise<NetRollup[]> {
  const r = await rest<{ rollups?: RawRollup[] }>("/qorechain/rdk/v1/rollups?pagination.limit=500");
  if (!r.ok) throw new Error(`The rollup list did not load (${r.status}).`);
  return (r.body.rollups ?? []).map(rollupRow).sort((a, b) => a.id.localeCompare(b.id));
}

async function chainHeight(): Promise<number> {
  const r = await rest<{ block?: { header?: { height?: string } } }>("/cosmos/base/tendermint/v1beta1/blocks/latest");
  return Number(r.body.block?.header?.height ?? 0);
}

export async function latestBatchOf(id: string, maybeEmpty = true): Promise<LatestBatch | undefined> {
  // The node answers 404 for the latest batch of a rollup with none (a console error in a browser): a rollup that may
  // have none is asked for its first page first.
  if (maybeEmpty) {
    const first = await rest<{ batches?: unknown[] }>(`/qorechain/rdk/v1/batches/${encodeURIComponent(id)}?limit=1`);
    if (first.ok && (first.body.batches ?? []).length === 0) return undefined;
  }
  const r = await rest<{ batch?: Record<string, string>; message?: string }>(`/qorechain/rdk/v1/latest_batch/${encodeURIComponent(id)}`);
  if (!r.ok) {
    if (/no batch/i.test(r.body.message ?? "")) return undefined;
    throw new Error(r.body.message ?? `latest batch: ${r.status}`);
  }
  const b = r.body.batch ?? {};
  return {
    index: Number(b.batch_index ?? 0), status: String(b.status ?? ""), submittedAt: b.submitted_at ? Number(b.submitted_at) : undefined,
    finalizedAt: b.finalized_at && b.finalized_at !== "0" ? Number(b.finalized_at) : undefined, txCount: b.tx_count ? Number(b.tx_count) : undefined,
  };
}

/** A rollup's anchors, newest first; only the latest when the node cannot list them all. */
export async function anchorsOf(layerId: string, tooMany = false): Promise<{ list: AnchorView[]; count: number | null; note?: string }> {
  const r = tooMany ? { ok: false, status: 429, body: { message: "larger than max (known from the recording)" } as { anchors?: RawAnchor[]; message?: string } } : await restQueue(async () => {
    const res = await getJson<{ anchors?: RawAnchor[]; message?: string }>(`/qorechain/multilayer/v1/anchors/${encodeURIComponent(layerId)}`);
    // The node answers 429 (gRPC ResourceExhausted) when the list would pass its 10 MB cap: final, not retried.
    if ((res.status === 429 || res.status >= 500) && !/larger than max/i.test(res.body.message ?? "")) throw new Error(`REST answered ${res.status}`);
    return res;
  });
  if (r.ok) {
    const list = (r.body.anchors ?? []).map(anchorView);
    return { list: list.sort((a, b) => b.layerHeight - a.layerHeight), count: list.length };
  }
  if (!/larger than max/i.test(r.body.message ?? "")) throw new Error(r.body.message ?? `anchors: ${r.status}`);
  const one = await rest<{ anchor?: RawAnchor }>(`/qorechain/multilayer/v1/anchor/${encodeURIComponent(layerId)}`);
  const latest = one.ok && one.body.anchor ? anchorView(one.body.anchor) : undefined;
  return { list: latest?.stateRoot ? [latest] : [], count: null, note: "too many to list: the node's reply would pass its 10 MB cap, so only the latest is read" };
}

export interface RawAnchor {
  layer_id?: string;
  layer_height?: string;
  state_root?: string;
  validator_set_hash?: string;
  main_chain_height?: string;
  anchored_at?: string;
  pqc_aggregate_signature?: string;
  transaction_count?: string;
  compressed_state_proof?: string;
}

/** base64 (the REST's encoding of bytes) → hex, no 0x. */
export function b64hex(s?: string | null): string {
  if (!s) return "";
  const bin = atob(s);
  let out = "";
  for (let i = 0; i < bin.length; i++) out += bin.charCodeAt(i).toString(16).padStart(2, "0");
  return out;
}

export function anchorView(a: RawAnchor): AnchorView {
  return {
    layerId: a.layer_id ?? "", layerHeight: Number(a.layer_height ?? 0), stateRoot: b64hex(a.state_root), validatorSetHash: b64hex(a.validator_set_hash),
    mainChainHeight: Number(a.main_chain_height ?? 0), anchoredAt: Number(a.anchored_at ?? 0), pqcSignature: b64hex(a.pqc_aggregate_signature),
    transactionCount: Number(a.transaction_count ?? 0), compressedStateProof: b64hex(a.compressed_state_proof),
  } as AnchorView;
}

const hx = (s: string) => `0x${s.replace(/^0x/, "")}` as Hex;

/** The eth_call data that checks one anchor of one rollup against its creator's registered ML-DSA-87 key. */
export function probeCall(rollup: Pick<NetRollup, "layerId" | "creator">, a: AnchorView): Hex {
  return encodeDeployData({
    abi: ANCHOR_PROBE_ABI,
    bytecode: ANCHOR_PROBE_BYTECODE,
    args: [CHAIN_ID, rollup.layerId, evmAddress(rollup.creator), BigInt(a.layerHeight), hx(a.stateRoot), hx(a.validatorSetHash), BigInt(a.transactionCount), hx(a.compressedStateProof), hx(a.pqcSignature)],
  });
}

/** A revert names why no verdict was possible; the node's wording is kept, trimmed. */
function unverifiableReason(m: string): string {
  if (/execution reverted/i.test(m)) return "the verifier reverted (the creator has no registered, possession-proven ML-DSA-87 key, or the precompile refused the input)";
  return m.slice(0, 160);
}

/** Check one anchor on chain (cached). */
export async function checkAnchor(rollup: Pick<NetRollup, "layerId" | "creator">, a: AnchorView): Promise<{ verdict: Verdict; reason?: string }> {
  const key = anchorKey(rollup, a);
  const hit = verdicts.get(key);
  if (hit) return hit;
  if (!a.pqcSignature) {
    const v = { verdict: "unverifiable" as const, reason: "the anchor carries no signature" };
    verdicts.set(key, v);
    return v;
  }
  let v: { verdict: Verdict; reason?: string };
  try {
    const word = (await evmQueue(() => evmRpc("eth_call", [{ data: probeCall(rollup, a), gas: "0x1c9c380" }, "latest"]))) as string;
    v = BigInt(word || "0x0") === 1n ? { verdict: "valid" } : { verdict: "invalid", reason: "pqcVerify rejected the signature against the creator's key" };
  } catch (e) {
    const m = (e as Error).message;
    if (/not in the snapshot|answered|fetch|network/i.test(m)) throw e; // no verdict, nothing cached
    v = { verdict: "unverifiable", reason: unverifiableReason(m) };
  }
  verdicts.set(key, v);
  return v;
}

/** Seed the verdict cache from a recorded view, so a live read does not re-check what is already known. */
export function seedVerdicts(view: NetworkView | undefined, sigPrefixes: Map<string, string>) {
  if (!view) return;
  for (const r of view.rollups)
    for (const c of r.anchors?.checks ?? []) {
      const sig = sigPrefixes.get(`${r.layerId}|${c.height}`);
      if (c.verdict && sig) verdicts.set(`${r.creator}|${r.layerId}|${c.height}|${c.stateRoot}|${sig}`, { verdict: c.verdict, reason: c.reason });
    }
}

export interface LoadOptions {
  /** A recorded view: its refused challenges are kept and only later blocks are scanned; its verdicts are reused. */
  baseline?: NetworkView;
  /** Anchors checked per rollup, newest first. */
  checkLatest?: number;
  onUpdate?: (v: NetworkView) => void;
}

const clone = (v: NetworkView): NetworkView => ({ ...v, rollups: v.rollups.map((r) => ({ ...r, anchors: r.anchors && { ...r.anchors, checks: [...r.anchors.checks] } })), challenges: [...v.challenges] });

/** Read the whole network. Calls onUpdate as parts arrive (rollups, then challenges and batches, then anchor checks). */
export async function loadNetwork(o: LoadOptions = {}): Promise<NetworkView> {
  const checkLatest = o.checkLatest ?? 3;
  const [rollups, height] = await Promise.all([listRollups(), chainHeight()]);
  const view: NetworkView = {
    recordedAt: new Date().toISOString(), height, rollups, challenges: o.baseline?.challenges ?? [], scanned: [], scannedTo: o.baseline?.scannedTo ?? 0, challengesDone: false,
  };
  const emit = () => o.onUpdate?.(clone(view));
  emit();

  const challenges = (async () => {
    const upheld = upheldFrom(await search("rdk_fraud_upheld.rollup_id EXISTS"));
    const from = o.baseline?.scannedTo ?? 0;
    const known = new Set(o.baseline?.scanned ?? []);
    const refused: Challenge[] = (o.baseline?.challenges ?? []).filter((c) => c.outcome === "refused");
    view.challenges = mergeChallenges(upheld, refused);
    emit();
    for (const who of challengersToScan(upheld)) {
      // An account the baseline already scanned is read from the baseline's height on; a new one from the start.
      const since = known.has(who) ? from : 0;
      const q = since > 0 ? `message.sender='${who}' AND tx.height>${since}` : `message.sender='${who}'`;
      refused.push(...refusedFrom(await search(q)));
      view.scanned.push(who);
      view.challenges = mergeChallenges(upheld, refused);
      emit();
    }
    view.scannedTo = height;
    view.challengesDone = true;
    emit();
  })();

  const pending: { r: NetRollup; list: AnchorView[] }[] = [];
  const tooMany = new Set((o.baseline?.rollups ?? []).filter((r) => r.anchors && r.anchors.count === null).map((r) => r.id));
  const batches = (async () => {
    for (const r of view.rollups) {
      try {
        const known = o.baseline?.rollups.find((b) => b.id === r.id);
        const latest = await latestBatchOf(r.id, !known?.batches);
        r.latest = latest;
        r.batches = latest ? latest.index + 1 : 0;
        // A rollup the recording already found too large to list goes straight to its latest anchor.
        const a = await anchorsOf(r.layerId, tooMany.has(r.id));
        const top = a.list.slice(0, checkLatest);
        r.anchors = {
          count: a.count, latestHeight: a.list[0]?.layerHeight, latestMainChainHeight: a.list[0]?.mainChainHeight, note: a.note,
          checks: top.map((x) => ({ height: x.layerHeight, stateRoot: x.stateRoot })),
        };
        pending.push({ r, list: top });
      } catch (e) {
        r.error = (e as Error).message.slice(0, 200);
        r.batches ??= 0;
      }
      emit();
    }
  })();

  const checks = (async () => {
    await batches;
    const sigs = new Map<string, string>();
    for (const p of pending) for (const a of p.list) sigs.set(`${p.r.layerId}|${a.layerHeight}`, a.pqcSignature.slice(0, 64));
    seedVerdicts(o.baseline, sigs);
    for (const p of pending)
      for (const [i, a] of p.list.entries()) {
        try {
          const v = await checkAnchor(p.r, a);
          p.r.anchors!.checks[i] = { ...p.r.anchors!.checks[i], ...v };
        } catch (e) {
          p.r.anchors!.checks[i] = { ...p.r.anchors!.checks[i], reason: `not checked: ${(e as Error).message.slice(0, 120)}` };
        }
        emit();
      }
  })();

  await Promise.all([challenges, batches, checks]);
  return clone(view);
}

// The figures quoted in the docs, kept in one place (docs/numbers.json) and written into the docs between markers.
//
// A block:   <!-- numbers:start -->  …generated table…  <!-- numbers:end -->
// An inline value:   <!-- n:claims.holding -->58/58<!-- /n -->
//
// The repo numbers (test counts, claims, fleet audit) are recomputed from the files on every run, with no network; the
// chain numbers come from `npm run docs:numbers` and carry the block height they were read at. No module-level side
// effects: metrics.ts imports this to keep the block in docs/METRICS.md.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { raceSummary, raceTable, type RaceRecord } from "./races-lib.ts";
import type { Settled, Settlement } from "./settlement.ts";
import type { PostedEpoch } from "./posted.ts";

export const ROOT = new URL("../../", import.meta.url).pathname;
export const NUMBERS_FILE = `${ROOT}docs/numbers.json`;
/** The files whose blocks and inline values are generated. */
export const DOCS = ["README.md", "JUDGES.md", "EVIDENCE.md", "docs/METRICS.md", "LIMITS.md", "THREAT_MODEL.md", "AI_USAGE.md", "docs/HISTORY.md", "docs/DETAILS.md", "evidence/withdrawal.md", "evidence/fleet-races.md", "evidence/ibc-exit.md"];

export interface RepoNumbers {
  tests: { core: number; ops: number; web: number; contracts: number; tools: number; total: number };
  claims: { total: number; holding: number; checked: number; height: number; at: string };
  fleet: { reproduced: number; batches: number; rollups: number; otherReproduced: number; otherBatches: number; otherRollups: number; at: string };
}
export interface ChainNumbers {
  nativeHeight: number;
  evmBlock: number;
  at: string;
  /** `unanchored`: the batches with no ML-DSA-87 anchor at their height and who submitted them (absent in older files). */
  rollup: { batches: number; finalized: number; anchors: number; unanchored?: { batch: number; submitter: string; label?: string; tx: string }[] };
  anchorVerifier: { address: string; recorded: number };
  anchorRegistry: { recorded: number; recordedRollups: number; final: number; finalRollups: number };
  /** `demoList`: the epochs the published observer key opens (read since the field was added; absent in older files). */
  epochs: { total: number; demo: number; confidential: number; latest: number; demoList?: number[]; trading?: [number, number][] };
  /** `lastAt`: when the last logged cycle started (ISO; absent in older files). */
  daemon: { cycles: number; firstEpoch: number; lastEpoch: number; lastAt?: string };
  /** Every IBC exit from an address of the deployments file (src/ibc-exits.ts). Absent in older files. */
  ibcExits?: { txhash: string; height: number; role: string }[];
  withdrawalsExecuted: number;
  /**
   * Net payments of the epochs' statements that qledger-v1 APPLIED, the inbox re-executed entry by entry
   * (src/payments.ts); `unapplied` lists "epoch#index". Absent in files written before it was measured.
   */
  payments?: { payments: number; applied: number; plannedQor: number; appliedQor: number; unapplied: string[]; late: number };
  /**
   * How every net payment settled (src/settlement.ts): on the ledger, by the live court's claim from margin, or a drill
   * default settled by its drill's court; each court step read from the court's events. Absent in older files.
   */
  settlement?: Settlement & { text?: string };
  /** Who posted the obligations NettingVerifierV5 proved (src/posted.ts). Absent in older files. */
  posting?: { since?: number; obligations: number; posted: number; epochs: PostedEpoch[]; text?: string };
  netting: { proven: number; epochs: number[]; verifiers: { key: string; address: string; proven: number; epochs: number[] }[] };
  /** setoff-1's full race record (src/races.ts): every rejected batch and who won it. Absent in older files. */
  races?: RaceRecord;
  court: { address: string; version: string; bondQor: number; marginQor: Record<string, number>; totalMarginQor: number; watchtowers: number; quorum: number; firstEpoch: number };
}
export interface Numbers { repo: RepoNumbers; chain: ChainNumbers }

const read = (p: string) => readFileSync(`${ROOT}${p}`, "utf8");
const files = (dir: string, re: RegExp) => (existsSync(`${ROOT}${dir}`) ? readdirSync(`${ROOT}${dir}`).filter((f) => re.test(f)).map((f) => `${dir}/${f}`) : []);
/** Test cases declared in the files: `test(`/`it(` (node:test, vitest), `function test…(`/`function invariant…(` (Foundry), `def test_…(` (Python unittest). */
function countTests(paths: string[], re: RegExp): number {
  return paths.reduce((n, p) => n + (read(p).match(re) ?? []).length, 0);
}
const TS_TEST = /^\s*(?:test|it)(?:\.\w+)?\(/gm;
const SOL_TEST = /function\s+(?:test|invariant)\w*\s*\(/g;
const PY_TEST = /^\s*def test_\w*\(/gm;
const int = (s: string) => Number(s.replace(/,/g, ""));

/** Numbers derived from the repository alone (no network). */
export function repoNumbers(): RepoNumbers {
  const t = {
    core: countTests(files("core/test", /\.test\.ts$/), TS_TEST),
    ops: countTests(files("ops/test", /\.test\.ts$/), TS_TEST),
    web: countTests(files("web/test", /\.test\.tsx?$/), TS_TEST),
    contracts: countTests([...files("contracts/test", /\.t\.sol$/), ...files("contracts/v7/test", /\.t\.sol$/)], SOL_TEST),
    tools: countTests(files("tools", /^test_.*\.py$/), PY_TEST),
  };
  const claimsTotal = (JSON.parse(read("evidence/claims.json")) as { claims: unknown[] }).claims.length;
  const proof = read("PROOF.md").match(/\*\*(\d+) of (\d+) claims re-checked against [\w-]+ at height ([\d,]+)\*\* \(([^)]+)\)/);
  if (!proof) throw new Error("PROOF.md: no '**N of M claims re-checked … at height H** (date)' line");
  const fleet = read("evidence/fleet-audit.md");
  const head = fleet.match(/\*\*(\d+) of (\d+) batches reproduced\*\*/);
  const at = fleet.match(/`npm run fleet -- audit` \(([^)]+)\)/);
  if (!head || !at) throw new Error("evidence/fleet-audit.md: no '**N of M batches reproduced**' line");
  const rows = [...fleet.matchAll(/^\| `([\w-]+)` \| \d+ \| (\d+) \| (\d+) reproduced/gm)].map((m) => ({ id: m[1], batches: Number(m[2]), ok: Number(m[3]) }));
  const withBatches = rows.filter((r) => r.batches > 0);
  const other = withBatches.filter((r) => r.id !== "setoff-1");
  return {
    tests: { ...t, total: t.core + t.ops + t.web + t.contracts + t.tools },
    claims: { total: claimsTotal, holding: Number(proof[1]), checked: Number(proof[2]), height: int(proof[3]), at: proof[4] },
    fleet: {
      reproduced: Number(head[1]), batches: Number(head[2]), rollups: withBatches.length,
      otherReproduced: other.reduce((n, r) => n + r.ok, 0), otherBatches: other.reduce((n, r) => n + r.batches, 0), otherRollups: other.length,
      at: at[1],
    },
  };
}

const n = (x: number) => x.toLocaleString("en");

/** [1, 2, 3, 5] → "1–3, 5". */
export function ranges(xs: number[]): string {
  const v = [...new Set(xs)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < v.length; ) {
    let j = i;
    while (j + 1 < v.length && v[j + 1] === v[j] + 1) j++;
    out.push(j === i ? `${v[i]}` : `${v[i]}–${v[j]}`);
    i = j + 1;
  }
  return out.join(", ");
}

/** The epochs up to the latest proven one that no verifier proved. */
/** The epochs 1..latest the observer key does not open. */
export function confidentialOf(demo: number[], latest: number): number[] {
  const d = new Set(demo);
  const out: number[] = [];
  for (let e = 1; e <= latest; e++) if (!d.has(e)) out.push(e);
  return out;
}
/** The epochs with no proof: every epoch before the latest opened one (which may still be clearing), not only those
 *  before the latest proven one, so a closed epoch after the last proof is listed too. */
export function notProven(proven: number[], latestOpened = 0): number[] {
  const have = new Set(proven);
  const top = Math.max(0, ...proven.filter((e) => e < 1_000_000)); // drill epochs (1,000,000 up) are not settled epochs
  const upper = Math.max(top, latestOpened);
  const out: number[] = [];
  for (let e = 1; e < upper; e++) if (!have.has(e)) out.push(e);
  return out;
}
const qor = (x: number) => `${n(x)} QOR`;

/** "N of M": distinct settled epochs a STARK proved on chain, of every epoch opened (drill epochs excluded). */
export function coverage(proven: number[], opened: number): string {
  return `${new Set(proven.filter((e) => e < 1_000_000)).size} of ${opened}`;
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight"];
/**
 * Trading members per epoch (`[epoch, members]`, from the openings): the most any epoch had and which epochs, and the
 * latest epoch's count with the first epoch of the run of epochs that have had it since.
 */
export function tradingMembers(trading: [number, number][]) {
  const t = [...trading].sort((a, b) => a[0] - b[0]);
  const max = Math.max(0, ...t.map(([, n]) => n));
  const latest = t[t.length - 1]?.[1] ?? 0;
  let since = t[t.length - 1]?.[0] ?? 0;
  for (let i = t.length - 1; i >= 0 && t[i][1] === latest; i--) since = t[i][0];
  return { max, maxEpochs: t.filter(([, n]) => n === max).map(([e]) => e), latest, latestWord: WORDS[latest] ?? String(latest), since };
}

/** Every inline value a doc can quote, by key. */
export function inlineValues(v: Numbers): Record<string, string> {
  const { repo: r, chain: c } = v;
  const margins = Object.values(c.court.marginQor);
  const sameMargin = margins.every((m) => m === margins[0]);
  const tm = c.epochs.trading ? tradingMembers(c.epochs.trading) : undefined;
  return {
    "members.max": tm ? String(tm.max) : "see `npm run judge`",
    "members.maxEpochs": tm ? ranges(tm.maxEpochs) : "see `npm run judge`",
    "members.latest": tm ? String(tm.latest) : "see `npm run judge`",
    "members.latestWord": tm ? tm.latestWord : "see `npm run judge`",
    "members.since": tm ? String(tm.since) : "see `npm run judge`",
    "height": n(c.nativeHeight),
    "claims.total": String(r.claims.total),
    "claims.holding": `${r.claims.holding}/${r.claims.checked}`,
    "claims.badge": `<a href="PROOF.md"><img alt="claims proven on chain" src="https://img.shields.io/badge/claims_on_chain-${r.claims.holding}%2F${r.claims.checked}-1E5A43"></a>`,
    "tests.core": String(r.tests.core),
    "tests.ops": String(r.tests.ops),
    "tests.web": String(r.tests.web),
    "tests.contracts": String(r.tests.contracts),
    "tests.tools": String(r.tests.tools),
    "tests.total": String(r.tests.total),
    "fleet.reproduced": `${n(r.fleet.reproduced)}/${n(r.fleet.batches)}`,
    "fleet.rollups": String(r.fleet.rollups),
    "fleet.other": `${n(r.fleet.otherReproduced)} of ${n(r.fleet.otherBatches)}`,
    "fleet.otherBatches": n(r.fleet.otherBatches),
    "fleet.otherRollups": String(r.fleet.otherRollups),
    "registry.recorded": String(c.anchorRegistry.recorded),
    "registry.rollups": String(c.anchorRegistry.recordedRollups),
    "registry.final": String(c.anchorRegistry.final),
    "registry.finalRollups": String(c.anchorRegistry.finalRollups),
    "rollup.batches": String(c.rollup.batches),
    "rollup.finalized": String(c.rollup.finalized),
    "rollup.anchors": String(c.rollup.anchors),
    "rollup.anchored": c.rollup.unanchored ? `${n(c.rollup.batches - c.rollup.unanchored.length)} of ${n(c.rollup.batches)}` : "see `npm run verify`",
    "rollup.unanchored": c.rollup.unanchored ? (c.rollup.unanchored.map((u) => `batch ${u.batch}, submitted by ${u.label ?? "another account"} \`${u.submitter.slice(0, 12)}…\``).join("; ") || "none") : "see `npm run verify`",
    "verifier.recorded": String(c.anchorVerifier.recorded),
    "epochs.total": String(c.epochs.total),
    "epochs.demo": String(c.epochs.demo),
    "epochs.confidential": String(c.epochs.confidential),
    "epochs.demoRanges": c.epochs.demoList ? ranges(c.epochs.demoList) : "see `npm run judge`",
    "epochs.confidentialRanges": c.epochs.demoList ? ranges(confidentialOf(c.epochs.demoList, c.epochs.latest)) : "see `npm run judge`",
    "daemon.cycles": String(c.daemon.cycles),
    "daemon.last": c.daemon.lastAt ? `epoch ${c.daemon.lastEpoch}, started ${c.daemon.lastAt.slice(0, 16).replace("T", " ")} UTC` : `epoch ${c.daemon.lastEpoch}`,
    "ibc.exits": c.ibcExits ? `${c.ibcExits.length === 0 ? "none" : c.ibcExits.length === 1 ? "one" : c.ibcExits.length === 2 ? "two" : String(c.ibcExits.length)} so far${c.ibcExits.length ? ` (${c.ibcExits.map((x) => `\`${x.txhash.slice(0, 8)}…\` from ${x.role}`).join(", ")})` : ""}` : "see `npm run judge`",
    "withdrawals": String(c.withdrawalsExecuted),
    "payments.applied": c.payments ? `${c.payments.applied} of ${c.payments.payments}` : "see `npm run judge`",
    "payments.accounted": c.settlement ? settlementText(c.settlement) : "see `npm run judge`",
    "posting.since": c.posting?.since !== undefined ? String(c.posting.since) : "see `npm run judge`",
    "posting.text": c.posting ? postingText(c.posting) : "see `npm run judge`",
    "netting.proven": String(c.netting.proven),
    "netting.coverage": coverage(c.netting.epochs, c.epochs.total),
    "netting.epochs": c.netting.epochs.join(", "),
    "netting.ranges": ranges(c.netting.epochs),
    "netting.notProven": ranges(notProven(c.netting.epochs, c.epochs.latest)),
    "races.rejected": c.races ? String(c.races.rejected) : "see `npm run races`",
    "races.ours": c.races ? `${c.races.ours} of ${c.races.rejected}` : "see `npm run races`",
    "races.others": c.races ? String(c.races.others) : "see `npm run races`",
    "races.sinceFix": c.races ? `${c.races.sinceFixOurs} of ${c.races.sinceFix}` : "see `npm run races`",
    "races.summary": c.races ? raceSummary(c.races) : "see `npm run races`",
    "court.bond": qor(c.court.bondQor),
    "court.margins": sameMargin ? `${qor(margins[0])} each` : margins.map(qor).join(", "),
  };
}

const shortTx = (h: string) => `\`${h.slice(0, 10)}…${h.slice(-4)}\``;
const listOf = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** "court v3 `0xd54033c2…fe0c` and again court v4 `0x…`": the executed claims on the payment. */
function executions(r: Settled): string {
  const ex = r.steps.filter((x) => x.outcome === "executed" && x.tx);
  return listOf(ex.map((x, i) => `${i ? "again " : ""}court ${x.version} ${shortTx(x.tx!)}`));
}

/** "106 of 106 net payments accounted for: 102 on the ledger (19 of them late), 1 by the court from margin (…), 3 …". */
export function settlementText(s: Settlement): string {
  const accounted = s.ledger + s.court.length + s.drills.length;
  const court = s.court.map((r) => `${r.payment}: ${executions(r)}`).join("; ");
  const drills = s.drills.map((r) => `${r.payment} by ${executions(r)}`).join("; ");
  return [
    `${accounted} of ${s.payments} net payments accounted for: ${s.ledger} on the ledger${s.late ? ` (${s.late} of them late)` : ""}`,
    `${s.court.length} by the court from margin${court ? ` (${court})` : ""}`,
    `${s.drills.length} drill default${s.drills.length === 1 ? "" : "s"} (court drills, each claim executed from the debtor's margin${drills ? `: ${drills}` : ""})`,
  ].join(", ") + unaccountedText(s);
}

/** Payments of the newest epoch are usually just waiting for the next rollup batch: say so rather than "not accounted for". */
function unaccountedText(s: Settlement): string {
  if (!s.unaccounted.length) return "";
  const epochOf = (p: string) => Number(String(p).split("#")[0]);
  const newest = s.newestEpoch ?? -1;
  const pending = s.unaccounted.filter((r) => epochOf(r.payment) === newest);
  const missing = s.unaccounted.filter((r) => epochOf(r.payment) !== newest);
  return (pending.length ? `; ${pending.length} of the newest epoch still waiting for the next rollup batch: ${pending.map((r) => r.payment).join(", ")}` : "") +
    (missing.length ? `; not accounted for: ${missing.map((r) => r.payment).join(", ")}` : "");
}

/** "since epoch 52 each debtor posts its own obligation (10 of 10 proven obligations …)". */
export function postingText(p: NonNullable<ChainNumbers["posting"]>): string {
  return p.since === undefined
    ? "every proven obligation so far was relayed by the operator"
    : `since epoch ${p.since} each debtor posts its own obligation (${p.posted} of ${p.obligations} proven obligations posted by their own debtor, read from each sealed post's poster)`;
}

/** "; trading members: 6 in every epoch since 51, at most 6 (epochs 43, 44, 51)", from the openings. */
function trading(c: ChainNumbers): string {
  if (!c.epochs.trading) return "";
  const t = tradingMembers(c.epochs.trading);
  const run = t.since === c.epochs.latest ? `epoch ${t.since}` : `every epoch since ${t.since}`;
  return `; trading members (from the openings): ${t.latest} in ${run}, at most ${t.max} (epochs ${ranges(t.maxEpochs)})`;
}

/** The table between `<!-- numbers:start -->` and `<!-- numbers:end -->`. */
export function block(v: Numbers): string {
  const { repo: r, chain: c } = v;
  const margins = Object.entries(c.court.marginQor).map(([m, q]) => `${m} ${n(q)}`).join(", ");
  const rows: [string, string][] = [
    ["`setoff-1` batches", `${n(c.rollup.batches)} submitted, ${n(c.rollup.finalized)} finalized; ${n(c.rollup.anchors)} ML-DSA-87 anchors on L1${c.rollup.unanchored ? `; every batch the operator submitted is anchored (${inlineValues(v)["rollup.anchored"]}; without an anchor: ${inlineValues(v)["rollup.unanchored"]})` : ""}`],
    ["AnchorVerifier (Solidity, `pqcVerify`)", `${n(c.anchorVerifier.recorded)} \`setoff-1\` anchors recorded (\`${c.anchorVerifier.address.slice(0, 10)}…\`)`],
    ["AnchorRegistry (any rollup)", `${n(c.anchorRegistry.recorded)} anchors of ${c.anchorRegistry.recordedRollups} rollups recorded; ${n(c.anchorRegistry.final)} (${c.anchorRegistry.finalRollups} rollups) attested final by a watchtower quorum`],
    ["Netting proven on chain (every `NettingVerifier`)", `${coverage(c.netting.epochs, c.epochs.total)} epochs proven, ${c.netting.proven} statements (not proven: ${ranges(notProven(c.netting.epochs, c.epochs.latest))}): ${c.netting.verifiers.map((v) => `${v.key.replace(/^nettingVerifier/, "") || "V1"} epoch${v.epochs.length === 1 ? "" : "s"} ${v.epochs.join(", ") || "none"}`).join("; ")} ([evidence](${rel("evidence/stark-onchain.md")}))`],
    ["Epochs opened", `${c.epochs.total} (latest ${c.epochs.latest}): ${c.epochs.demo} demo (readable with the published observer key), ${c.epochs.confidential} confidential${trading(c)}`],
    ["Daemon cycles logged", `${c.daemon.cycles} in [\`evidence/operations.jsonl\`](${rel("evidence/operations.jsonl")}) (epochs ${c.daemon.firstEpoch}–${c.daemon.lastEpoch}${c.daemon.lastAt ? `; last cycle started ${c.daemon.lastAt.slice(0, 16).replace("T", " ")} UTC` : ""})`],
    ...(c.payments ? [["Net payments applied by qledger", `${c.payments.applied} of ${c.payments.payments} (${c.payments.appliedQor} of ${c.payments.plannedQor} QOR), inbox re-executed entry by entry; not applied: ${c.payments.unapplied.join(", ") || "none"}${c.payments.late ? `; ${c.payments.late} paid late ([late payments](${rel("evidence/late-payments.md")}))` : ""}`] as [string, string]] : []),
    ...(c.settlement ? [["Net payments settled (ledger or court, from the chain)", settlementText(c.settlement)] as [string, string]] : []),
    ...(c.posting ? [["Who posted the proven obligations", `${postingText(c.posting)}${c.posting.since !== undefined && c.posting.epochs.some((e) => e.epoch < c.posting!.since!) ? `; V5 epochs ${c.posting.epochs[0].epoch}–${c.posting.since - 1}: relayed by the operator` : ""}`] as [string, string]] : []),
    ...(c.races ? [["Fraud races on `setoff-1`", `${c.races.rejected} batches rejected after a fraud proof: ${raceSummary(c.races)} ([every race](${rel("evidence/fleet-races.md")}))`] as [string, string]] : []),
    ["Withdrawals executed on L1", `${c.withdrawalsExecuted} \`MsgExecuteWithdrawal\` for \`setoff-1\``],
    [`ClearingCourt ${c.court.version} (live)`, `\`lock\`/\`claim\` only for netting-proven statements; bond ${qor(c.court.bondQor)}; margins ${margins} QOR (total ${qor(c.court.totalMarginQor)}); ${c.court.quorum}-of-${c.court.watchtowers} watchtowers; \`firstEpoch\` ${c.court.firstEpoch}`],
    ["Fleet audit", `${n(r.fleet.reproduced)}/${n(r.fleet.batches)} batches of ${r.fleet.rollups} qledger-v1 rollups reproduced (${n(r.fleet.otherBatches)} of ${r.fleet.otherRollups} other rollups), ${r.fleet.at} ([audit](${rel("evidence/fleet-audit.md")}))`],
    ["Claims", `${r.claims.holding}/${r.claims.checked} hold at height ${n(r.claims.height)}, ${r.claims.at} ([PROOF.md](${rel("PROOF.md")}))`],
    ["Tests (declared in the test files)", `core ${r.tests.core}, ops ${r.tests.ops}, web ${r.tests.web}, contracts ${r.tests.contracts} (Foundry), tools ${r.tests.tools} (Python); ${r.tests.total} in all`],
  ];
  return [
    `Measured at native height ${n(c.nativeHeight)} (EVM block ${n(c.evmBlock)}), ${c.at}, by \`npm run docs:numbers\`; repo numbers re-counted by \`npm run docs:check\` in CI.`,
    "",
    "| What | Value |",
    "|---|---|",
    ...rows.map(([a, b]) => `| ${a} | ${b} |`),
  ].join("\n");
}

// Links inside the block are written relative to the file being rendered.
let currentFile = "README.md";
function rel(target: string): string {
  const depth = currentFile.split("/").length - 1;
  return `${"../".repeat(depth)}${target}`;
}

const BLOCK = /<!-- numbers:start -->[\s\S]*?<!-- numbers:end -->/g;
const RACES = /<!-- races:start -->[\s\S]*?<!-- races:end -->/g;
const INLINE =/<!-- n:([\w.]+) -->([\s\S]*?)<!-- \/n -->/g;

/** `text` with every block and inline value regenerated; throws on an unknown key. */
export function render(file: string, text: string, v: Numbers): string {
  currentFile = file;
  const values = inlineValues(v);
  return text
    .replace(BLOCK, () => `<!-- numbers:start -->\n\n${block(v)}\n\n<!-- numbers:end -->`)
    .replace(RACES, (m) => (v.chain.races ? `<!-- races:start -->\n\n${raceTable(v.chain.races)}\n\n<!-- races:end -->` : m))
    .replace(INLINE, (_, key: string) => {
      if (!(key in values)) throw new Error(`${file}: unknown number key ${key}`);
      return `<!-- n:${key} -->${values[key]}<!-- /n -->`;
    });
}

export function loadNumbers(): Numbers | undefined {
  return existsSync(NUMBERS_FILE) ? (JSON.parse(readFileSync(NUMBERS_FILE, "utf8")) as Numbers) : undefined;
}

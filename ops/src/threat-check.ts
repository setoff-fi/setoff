// THREAT_MODEL.md's on-chain evidence, re-read from the chain (`npm run judge`, requirement 6).
//
// A threat row that cites a refusal, a challenge or another transaction as evidence carries, at the end of the row, an
// HTML comment naming each such transaction and what the chain must show for it:
//
//   <!-- chain: 0x90b6ca90…b8d0 BadDebtorSignature; 0207397CCA0CBB662E9875CC0856D9ECD4D78F0096C23DCCE602C4E45843C50D rdk_fraud_upheld -->
//
// The outcome of a transaction is read from the chain with no key:
//   - EVM, reverted (status 0): the custom error an eth_call replay at the block before returns (a reverted transaction
//     keeps no revert data on this chain), e.g. `NettingNotProven`;
//   - EVM, through RevertProbe (`CallRefused`) or a ProofProbe (`ProveRefused`): the reason selector the event carries;
//   - EVM, succeeded: the names of the events it emitted (`NettingProven`, `MarginLocked`, …);
//   - native: the event types of a successful transaction (`rdk_fraud_upheld`, …), or for a failed one its raw log,
//     matched against a quoted expectation (`"batch 65 is rejected"`).
// Error and event names are decoded from the declarations in contracts/src/*.sol (every version), so an older
// contract's refusal is named too. A cited hash may be abbreviated as `0x90b6ca90…b8d0` (8 and 4 hex digits); it is
// resolved against the full hashes in the repository's evidence and must be unique.
import { readFileSync, readdirSync } from "node:fs";
import { keccak256, toHex, type Hex } from "viem";

const ROOT = new URL("../../", import.meta.url).pathname;
const EVM_RPC = "https://evm-testnet.qore.host";

// ---------------------------------------------------------------- names from the Solidity sources

/** `uint256 amount` → `uint256`; `bytes32[] calldata x` → `bytes32[]`. */
const typeOf = (param: string) => param.trim().split(/\s+/)[0];
function signatures(): { errors: Map<string, string>; events: Map<string, string> } {
  const errors = new Map<string, string>(), events = new Map<string, string>();
  const dir = `${ROOT}contracts/src/`;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sol"))) {
    const src = readFileSync(dir + f, "utf8").replace(/\/\/.*$/gm, "");
    for (const m of src.matchAll(/\b(error|event)\s+(\w+)\s*\(([^)]*)\)/g)) {
      const types = m[3].trim() ? m[3].split(",").map(typeOf).join(",") : "";
      const sig = `${m[2]}(${types})`;
      const h = keccak256(toHex(sig));
      if (m[1] === "error") errors.set(h.slice(0, 10), m[2]);
      else events.set(h, m[2]);
    }
  }
  return { errors, events };
}
let names: ReturnType<typeof signatures> | undefined;
const sol = () => (names ??= signatures());

// ---------------------------------------------------------------- reading a transaction's outcome

export interface Outcome {
  lane: "evm" | "native";
  /** The transaction was refused: reverted, refused through a probe, or a failed native transaction. */
  refused: boolean;
  /** Names the outcome carries: the refusal reason, else the events. */
  names: string[];
  /** Native failure: the raw log. */
  log?: string;
  /** One line, for the judge's output. */
  summary: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let i = 0; ; i++) {
    await sleep(250);
    const res = await fetch(EVM_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if ((res.status === 429 || res.status >= 500) && i < 5) { await sleep(1500 * 2 ** i); continue; }
    const j = (await res.json()) as { result?: T; error?: { message: string; data?: string } };
    if (j.error) {
      // eth_call of a reverting call: the revert data is the answer
      if (method === "eth_call" && j.error.data) return j.error.data as T;
      if (/rate|limit/i.test(j.error.message) && i < 5) { await sleep(1500 * 2 ** i); continue; }
      throw new Error(`${method}: ${j.error.message}`);
    }
    return j.result as T;
  }
}
async function rest<T>(path: string): Promise<{ status: number; body: T }> {
  const { REST } = await import("./chain.ts");
  for (let i = 0; ; i++) {
    await sleep(500);
    const res = await fetch(`${REST}${path}`);
    if (res.status === 429 && i < 5) { await sleep(2000 * 2 ** i); continue; }
    return { status: res.status, body: (await res.json()) as T };
  }
}

const errorName = (data: string | undefined) => (data && data.length >= 10 ? sol().errors.get(data.slice(0, 10).toLowerCase()) ?? data.slice(0, 10) : undefined);

type RawReceipt = { status: Hex; blockNumber: Hex; to: string | null; logs: { topics: Hex[]; data: Hex }[] };
type RawTx = { from: string; to: string | null; input: Hex; gas: Hex; value: Hex };

export async function outcomeOf(hash: string): Promise<Outcome> {
  if (/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    const rc = await rpc<RawReceipt | null>("eth_getTransactionReceipt", [hash]);
    if (!rc) throw new Error(`${hash.slice(0, 10)}…: no receipt on chain`);
    if (BigInt(rc.status) === 0n) {
      const tx = await rpc<RawTx>("eth_getTransactionByHash", [hash]);
      const at = `0x${(BigInt(rc.blockNumber) - 1n).toString(16)}`;
      const data = await rpc<string>("eth_call", [{ from: tx.from, to: tx.to, data: tx.input, gas: tx.gas, value: tx.value }, at]);
      const why = errorName(data);
      return { lane: "evm", refused: true, names: why ? [why] : [], summary: `reverted (status 0); replay at block ${BigInt(at)} returns ${why ?? "no revert data"}` };
    }
    const events = rc.logs.map((l) => ({ name: sol().events.get(l.topics[0]?.toLowerCase() ?? "") ?? l.topics[0], topics: l.topics }));
    const refusal = events.find((e) => e.name === "CallRefused" || e.name === "ProveRefused");
    if (refusal) {
      // CallRefused(target, selector, reason, …): the reason is topic 3; ProveRefused(id, selector, …): topic 2
      const sel = refusal.name === "CallRefused" ? refusal.topics[3] : refusal.topics[2];
      const why = errorName(sel);
      return { lane: "evm", refused: true, names: why ? [why] : [], summary: `status 1, ${refusal.name} recorded by the probe: ${why}` };
    }
    const evNames = [...new Set(events.map((e) => e.name))];
    return { lane: "evm", refused: false, names: evNames, summary: `status 1, events ${evNames.join(", ") || "none"}` };
  }
  const { status, body } = await rest<{ tx_response?: { code: number; raw_log?: string; events?: { type: string }[] } }>(`/cosmos/tx/v1beta1/txs/${hash}`);
  const r = body.tx_response;
  if (status !== 200 || !r) throw new Error(`${hash.slice(0, 8)}…: not found on chain (HTTP ${status})`);
  if (r.code !== 0) return { lane: "native", refused: true, names: [], log: r.raw_log ?? "", summary: `failed, code ${r.code}: ${(r.raw_log ?? "").slice(0, 120)}` };
  const types = [...new Set((r.events ?? []).map((e) => e.type))];
  return { lane: "native", refused: false, names: types, summary: `code 0, events include ${types.filter((t) => /^rdk_|pqc|slash|ibc|fraud/.test(t)).join(", ") || types.slice(0, 4).join(", ")}` };
}

// ---------------------------------------------------------------- the rows

/** Full transaction hashes written anywhere in evidence/ and the top-level docs, to resolve `0x1234abcd…ef01`. */
function knownHashes(): string[] {
  const out = new Set<string>();
  const walk = (dir: string) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}${f.name}`;
      if (f.isDirectory()) walk(`${p}/`);
      else if (/\.(md|json|jsonl)$/.test(f.name)) for (const m of readFileSync(p, "utf8").matchAll(/\b(0x[0-9a-fA-F]{64}|[0-9A-F]{64})\b/g)) out.add(m[1]);
    }
  };
  walk(`${ROOT}evidence/`);
  for (const f of ["README.md", "PROOF.md", "JUDGES.md", "LIMITS.md", "THREAT_MODEL.md"]) for (const m of readFileSync(`${ROOT}${f}`, "utf8").matchAll(/\b(0x[0-9a-fA-F]{64}|[0-9A-F]{64})\b/g)) out.add(m[1]);
  return [...out];
}
let known: string[] | undefined;
export function resolveHash(cited: string): string {
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(cited)) return cited;
  const m = cited.match(/^(0x)?([0-9a-fA-F]{6,})…([0-9a-fA-F]{3,})$/);
  if (!m) throw new Error(`not a transaction hash: ${cited}`);
  const evm = Boolean(m[1]);
  const hits = (known ??= knownHashes()).filter((h) => h.startsWith("0x") === evm && h.replace(/^0x/, "").toLowerCase().startsWith(m[2].toLowerCase()) && h.toLowerCase().endsWith(m[3].toLowerCase()));
  const unique = [...new Set(hits.map((h) => h.toLowerCase()))];
  if (unique.length !== 1) throw new Error(`${cited} matches ${unique.length} transaction hashes in the repository`);
  return hits[0];
}
/** How a row may cite a hash: in full, or abbreviated as 0x + 8 … 4 (EVM) or 8 … 4 (native). */
function citedIn(text: string, full: string): boolean {
  const h = full.replace(/^0x/, "");
  const evm = full.startsWith("0x");
  const lower = text.toLowerCase();
  return lower.includes(h.toLowerCase()) || lower.includes(`${evm ? "0x" : ""}${h.slice(0, 8)}…${h.slice(-4)}`.toLowerCase());
}

export interface RowCheck { id: string; checked: { cited: string; expect: string; ok: boolean; refused?: boolean; got: string }[]; problems: string[] }

/** Every threat row of THREAT_MODEL.md with a `<!-- chain: … -->` comment, each named outcome re-read from the chain. */
export async function checkThreatRows(markdown: string): Promise<{ rows: number; withChain: RowCheck[] }> {
  const rows = markdown.split("\n").filter((l) => /^\| \*\*T\d+\*\*/.test(l));
  const withChain: RowCheck[] = [];
  for (const row of rows) {
    const id = row.match(/T\d+/)![0];
    const note = row.match(/<!--\s*chain:\s*([\s\S]*?)-->/);
    if (!note) continue;
    const visible = row.replace(/<!--[\s\S]*?-->/g, "");
    const rc: RowCheck = { id, checked: [], problems: [] };
    for (const item of note[1].split(";").map((s) => s.trim()).filter(Boolean)) {
      const sp = item.indexOf(" ");
      const cited = sp < 0 ? item : item.slice(0, sp);
      const expect = sp < 0 ? "" : item.slice(sp + 1).trim();
      try {
        const full = resolveHash(cited);
        if (!citedIn(visible, full)) rc.problems.push(`${cited} is not cited in the row's text`);
        const quoted = expect.match(/^"(.*)"$/)?.[1];
        const o = await outcomeOf(full);
        // A refusal's reason must also be in the row's text, so what a reader sees is what the chain shows.
        if (o.refused && !visible.includes(quoted ?? expect)) rc.problems.push(`the row's text does not name the refusal ${quoted ?? expect}`);
        // A refusal must be the named one; a named event or native event type must be among the transaction's.
        const ok = quoted !== undefined
          ? o.refused && (o.log ?? "").includes(quoted)
          : o.names.includes(expect);
        rc.checked.push({ cited, expect, ok, refused: o.refused, got: o.summary });
        if (!ok) rc.problems.push(`${cited}: expected ${expect}, the chain shows ${o.summary}`);
      } catch (e) {
        rc.checked.push({ cited, expect, ok: false, got: (e as Error).message });
        rc.problems.push(`${cited}: ${(e as Error).message}`);
      }
    }
    withChain.push(rc);
  }
  return { rows: rows.length, withChain };
}

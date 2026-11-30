// Our fleet watcher's re-execution verdicts, read from the evidence files at build time: evidence/fleet-audit.md (every
// batch of every qledger-v1 rollup re-executed from its public inbox, one row per rollup) and, when it exists,
// evidence/fleet-races.md (batches the fleet watcher judged live, one row per batch). The parsers read the markdown
// tables by their headers, so a column added later does not break them.

export interface AuditRow {
  rollup: string;
  inbox?: number;
  batches: number;
  reproduced: number;
  result: string;
  /** When this row was re-executed, if not with the rest of the audit (setoff-1: by the snapshot step). */
  at?: string;
}

export interface FleetAudit {
  at?: string;
  reproduced?: number;
  total?: number;
  rows: AuditRow[];
}

export type BatchVerdict = "honest" | "wrong" | "unknown";

export interface RaceRow {
  rollup: string;
  batch: number;
  verdict: BatchVerdict;
  /** The cell as written. */
  text: string;
  height?: number;
  /** Who won the challenge race, when the row says. */
  winner?: string;
  /** Latency the row reports, in ms, when it does. */
  ms?: number;
}

const clean = (s: string) => s.replace(/`/g, "").replace(/\*\*/g, "").trim();
const int = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined;
  const m = s.replace(/[, ]/g, "").match(/-?\d+/);
  return m ? Number(m[0]) : undefined;
};

/** Every markdown table in the text, as header cells and row cells. */
export function tables(md: string): { head: string[]; rows: string[][] }[] {
  const out: { head: string[]; rows: string[][] }[] = [];
  const lines = md.split(/\r?\n/);
  const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].trim().startsWith("|") || !/^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) continue;
    const head = cells(lines[i]).map((h) => clean(h).toLowerCase());
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith("|"); j++) rows.push(cells(lines[j]));
    out.push({ head, rows });
    i = j - 1;
  }
  return out;
}

export function parseFleetAudit(md: string): FleetAudit {
  const at = md.match(/\((\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2})?\s*UTC\)/)?.[1];
  const tot = md.match(/\*\*(\d+) of (\d+) batches reproduced\*\*/);
  const rows: AuditRow[] = [];
  for (const t of tables(md)) {
    const ri = t.head.findIndex((h) => h === "rollup");
    const bi = t.head.findIndex((h) => h === "batches");
    const res = t.head.findIndex((h) => h === "result");
    if (ri < 0 || bi < 0 || res < 0) continue;
    const ii = t.head.findIndex((h) => h.startsWith("inbox"));
    for (const r of t.rows) {
      const result = clean(r[res] ?? "");
      rows.push({
        rollup: clean(r[ri]), inbox: ii >= 0 ? int(r[ii]) : undefined, batches: int(r[bi]) ?? 0,
        reproduced: /reproduced/.test(result) ? (int(result) ?? 0) : 0, result,
      });
    }
  }
  return { at: at ? `${at}:00Z` : undefined, reproduced: tot ? Number(tot[1]) : undefined, total: tot ? Number(tot[2]) : undefined, rows };
}

export function verdictOf(text: string): BatchVerdict {
  const t = text.toLowerCase();
  if (/\b(wrong|fraud|forged|forgery|invalid|mismatch|challenged|caught)\b/.test(t)) return "wrong";
  if (/\b(honest|reproduced|matches|match|valid|ok)\b/.test(t)) return "honest";
  return "unknown";
}

/** Rows of any table with a rollup and a batch column; the verdict comes from a verdict / result / judged column. */
export function parseFleetRaces(md: string): RaceRow[] {
  const out: RaceRow[] = [];
  for (const t of tables(md)) {
    const ri = t.head.findIndex((h) => /^rollup/.test(h));
    const bi = t.head.findIndex((h) => /^batch/.test(h));
    if (ri < 0 || bi < 0) continue;
    const vi = t.head.findIndex((h) => /verdict|result|re-?exec|judg|outcome/.test(h));
    const hi = t.head.findIndex((h) => /height|block/.test(h));
    const wi = t.head.findIndex((h) => /winner|challenger|caught by|won/.test(h));
    const mi = t.head.findIndex((h) => /\bms\b|latency|after/.test(h));
    for (const r of t.rows) {
      const batch = int(r[bi]);
      const rollup = clean(r[ri] ?? "");
      if (batch === undefined || !rollup) continue;
      const text = clean(vi >= 0 ? (r[vi] ?? "") : r.join(" "));
      out.push({
        rollup, batch, verdict: verdictOf(text), text,
        height: hi >= 0 ? int(r[hi]) : undefined,
        winner: wi >= 0 ? clean(r[wi] ?? "").match(/qor1[02-9ac-hj-np-z]{38}/)?.[0] ?? (clean(r[wi] ?? "") || undefined) : undefined,
        ms: mi >= 0 ? int(r[mi]) : undefined,
      });
    }
  }
  return out;
}

/** What the fleet watcher says about one rollup: the audit row and the per-batch race verdicts. */
export interface FleetVerdicts {
  audit?: AuditRow;
  races: RaceRow[];
}

export function fleetFor(rollup: string, audit: FleetAudit, races: RaceRow[]): FleetVerdicts {
  return { audit: audit.rows.find((r) => r.rollup === rollup), races: races.filter((r) => r.rollup === rollup).sort((a, b) => b.batch - a.batch) };
}

/**
 * Batches re-executed by the fleet watcher: the audit's total plus race verdicts on batches past it (a rollup whose
 * row was re-executed in full after the races counts its row only).
 */
export function reexecuted(audit: FleetAudit, races: RaceRow[]): number {
  const fromAudit = audit.reproduced ?? audit.rows.reduce((s, r) => s + r.reproduced, 0);
  const later = new Set(audit.rows.filter((r) => r.at).map((r) => r.rollup));
  const judged = new Set(races.filter((r) => r.verdict !== "unknown" && !later.has(r.rollup)).map((r) => `${r.rollup}|${r.batch}`));
  return fromAudit + judged.size;
}

/** The audit with one rollup's row replaced by a later re-execution (setoff-1's, by the snapshot step), totals adjusted. */
export function withRow(audit: FleetAudit, row: AuditRow): FleetAudit {
  const old = audit.rows.find((r) => r.rollup === row.rollup);
  const rows = old ? audit.rows.map((r) => (r.rollup === row.rollup ? row : r)) : [...audit.rows, row];
  return {
    ...audit,
    rows,
    reproduced: audit.reproduced === undefined ? undefined : audit.reproduced - (old?.reproduced ?? 0) + row.reproduced,
    total: audit.total === undefined ? undefined : audit.total - (old?.batches ?? 0) + row.batches,
  };
}

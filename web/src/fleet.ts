// The fleet audit of 28 Nov 2026 17:10 UTC (evidence/fleet-audit.md): every batch the chain still held, of every active
// qledger-v1 rollup on qorechain-diana, re-executed from its public inbox by the Setoff watchtower. Read-only.
export interface FleetRow {
  rollup: string;
  inbox: number;
  batches: number | null; // null: skipped (inbox too long for the audit budget)
  reproduced: number;
  note?: string;
}

export const FLEET_AUDIT_AT = "2026-11-28T17:10:00Z";

export const FLEET: FleetRow[] = [
  { rollup: "vigil-pay-1", inbox: 54, batches: 49, reproduced: 49 },
  { rollup: "vigil-1", inbox: 52, batches: 37, reproduced: 37 },
  { rollup: "sdiqt-1", inbox: 109, batches: 23, reproduced: 23 },
  { rollup: "skyproof-1", inbox: 155, batches: 23, reproduced: 23 },
  { rollup: "tree-rings", inbox: 131, batches: 14, reproduced: 14 },
  { rollup: "setoff-1", inbox: 91, batches: 11, reproduced: 11 },
  { rollup: "veil-pay-1", inbox: 21, batches: 8, reproduced: 8 },
  { rollup: "rdk-v328-e2e-mwd5v89d", inbox: 18, batches: 7, reproduced: 7 },
  { rollup: "ledgerpump", inbox: 28, batches: 5, reproduced: 5 },
  { rollup: "quill-ledger-1", inbox: 15, batches: 3, reproduced: 3 },
  { rollup: "exit-kit-diana", inbox: 2, batches: 2, reproduced: 2 },
  { rollup: "veilbooks-rail", inbox: 4, batches: 2, reproduced: 2 },
  { rollup: "qday-w4-zvtdw", inbox: 8, batches: 1, reproduced: 1 },
  { rollup: "augury-oracle", inbox: 249, batches: 0, reproduced: 0 },
  { rollup: "wicketgate-pay", inbox: 127, batches: 41, reproduced: 0, note: "not checked: one post's payload could not be matched" },
  { rollup: "lazarus-1", inbox: 1728, batches: null, reproduced: 0, note: "skipped: inbox longer than 600" },
  { rollup: "sealed-scouts-1", inbox: 21210, batches: null, reproduced: 0, note: "skipped: inbox longer than 600" },
];

/** The audit of the other teams' rollups (setoff-1 left out): batches checked and reproduced, rollups covered, rollups
 * with batches that the audit did not cover. */
export function fleetOthers(rows: FleetRow[] = FLEET) {
  const others = rows.filter((r) => r.rollup !== "setoff-1");
  return { ...fleetTotals(others), notCovered: others.filter((r) => r.note).length };
}

/** Batches checked and reproduced, and the rollups with at least one reproduced batch. */
export function fleetTotals(rows: FleetRow[] = FLEET) {
  const checked = rows.filter((r) => r.batches && !r.note).reduce((s, r) => s + (r.batches ?? 0), 0);
  const reproduced = rows.reduce((s, r) => s + r.reproduced, 0);
  const rollups = rows.filter((r) => r.reproduced > 0).length;
  return { checked, reproduced, rollups };
}

// The fleet evidence files, bundled at build time. fleet-races.md may not exist yet: the glob then finds nothing and
// the page shows the audit alone.
import { parseFleetAudit, parseFleetRaces, type FleetAudit, type RaceRow } from "./fleetEvidence.ts";

const files = import.meta.glob("../../evidence/fleet-*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const file = (name: string) => Object.entries(files).find(([p]) => p.endsWith(`/${name}`))?.[1];

const auditMd = file("fleet-audit.md");
const racesMd = file("fleet-races.md");

export const FLEET_AUDIT: FleetAudit = auditMd ? parseFleetAudit(auditMd) : { rows: [] };
export const FLEET_RACES: RaceRow[] = racesMd ? parseFleetRaces(racesMd) : [];
export const HAS_RACES = racesMd !== undefined;

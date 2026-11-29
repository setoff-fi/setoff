// The demo scenario's trading members (deployments/personas.json, shared with the web app): who trades in the daemon's
// epochs, in opening order, and the names the operations log gives them.
import { readFileSync } from "node:fs";
import type { Role } from "./keys.ts";

export interface Persona { member: Role; name: string; role: string; short: string; about: string }

export const PERSONA_LIST: Persona[] = (JSON.parse(readFileSync(new URL("../../deployments/personas.json", import.meta.url), "utf8")) as { members: Persona[] }).members;
/** The trading members of a daemon epoch, in opening order. */
export const TRADING: Role[] = PERSONA_LIST.map((p) => p.member);
/** Scenario name by role. */
export const PERSONAS: Record<string, string> = Object.fromEntries(PERSONA_LIST.map((p) => [p.member, p.name]));

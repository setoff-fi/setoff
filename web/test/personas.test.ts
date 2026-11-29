import { describe, expect, it } from "vitest";
import dep from "../../deployments/qorechain-diana.json";
import personas from "../../deployments/personas.json";
import { PERSONAS, personaNames, personaOf } from "../src/config.ts";
import { LIVE_MEMBERS } from "../src/court.ts";
import { withNames } from "../src/demoRun.ts";
import { who } from "../src/format.ts";

describe("personas (deployments/personas.json)", () => {
  it("are the deployment's trading members, in the shared list's order, each named on every account it used", () => {
    expect(PERSONAS.map((p) => p.member)).toEqual(personas.members.map((p) => p.member));
    expect(PERSONAS).toHaveLength(6);
    for (const p of PERSONAS) {
      expect(p.address).toBe((dep.members as Record<string, string>)[p.member]);
      for (const a of p.addresses) expect(who(a)).toBe(p.name);
    }
    expect(personaOf((dep.membersSharedSeed as Record<string, string>)["member-a"])?.name).toBe("Halden Pay");
    expect(LIVE_MEMBERS.slice(0, PERSONAS.length)).toEqual(PERSONAS.map((p) => p.address));
  });

  it("name every member in a sentence and in the demo log", () => {
    expect(personaNames()).toBe("Halden Pay, Corvid Remit, Tessel Wallet, Marlow Bank, Pellam Payroll and Quillon Exchange");
    expect(withNames("member-f owes member-d")).toBe("Quillon Exchange owes Marlow Bank");
  });
});

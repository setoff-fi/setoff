// Setoff testnet roles.
//
// One BIP-39 mnemonic, kept outside the repo in ~/.config/setoff/testnet.mnemonic (mode 600), derives for each role:
// - the L1 account m/44'/118'/0'/0/<index> (`qor1…`), whose ML-DSA-87 key is registered on chain;
// - its QoreSeal key pair (ML-KEM-1024) at seal index <index>, registered in the chain's KEM registry;
// - its qledger-v1 account key (ML-DSA-44) from SHA-256("setoff/qledger/v1/" | index | mnemonic).
// Run `npm run keys` to create the mnemonic (first run only) and print the roles.
//
// In this testnet deployment every role, including both watchtowers, comes from that one seed on one machine: the
// quorum and the separate keys demonstrate the mechanism, not separate operators (LIMITS.md §4). A role can be moved to
// its own operator by giving it its own seed: ~/.config/setoff/<role>.mnemonic (or SETOFF_MNEMONIC_<ROLE>) makes
// that role derive from it at index 0, and nothing else in the code changes.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { generateMnemonic, deriveNativeAccount, derivePqcCanonical, generatePqcKeypair, type PqcKeypair } from "@qorechain/sdk";
import { qledgerKeypairFromSeed } from "@qorechain/rdk";
import { deriveSealKeys, type SealKeyPair } from "@qorechain/qoreseal";

export const ROLES = [
  "operator",   // creates the rollup, relays sealed posts, submits and anchors batches, signs statements
  "observer",   // a member with no position whose QoreSeal key is published on purpose, so anyone can read the demo epochs
  "watchtower", // member of every epoch: re-executes, challenges, attests payments
  "member-a",
  "member-b",
  "member-c",
  "rogue",      // second bonded submitter, used only for the fraud drill
  "watchtower-2", // a second watchtower key (payment attestations need a quorum in the court); own seed possible
  "standby",    // a standby batch submitter with its own bond: keeps the rollup moving when the operator is down
  "watchtower-3", // a third watchtower with its OWN seed (~/.config/setoff/watchtower-3.mnemonic), not derived from the
                  // shared one: member of every new epoch, checks statements and payments, signs alerts. Not in the
                  // court's quorum set, which is fixed at deployment.
  "watchtower-4", // a fourth watchtower with its own seed (~/.config/setoff/watchtower-4.mnemonic), for the next court
  "watchtower-ci", // an outside challenger with its own seed, run by GitHub Actions on GitHub's machines, not ours
                   // (secret WATCHTOWER_CI_MNEMONIC -> SETOFF_MNEMONIC_WATCHTOWER_CI): no epoch key, no court seat;
                   // re-checks everything public and challenges with its own key (ops/src/watchtower-ci.ts)
  "member-d",   // two more trading members, each with its OWN seed (~/.config/setoff/member-d.mnemonic, mode 600),
  "member-e",   // enrolled by src/enroll.ts for epochs past four trading members (NettingVerifierV3/V4: up to 8)
  "watchtower-fleet",   // the fleet watcher's challenger (src/fleet.ts watch), its own seed
                        // (~/.config/setoff/watchtower-fleet.mnemonic): it holds nothing else, so its account sequence
                        // is only ever moved by the fleet watcher and a challenge can be signed before it is needed
  "watchtower-fleet-2", // a second fleet challenger with its own seed, kept warm for the other half of each race
  "member-f",   // a sixth trading member with its own seed, whose ML-DSA-87 key is rotated on QoreChain and in MemberKeys
                // to show court v10 and NettingVerifierV5 enforcing the rotation (src/rotate.ts member)
] as const;
export type Role = (typeof ROLES)[number];

const DIR = join(homedir(), ".config", "setoff");

export function mnemonicFile(name = "testnet"): string {
  return join(DIR, `${name}.mnemonic`);
}

/** Whether the testnet seed is available (file or the SETOFF_MNEMONIC environment variable, e.g. a CI secret). */
export function hasMnemonic(name = "testnet"): boolean {
  return (name === "testnet" && !!process.env.SETOFF_MNEMONIC) || existsSync(mnemonicFile(name));
}

export function loadMnemonic(name = "testnet"): string {
  if (name === "testnet" && process.env.SETOFF_MNEMONIC) return process.env.SETOFF_MNEMONIC.trim();
  const file = mnemonicFile(name);
  if (!existsSync(file)) {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    writeFileSync(file, generateMnemonic() + "\n", { mode: 0o600 });
    console.error(`created ${file}`);
  }
  return readFileSync(file, "utf8").trim();
}

export function roleIndex(role: Role): number {
  return ROLES.indexOf(role);
}

export interface RoleKeys {
  role: Role;
  index: number;
  address: string;
  seal: SealKeyPair;
  qledger: { publicKey: Uint8Array; secretKey: Uint8Array; accountId: Uint8Array };
}

/** The seed a role derives from: its own seed if one is configured, else the shared testnet seed. */
export function roleSeed(role: Role): { mnemonic: string; index: number } {
  const env = process.env[`SETOFF_MNEMONIC_${role.toUpperCase().replace(/-/g, "_")}`];
  if (env) return { mnemonic: env.trim(), index: 0 };
  if (existsSync(mnemonicFile(role))) return { mnemonic: readFileSync(mnemonicFile(role), "utf8").trim(), index: 0 };
  return { mnemonic: loadMnemonic(), index: roleIndex(role) };
}

export async function roleKeys(role: Role, explicit?: string): Promise<RoleKeys> {
  const { mnemonic, index } = explicit ? { mnemonic: explicit, index: roleIndex(role) } : roleSeed(role);
  const acc = await deriveNativeAccount(mnemonic, { accountIndex: index });
  const seal = deriveSealKeys({ mnemonic, index });
  const qseed = createHash("sha256").update(`setoff/qledger/v1/${index}/`).update(mnemonic).digest();
  return { role, index, address: acc.address, seal, qledger: qledgerKeypairFromSeed(qseed) };
}

/**
 * The generation of a role's ML-DSA-87 key: 0 (the canonical address-bound key) unless the role rotated it on
 * QoreChain, recorded in ~/.config/setoff/<role>.pqc-generation (a number, mode 600; no key material).
 */
export function pqcGeneration(role: Role): number {
  const f = join(DIR, `${role}.pqc-generation`);
  return existsSync(f) ? Number(readFileSync(f, "utf8").trim()) : 0;
}

export function setPqcGeneration(role: Role, g: number) {
  writeFileSync(join(DIR, `${role}.pqc-generation`), `${g}\n`, { mode: 0o600 });
}

/** Generation g of an account's ML-DSA-87 key pair: 0 canonical; g > 0 from SHA-256("setoff/pqc-rotation/key/<g>/" ‖ mnemonic). */
export function pqcKeyGeneration(address: string, mnemonic: string, g: number): PqcKeypair {
  if (g === 0) return derivePqcCanonical(address, mnemonic);
  return generatePqcKeypair(createHash("sha256").update(`setoff/pqc-rotation/key/${g}/`).update(mnemonic).digest());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const role of ROLES) {
    const k = await roleKeys(role);
    console.log(`${role.padEnd(10)} ${k.address}  qledger ${Buffer.from(k.qledger.accountId).toString("hex").slice(0, 16)}…`);
  }
}

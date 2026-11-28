// Setoff testnet roles.
//
// One BIP-39 mnemonic, kept outside the repo in ~/.config/setoff/testnet.mnemonic (mode 600), derives for each role:
// - the L1 account m/44'/118'/0'/0/<index> (`qor1…`), whose ML-DSA-87 key is registered on chain;
// - its QoreSeal key pair (ML-KEM-1024) at seal index <index>, registered in the chain's KEM registry;
// - its qledger-v1 account key (ML-DSA-44) from SHA-256("setoff/qledger/v1/" | index | mnemonic).
// Run `npm run keys` to create the mnemonic (first run only) and print the roles.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { generateMnemonic, deriveNativeAccount } from "@qorechain/sdk";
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
  "watchtower-2", // a second, independently run watchtower (payment attestations need a quorum in the court)
  "standby",    // a standby batch submitter with its own bond: keeps the rollup moving when the operator is down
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

export async function roleKeys(role: Role, mnemonic = loadMnemonic()): Promise<RoleKeys> {
  const index = roleIndex(role);
  const acc = await deriveNativeAccount(mnemonic, { accountIndex: index });
  const seal = deriveSealKeys({ mnemonic, index });
  const qseed = createHash("sha256").update(`setoff/qledger/v1/${index}/`).update(mnemonic).digest();
  return { role, index, address: acc.address, seal, qledger: qledgerKeypairFromSeed(qseed) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const role of ROLES) {
    const k = await roleKeys(role);
    console.log(`${role.padEnd(10)} ${k.address}  qledger ${Buffer.from(k.qledger.accountId).toString("hex").slice(0, 16)}…`);
  }
}

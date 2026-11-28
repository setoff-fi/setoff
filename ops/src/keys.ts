// Setoff testnet accounts.
//
// One fresh BIP-39 mnemonic, kept outside the repo in ~/.config/setoff/testnet.mnemonic (mode 600).
// Accounts are derived on the Cosmos path m/44'/118'/0'/0/<index> with the `qor` prefix.
// Run `npm run keys` to create the mnemonic (first run only) and print the addresses.
import { mkdirSync, existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Bip39, Random, stringToPath } from "@cosmjs/crypto";
import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";

export const ROLES = [
  "operator",    // creates the rollup, sequences, signs epoch statements
  "submitter",   // bonded batch submitter
  "watchtower",  // member watchtower: re-executes, challenges, attests payments
  "member-a",
  "member-b",
  "member-c",
  "rogue",       // second bonded submitter for the fraud drill
] as const;
export type Role = (typeof ROLES)[number];

const DIR = join(homedir(), ".config", "setoff");
const FILE = join(DIR, "testnet.mnemonic");

export function loadMnemonic(): string {
  if (!existsSync(FILE)) {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const mnemonic = Bip39.encode(Random.getBytes(32)).toString();
    writeFileSync(FILE, mnemonic + "\n", { mode: 0o600 });
    chmodSync(FILE, 0o600);
    console.error(`created ${FILE}`);
  }
  return readFileSync(FILE, "utf8").trim();
}

export async function addresses(): Promise<Record<Role, string>> {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(loadMnemonic(), {
    prefix: "qor",
    hdPaths: ROLES.map((_, i) => stringToPath(`m/44'/118'/0'/0/${i}`)),
  });
  const accounts = await wallet.getAccounts();
  return Object.fromEntries(ROLES.map((r, i) => [r, accounts[i].address])) as Record<Role, string>;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const all = await addresses();
  for (const [role, addr] of Object.entries(all)) console.log(`${role.padEnd(11)} ${addr}`);
}

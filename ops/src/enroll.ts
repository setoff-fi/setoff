// Enrolls trading members with their OWN seeds: member-d, member-e (epochs past four trading members), member-f (the
// key-rotation member), and since court v10 member-a, member-b and member-c, which until then derived from the
// operator's shared testnet seed (a role with its own seed file derives from it at index 0: new addresses). Each gets its OWN seed (~/.config/setoff/<role>.mnemonic, mode 600, created here and never printed), a
// minimal L1 balance from the operator, its ML-DSA-87 key registered (connectRole), its ML-KEM-1024 key in the KEM
// registry, a seal card (hybrid X25519), and a margin in the live court through the relayer. Idempotent.
//   tsx src/enroll.ts member-d member-e        (between clearing cycles: operator and relayer transactions)
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { toBase } from "@qorechain/sdk";
import { balanceQor, connectRole, rdk } from "./chain.ts";
import { loadMnemonic, mnemonicFile, roleKeys, type Role } from "./keys.ts";
import { log } from "./util.ts";

if (existsSync(`${homedir()}/.config/setoff/cycle.lock`) && readFileSync(`${homedir()}/.config/setoff/cycle.lock`, "utf8").trim() !== process.env.SETOFF_LOCK_OWNER) throw new Error("a clearing cycle is running (cycle.lock): enroll after it");
const roles = process.argv.slice(2) as Role[];
if (!roles.length || roles.some((r) => !/^member-[a-h]$/.test(r))) throw new Error("usage: enroll.ts member-d [member-e …]");
const L1_QOR = Number(process.env.L1_QOR ?? 25);
const MARGIN_QOR = process.env.MARGIN_QOR ?? "20";

const operator = await connectRole("operator");
for (const role of roles) {
  const fresh = !existsSync(mnemonicFile(role));
  loadMnemonic(role); // its own seed, created with mode 600 if missing; never printed
  const { address } = await roleKeys(role);
  log(`${role} ${address}${fresh ? " (new seed)" : ""}`);
  const have = await balanceQor(address);
  if (have < L1_QOR * 0.8) {
    const res = await operator.tx.bankSend(address, [{ denom: "uqor", amount: toBase(String(L1_QOR)) }]);
    log(`  funded +${L1_QOR} QOR ${res.transactionHash}`);
  }
  const acc = await connectRole(role); // registers its ML-DSA-87 key if needed
  const kem = await rdk.rest.getKemKey(acc.address).catch(() => undefined);
  if (kem?.publicKey !== Buffer.from(acc.keys.seal.mlkemPublicKey).toString("hex")) {
    const res = await acc.rollup.registerKemKey({ publicKey: acc.keys.seal.mlkemPublicKey });
    log(`  ML-KEM-1024 key registered ${res.transactionHash}`);
  }
  const run = (args: string[]) => log(execFileSync("npx", ["tsx", ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" }).trim().split("\n").pop());
  run(["src/epoch.ts", "card", role]);
  run(["src/court.ts", "margin", role, MARGIN_QOR]);
}

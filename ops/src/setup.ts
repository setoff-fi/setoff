// One-time, idempotent testnet setup for Setoff:
// fund the roles from the operator, register every role's ML-DSA-87 and ML-KEM-1024 keys,
// create the qledger-v1 rollup and bond the operator and the rogue submitter.
import { toBase } from "@qorechain/sdk";
import { ROLES, type Role } from "./keys.ts";
import { isRestNotFound } from "@qorechain/rdk";
import { connectRole, balanceQor, rdk, type RoleAccount } from "./chain.ts";

export const ROLLUP_ID = process.env.ROLLUP_ID ?? "setoff-1";

const TARGET_QOR: Partial<Record<Role, number>> = {
  observer: 20,
  watchtower: 200,
  "watchtower-2": 200,
  "watchtower-3": 120,
  "watchtower-4": 120,
  "member-a": 300,
  "member-b": 300,
  "member-c": 300,
  ...(process.env.BOND_ROGUE ? { rogue: 1_150 } : {}),
};

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function ensureKemKey(acc: RoleAccount): Promise<void> {
  const found = await rdk.rest.getKemKey(acc.address);
  if (found?.publicKey === Buffer.from(acc.keys.seal.mlkemPublicKey).toString("hex")) return;
  const res = await acc.rollup.registerKemKey({ publicKey: acc.keys.seal.mlkemPublicKey });
  log(`${acc.keys.role}: ML-KEM-1024 key registered ${res.transactionHash}`);
}

async function main() {
  const operator = await connectRole("operator");
  log(`operator ${operator.address}: ${await balanceQor(operator.address)} QOR`);

  // 1. Fund the other roles up to their target.
  for (const [role, target] of Object.entries(TARGET_QOR) as [Role, number][]) {
    const { roleKeys: keys } = await import("./keys.ts");
    const addr = (await keys(role)).address;
    const have = await balanceQor(addr);
    if (have < target * 0.9) {
      const res = await operator.tx.bankSend(addr, [{ denom: "uqor", amount: toBase(String(Math.ceil(target - have))) }]);
      log(`funded ${role} ${addr} +${Math.ceil(target - have)} QOR ${res.transactionHash}`);
    }
  }

  // 2. Register PQC keys (connectRole does it) and KEM keys for every role that receives epoch keys.
  const accounts: Partial<Record<Role, RoleAccount>> = { operator };
  for (const role of ROLES) {
    const acc = accounts[role] ?? (await connectRole(role));
    accounts[role] = acc;
    if (role !== "rogue") await ensureKemKey(acc);
  }

  // 3. Create the rollup.
  const existing = await rdk.rest.getRollup(ROLLUP_ID).catch((e) => (isRestNotFound(e) ? undefined : Promise.reject(e)));
  if (!existing) {
    const params = await rdk.rest.getParams();
    const res = await operator.rollup.createRollup({
      rollupId: ROLLUP_ID,
      profile: "custom",
      vmType: "custom",
      stakeAmount: params.minStakeForRollup,
      sequencing: "based",
      executionVm: "qledger-v1",
    });
    log(`rollup ${ROLLUP_ID} created ${res.transactionHash} (code ${res.code})`);
  } else log(`rollup ${ROLLUP_ID} exists`);

  // 4. Bond the operator (honest submitter) and the rogue (fraud drill).
  // The rogue is bonded only for a fraud drill (BOND_ROGUE=1): its bond is slashed every time.
  for (const role of (process.env.BOND_ROGUE ? ["operator", "rogue"] : ["operator"]) as ("operator" | "rogue")[]) {
    const acc = accounts[role]!;
    const bond = await rdk.rest.getSubmitterBond(ROLLUP_ID, acc.address);
    if (BigInt(bond.amount) >= 1_000_000_000n) continue;
    const res = await acc.rollup.bondRollupSubmitter({ rollupId: ROLLUP_ID, amount: 1_000_000_000n });
    log(`${role} bonded 1,000 QOR ${res.transactionHash}`);
  }

  for (const role of ROLES) {
    const acc = accounts[role];
    if (acc) log(`${role.padEnd(10)} ${acc.address} ${await balanceQor(acc.address)} QOR`);
  }
}

await main();

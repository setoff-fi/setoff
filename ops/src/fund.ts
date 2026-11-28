// Moves test QOR from the funding account to the addresses given on the command line.
// Usage: tsx src/fund.ts <qor1 address>=<QOR amount> ...
import { toBase } from "@qorechain/sdk";
import { connect, balanceQor } from "./chain.ts";

const transfers = process.argv.slice(2).map((arg) => {
  const [to, qor] = arg.split("=");
  if (!to?.startsWith("qor1") || !(Number(qor) > 0)) throw new Error(`bad transfer "${arg}"`);
  return { to, qor };
});

const funding = await connect(process.env.FUNDING_SEED ?? "funding");
console.log(`funding ${funding.address}: ${await balanceQor(funding.address)} QOR`);
for (const { to, qor } of transfers) {
  const res = await funding.tx.bankSend(to, [{ denom: "uqor", amount: toBase(qor) }]);
  console.log(`sent ${qor} QOR to ${to}: ${res.transactionHash} (code ${res.code})`);
}
console.log(`funding left: ${await balanceQor(funding.address)} QOR`);

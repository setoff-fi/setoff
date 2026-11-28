// Epoch 6 on ClearingCourt v4 (pinned keys, lock, court-bound co-signatures, pull payments), driven on the chain clocks:
//   settleBy            → claims against member-a (paid) and member-c (did not pay)
//   batch final         → both watchtowers attest member-a's payment; the claim is disproved with 2 attestations;
//                         a lying watchtower alone signs a PAID for member-c's unpaid net: the court refuses it
//   dispute window      → the claim against member-c is executed from its margin
import { execFileSync } from "node:child_process";
import { type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, encodePaid, evmAddress, sign } from "@setoff/core";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { getJson, connectRole } from "./chain.ts";
import { COURT, pub } from "./court.ts";
import { relayerAccount } from "./evm.ts";
import { replayAs, ROLLUP_ID } from "./epoch.ts";
import { log, sleep } from "./util.ts";

const EPOCH = process.env.EPOCH ?? "6";
const BATCH = Number(process.env.BATCH ?? 11);
const run = (...args: string[]) => {
  log(`$ ${args.join(" ")}`);
  try {
    process.stdout.write(execFileSync("npx", ["tsx", ...args], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", env: { ...process.env } }));
  } catch (e) {
    process.stdout.write(String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? "").split("\n").slice(-5).join("\n") + "\n");
  }
};
const finalized = async (i: number) => (await getJson<{ batch?: { status: string } }>(`/qorechain/rdk/v1/batch/${ROLLUP_ID}/${i}`))?.batch?.status === "finalized";
async function until(what: string, cond: () => Promise<boolean> | boolean) {
  log(`waiting: ${what}`);
  while (!(await cond())) await sleep(30_000);
}

const r0 = await replayAs("watchtower");
const v0 = r0.epochs.get(BigInt(EPOCH))!;
const st = v0.agreed!;
const settleBy = Number(v0.opening!.settleBy);
const memberC = (await import("./keys.ts")).roleKeys;
const cAddr = (await memberC("member-c")).address;
const unpaid = st.statement.payments.findIndex((p) => p.debtor === cAddr);
const paidIdx = st.statement.payments.findIndex((p) => p.debtor !== cAddr);
log(`epoch ${EPOCH}: payment #${paidIdx} was paid, payment #${unpaid} (member-c) was not; settleBy ${new Date(settleBy * 1000).toISOString()}`);

await until("settleBy", () => Date.now() / 1000 > settleBy + 15);
run("src/court.ts", "claim", EPOCH, String(paidIdx));
run("src/court.ts", "claim", EPOCH, String(unpaid));
const claimAt = Date.now();

await until(`batch ${BATCH} final (the paid debtor)`, () => finalized(BATCH));
run("src/watchtower.ts");
process.env.WATCHTOWER_ROLE = "watchtower-2";
run("src/watchtower.ts");
delete process.env.WATCHTOWER_ROLE;
run("src/court.ts", "disprove", EPOCH, String(paidIdx));

// The lying watchtower: watchtower-2 signs a PAID for member-c's unpaid payment, never posted to the inbox. With a
// quorum of two, one signature cannot cancel the claim.
{
  const w2 = await connectRole("watchtower-2");
  const msg = encodePaid({ statementHash: st.hash, index: unpaid, batchIndex: BigInt(BATCH) });
  const sig = sign(w2.pqcKeypair.secretKey, msg);
  const claimId = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "claimIdOf", args: [`0x${bytesToHex(st.hash)}` as Hex, unpaid] })) as Hex;
  const relayer = privateKeyToAccount((await relayerAccount()).privateKey as Hex);
  try {
    await pub.simulateContract({ address: COURT, abi: clearingCourtAbi, functionName: "disprove", args: [claimId, `0x${bytesToHex(msg)}`, [evmAddress(w2.address)], [`0x${bytesToHex(sig)}`]], account: relayer });
    log("LYING WATCHTOWER: disprove with one signature ACCEPTED (unexpected)");
  } catch (e) {
    log(`lying watchtower: disprove of member-c's claim with watchtower-2's lone signature reverted: ${(e as Error).message.match(/QuorumNotMet\([^)]*\)|[A-Z][A-Za-z]+\([^)]*\)/)?.[0] ?? (e as Error).message.slice(0, 100)}`);
  }
}
run("src/court.ts", "status");

await until("dispute window of the claim against member-c", () => Date.now() > claimAt + 4_260_000);
run("src/court.ts", "execute", EPOCH, String(unpaid));
run("src/court.ts", "status");
run("src/court.ts", "collect", "member-a");
run("src/court.ts", "status");
log("timeline 3 done");

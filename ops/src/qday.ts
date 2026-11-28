// Q-Day twin: what an attacker who can turn a public key into its private key (a large quantum computer running
// Shor's algorithm) does to a classical contract, and what it does to Setoff. Runs on qorechain-diana.
//
// The quantum step is SIMULATED: the demo member's secp256k1 private key is deliberately drawn below 2^40, so a
// classical baby-step giant-step search recovers it from the public key in seconds. A real secp256k1 key is 256 bits;
// Shor's algorithm would recover it the same way, which is the point.
//
//   tsx src/qday.ts          (needs deployments.classicalTwin; writes evidence/qday-twin.json)
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createWalletClient, decodeFunctionData, http, parseEther, formatEther, recoverPublicKey, keccak256, type Hex } from "viem";
import { privateKeyToAccount, publicKeyToAddress } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { SigningStargateClient } from "@cosmjs/stargate";
import { DirectSecp256k1Wallet } from "@cosmjs/proto-signing";
import { deriveNativeAccount } from "@qorechain/sdk";
import { bytesToHex, evmAddress, withdrawMessage } from "@setoff/core";
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { CHAIN_ID, client } from "./chain.ts";
import { COURT, pub } from "./court.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import { loadMnemonic, roleKeys } from "./keys.ts";
import { log } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const TWIN = dep.classicalTwin?.address as Hex;
if (!TWIN) throw new Error("deploy contracts/demo/ClassicalTwinCourt.sol first and set deployments.classicalTwin");
const twinAbi = JSON.parse(readFileSync(`${root}contracts/out/ClassicalTwinCourt.sol/ClassicalTwinCourt.json`, "utf8")).abi;

const relayer = privateKeyToAccount((await relayerAccount()).privateKey as Hex);
const wallet = createWalletClient({ chain: pub.chain, transport: http(EVM_RPC), account: relayer });
const out: Record<string, unknown> = { twin: TWIN, court: COURT };

async function send(address: Hex, abi: unknown, functionName: string, args: unknown[], value?: bigint) {
  const { request } = await pub.simulateContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, account: relayer, ...(value ? { value } : {}) });
  const hash = await wallet.writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  log(`${functionName} → ${hash} (${rc.status}, gas ${rc.gasUsed})`);
  return hash;
}

const sigParts = (sig: Hex) => ({ r: `0x${sig.slice(2, 66)}` as Hex, s: `0x${sig.slice(66, 130)}` as Hex, v: parseInt(sig.slice(130, 132), 16) });

// ---------------------------------------------------------------- 1. a classical member with a weak key
const STATE = join(homedir(), ".config", "setoff", "qday-weak-key.json");
let weak: bigint;
if (existsSync(STATE)) weak = BigInt(JSON.parse(readFileSync(STATE, "utf8")).k);
else {
  weak = (1n << 39n) + (BigInt(`0x${randomBytes(5).toString("hex")}`) % (1n << 39n)); // in [2^39, 2^40)
  writeFileSync(STATE, JSON.stringify({ k: weak.toString(), note: "deliberately weak demo key (< 2^40)" }), { mode: 0o600 });
}
const memberKey = `0x${weak.toString(16).padStart(64, "0")}` as Hex;
const member = privateKeyToAccount(memberKey);
log(`demo member ${member.address} (secp256k1 key deliberately below 2^40)`);
out.member = member.address;

const twinRead = (fn: string, args: unknown[]) => pub.readContract({ address: TWIN, abi: twinAbi, functionName: fn as never, args: args as never });

if (((await twinRead("marginOf", [member.address])) as bigint) === 0n) {
  out.deposit = await send(TWIN, twinAbi, "depositMargin", [member.address], parseEther("5"));
}

// ---------------------------------------------------------------- 2. the member uses its key once (public key exposed)
let exposingTx: Hex | undefined = dep.classicalTwin?.exposingTx;
if (((await twinRead("nonceOf", [member.address])) as bigint) === 0n) {
  const amount = parseEther("1");
  const d = (await twinRead("digest", [member.address, amount, member.address, 0n])) as Hex;
  // The contract digest already includes the EIP-191 prefix; the member signs that 32-byte digest.
  const raw = secp256k1.sign(Buffer.from(d.slice(2), "hex"), Buffer.from(memberKey.slice(2), "hex"), { prehash: false, format: "recovered" } as never) as unknown as Uint8Array;
  const rec = raw[0], rs = raw.slice(1);
  exposingTx = await send(TWIN, twinAbi, "withdraw", [member.address, amount, member.address, 0n, rec + 27, `0x${bytesToHex(rs.slice(0, 32))}`, `0x${bytesToHex(rs.slice(32))}`]);
}
out.exposingTx = exposingTx;

// ---------------------------------------------------------------- 3. the attacker: public key → private key → drain
const t0 = Date.now();
const tx = await pub.getTransaction({ hash: exposingTx! });
const call = decodeFunctionData({ abi: twinAbi, data: tx.input }) as unknown as { args: [Hex, bigint, Hex, bigint, number, Hex, Hex] };
const [m, amt, to, nonce, v, r, s] = call.args;
const digest = (await twinRead("digest", [m, amt, to, nonce])) as Hex;
const pubKey = await recoverPublicKey({ hash: digest, signature: `${r}${s.slice(2)}${(v === 27 ? 0 : 1).toString(16).padStart(2, "0")}` as Hex });
if (publicKeyToAddress(pubKey).toLowerCase() !== member.address.toLowerCase()) throw new Error("public key recovery failed");
log(`attacker read the member's public key from its first withdrawal (${exposingTx})`);

/** Baby-step giant-step for k < 2^bits with k·G = Q. */
function bsgs(Q: ReturnType<typeof secp256k1.Point.fromHex>, bits: number): bigint {
  const P = secp256k1.Point;
  const m = 1n << BigInt(Math.ceil(bits / 2));
  const table = new Map<string, number>();
  let B = P.ZERO;
  for (let j = 0; j < Number(m); j++) {
    table.set(B.toAffine().x.toString(36), j);
    B = B.add(P.BASE);
  }
  const step = P.BASE.multiply(m).negate();
  let G = Q;
  for (let i = 0n; i < m; i++) {
    const j = table.get(G.toAffine().x.toString(36));
    if (j !== undefined) {
      for (const k of [i * m + BigInt(j), i * m - BigInt(j)]) if (k > 0n && P.BASE.multiply(k).equals(Q)) return k;
    }
    G = G.add(step);
  }
  throw new Error("not found");
}
const recovered = bsgs(secp256k1.Point.fromHex(pubKey.slice(2)), 40);
const seconds = (Date.now() - t0) / 1000;
if (recovered !== weak) throw new Error("wrong key recovered");
log(`attacker recovered the private key in ${seconds.toFixed(1)} s`);
out.recoverySeconds = seconds;

const attacker = `0x${keccak256("0x5e70ff" as Hex).slice(26)}` as Hex; // an address the attacker controls in the story
const left = (await twinRead("marginOf", [member.address])) as bigint;
if (left > 0n) {
  const n = (await twinRead("nonceOf", [member.address])) as bigint;
  const d = (await twinRead("digest", [member.address, left, attacker, n])) as Hex;
  const raw = secp256k1.sign(Buffer.from(d.slice(2), "hex"), Buffer.from(recovered.toString(16).padStart(64, "0"), "hex"), { prehash: false, format: "recovered" } as never) as unknown as Uint8Array;
  out.drainTx = await send(TWIN, twinAbi, "withdraw", [member.address, left, attacker, n, raw[0] + 27, `0x${bytesToHex(raw.slice(1, 33))}`, `0x${bytesToHex(raw.slice(33))}`]);
  out.drained = formatEther(left);
  log(`classical twin drained: ${formatEther(left)} QOR moved to ${attacker} with the recovered key`);
}
out.attacker = attacker;

// ---------------------------------------------------------------- 4. the same attacker against Setoff
// The attacker holds member-a's secp256k1 key (here we simply use it) and signs member-a's margin withdrawal with it.
const mnemonic = loadMnemonic();
const a = await roleKeys("member-a");
const aNative = await deriveNativeAccount(mnemonic, { accountIndex: a.index });
const memberA = evmAddress(a.address);
const n = (await pub.readContract({ address: COURT, abi: clearingCourtAbi, functionName: "withdrawNonce", args: [memberA] })) as bigint;
const msg = withdrawMessage({ chainId: CHAIN_ID, rollupId: dep.rollupId, court: COURT, member: memberA, amountWei: parseEther("40"), nonce: n });
const ecdsa = secp256k1.sign(Buffer.from(keccak256(`0x${bytesToHex(msg)}`).slice(2), "hex"), aNative.privateKey, { prehash: false, format: "recovered" } as never) as unknown as Uint8Array;
try {
  await pub.simulateContract({ address: COURT, abi: clearingCourtAbi, functionName: "requestWithdrawal", args: [memberA, parseEther("40"), n, `0x${bytesToHex(ecdsa)}`], account: relayer });
  out.courtResult = "ACCEPTED (unexpected)";
} catch (e) {
  out.courtResult = (e as Error).message.match(/BadMemberSignature|[A-Z][A-Za-z]+\(\)/)?.[0] ?? (e as Error).message.slice(0, 120);
}
log(`ClearingCourt v4, member-a's 40 QOR margin withdrawal signed with member-a's stolen secp256k1 key: ${out.courtResult}`);

// The native lane: a transaction signed with the stolen secp256k1 key alone (no ML-DSA-87 half).
const native = await SigningStargateClient.connectWithSigner(client.network.endpoints.rpc, await DirectSecp256k1Wallet.fromKey(aNative.privateKey, "qor"));
try {
  const res = await native.sendTokens(a.address, a.address, [{ denom: "uqor", amount: "1" }], { amount: [{ denom: "uqor", amount: "60000" }], gas: "400000" });
  out.nativeResult = `code ${res.code}: ${res.rawLog ?? ""}`.slice(0, 300);
} catch (e) {
  out.nativeResult = (e as Error).message.slice(0, 300);
}
log(`native lane, MsgSend from member-a signed with secp256k1 only: ${out.nativeResult}`);

writeFileSync(`${root}evidence/qday-twin.json`, JSON.stringify(out, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
log("wrote evidence/qday-twin.json");

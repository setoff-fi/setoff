// Post-quantum key rotation for Setoff courts (docs/PROTOCOL.md §3.14): an account rotates its ML-DSA-87 key on
// QoreChain (MsgRotatePQCKey, both keys sign), then re-pins it in MemberKeys for a court from an epoch on, with the OLD
// key's signature of "SETOFF/v1/rotate" | court | account | oldKeyHash | newKeyHash | effectiveEpoch. MemberKeys
// checks that signature with pqcVerify and the new key with pqcKeyStatus (registered, ML-DSA-87, possession proven).
//
//   npm run rotate -- message <court 0x…> <account qor1…|0x…> <oldKeyHash> <newKeyHash> <effectiveEpoch>
//       prints the 128-byte rotation message to sign with the old key
//   npm run rotate -- status <account qor1…|0x…> [court 0x…]
//       the account's pins in MemberKeys (base, rotations, current) and its registry key
//   npm run rotate -- submit <court> <account> <oldKeyHex file> <oldSig hex file> <effectiveEpoch>
//       relays a rotation the account signed elsewhere (the relayer authorizes nothing: MemberKeys checks the signature)
//   npm run rotate -- demo
//       the on-chain demo with a THROWAWAY account (its own fresh seed, ~/.config/setoff/rotation-test.mnemonic):
//       register K1, enrol it for the live court, rotate K1 -> K2 on QoreChain, a refused re-pin signed by K2, the
//       accepted re-pin signed by K1, a refused replay, and the reads (old key before the epoch, new key from it).
//       Writes evidence/key-rotation.json. Never touches the operator's, members' or watchtowers' keys.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, defineChain, http, parseAbi, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { derivePqcCanonical, deriveNativeAccount, generatePqcKeypair, pqcSign, rotatePqcKeyMsg, rotationSignBytes, toBase } from "@qorechain/sdk";
import { bytesToHex, evmAddress, hexToBytes, keyHash, rotateMessage, signRotation } from "@setoff/core";
import { CHAIN_ID, balanceQor, connect } from "./chain.ts";
import { EVM_RPC, relayerAccount } from "./evm.ts";
import { loadMnemonic, pqcGeneration, pqcKeyGeneration, roleKeys, roleSeed, setPqcGeneration, type Role } from "./keys.ts";
import { log, sleep } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${root}deployments/qorechain-diana.json`, "utf8"));
const chain = defineChain({ id: 9800, name: "qorechain-diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
// ≤ 2 requests/s to the public endpoints: viem's retries back off, receipts are polled every 2 s, steps pause.
const transport = http(EVM_RPC, { retryCount: 6, retryDelay: 1_000 });
const pub = createPublicClient({ chain, transport, pollingInterval: 2_000 });
const PAUSE = 600;

const ART = `${root}contracts/out/MemberKeys.sol/MemberKeys.json`;
const abi = existsSync(ART) ? JSON.parse(readFileSync(ART, "utf8")).abi : parseAbi([
  "function enroll(address,address) returns (bytes32)",
  "function rotate(address,address,bytes,uint64,bytes) returns (bytes32)",
  "function noteEpoch(address,bytes32)",
  "function rotateMessage(address,address,bytes32,bytes32,uint64) pure returns (bytes)",
  "function baseKeyHashOf(address,address) view returns (bytes32)",
  "function currentKeyHash(address,address) view returns (bytes32)",
  "function keyHashAt(address,address,uint64) view returns (bytes32)",
  "function keyHashFor(address,address,uint64,uint64) view returns (bytes32)",
  "function verifyAt(address,address,uint64,uint64,bytes,bytes,bytes) view returns (bool)",
  "function rotationCount(address,address) view returns (uint256)",
  "function epochFloor(address) view returns (uint64)",
]);
const keyStatusAbi = parseAbi(["function pqcKeyStatus(address) view returns (bool, uint8, bytes, bool)"]);
const verifierAbi = parseAbi(["function proven(bytes32) view returns (bool, uint256, uint64, uint32, uint64)"]);
const courtAbi = parseAbi(["function keyHashOf(address) view returns (bytes32)", "function nettingVerifier() view returns (address)"]);

const MK = () => {
  const a = dep.memberKeys?.address as Hex | undefined;
  if (!a) throw new Error("MemberKeys is not deployed (npm run rotate:deploy)");
  return a;
};
const asEvm = (a: string) => (a.startsWith("0x") ? a : evmAddress(a)).toLowerCase() as Hex;
const h0x = (b: Uint8Array) => `0x${bytesToHex(b)}` as Hex;
const read = async <T>(functionName: string, args: unknown[]) => {
  await sleep(PAUSE);
  return pub.readContract({ address: MK(), abi, functionName, args } as never) as Promise<T>;
};

async function registryKey(account: Hex): Promise<Uint8Array | undefined> {
  await sleep(PAUSE);
  const [registered, algorithm, key, proven] = await pub.readContract({ address: "0x0000000000000000000000000000000000000a02", abi: keyStatusAbi, functionName: "pqcKeyStatus", args: [account] });
  return registered && algorithm === 1 && proven ? hexToBytes(key.slice(2)) : undefined;
}

/** The custom error a call reverts with (MemberKeys' errors), from an eth_call at the latest block. */
async function revertOf(functionName: string, args: unknown[], from: Hex): Promise<string | undefined> {
  await sleep(PAUSE);
  try {
    await pub.simulateContract({ address: MK(), abi, functionName, args, account: from } as never);
    return undefined;
  } catch (e) {
    const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
    if (r instanceof ContractFunctionRevertedError) return r.data?.errorName ?? r.signature ?? r.shortMessage;
    throw e;
  }
}

async function relayer() {
  const acc = await relayerAccount();
  const wallet = createWalletClient({ chain, transport, account: privateKeyToAccount(acc.privateKey as Hex) });
  /** Sends with an explicit gas limit (no estimate), so a refused call is mined and its revert is on chain. */
  const send = async (functionName: string, args: unknown[], gas: bigint) => {
    await sleep(PAUSE);
    const hash = await wallet.writeContract({ address: MK(), abi, functionName, args, gas, chain } as never);
    const rc = await pub.waitForTransactionReceipt({ hash });
    return { tx: hash, status: rc.status, gasUsed: String(rc.gasUsed), block: Number(rc.blockNumber) };
  };
  return { evm: acc.evm.toLowerCase() as Hex, send };
}

/** The latest epoch proven on `court`'s netting verifier among the evidence files, for MemberKeys' epoch floor. */
async function latestProven(court: Hex): Promise<{ epoch: number; statementHash: Hex } | undefined> {
  await sleep(PAUSE);
  const verifier = await pub.readContract({ address: court, abi: courtAbi, functionName: "nettingVerifier" });
  const dir = `${root}evidence/stark`;
  const files = readdirSync(dir).filter((f) => /^onchain-epoch-\d+\.json$/.test(f)).sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]));
  for (const f of files) {
    const { statementHash } = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as { statementHash?: Hex };
    if (!statementHash) continue;
    await sleep(PAUSE);
    const [ok, , epoch] = await pub.readContract({ address: verifier, abi: verifierAbi, functionName: "proven", args: [statementHash] });
    if (ok) return { epoch: Number(epoch), statementHash };
  }
  return undefined;
}

async function status(account: string, court: Hex) {
  const a = asEvm(account);
  const [base, current, count, floor] = await Promise.all([
    read<Hex>("baseKeyHashOf", [court, a]), read<Hex>("currentKeyHash", [court, a]), read<bigint>("rotationCount", [court, a]), read<bigint>("epochFloor", [court]),
  ]);
  const reg = await registryKey(a);
  return { court, account: a, base, current, rotations: Number(count), epochFloor: Number(floor), registryKeyHash: reg ? h0x(keyHash(reg)) : null };
}

// ---------------------------------------------------------------- the demo

async function demo() {
  const court = String(dep.clearingCourt).toLowerCase() as Hex;
  // A fresh seed of its own, created on first run (mode 600), never printed; no other role derives from it.
  const SEED = "rotation-test";
  const mnemonic = loadMnemonic(SEED);
  const native = await deriveNativeAccount(mnemonic, { accountIndex: 0 });
  const member = native.address;
  const m20 = asEvm(member);
  if (Object.values({ ...dep.members, operator: dep.operator, watchtower: dep.watchtower, observer: dep.observer }).includes(member)) throw new Error("the test account is a Setoff role");
  const k1 = derivePqcCanonical(member, mnemonic);
  const k2 = generatePqcKeypair(createHash("sha256").update("setoff/rotation-test/key/1/").update(mnemonic).digest());
  const h1 = h0x(keyHash(k1.publicKey));
  const h2 = h0x(keyHash(k2.publicKey));
  log(`test account ${member} (${m20}); K1 ${h1.slice(0, 18)}…, K2 ${h2.slice(0, 18)}…; court ${court}; MemberKeys ${MK()}`);
  const out: Record<string, unknown> = { court, memberKeys: MK(), account: member, account20: m20, k1KeyHash: h1, k2KeyHash: h2, steps: [] as unknown[] };
  const step = (s: Record<string, unknown>) => {
    (out.steps as unknown[]).push(s);
    log(JSON.stringify(s));
  };

  // 1. Fund the throwaway account for its two native transactions (key registration and rotation).
  if ((await balanceQor(member)) < 1) {
    const funding = await connect(process.env.FUNDING_SEED ?? "funding");
    const res = await funding.tx.bankSend(member, [{ denom: "uqor", amount: toBase("3") }]);
    step({ step: "fund", qor: 3, tx: res.transactionHash });
    await sleep(3_000);
  }

  // 2. Register K1 (ML-DSA-87 with proof of possession) unless the registry already holds K1 or K2.
  let reg = await registryKey(m20);
  const regHash = reg ? h0x(keyHash(reg)) : undefined;
  let acct: Awaited<ReturnType<typeof connect>> | undefined;
  if (!reg) {
    acct = await connect(SEED, 0, mnemonic); // registers K1 (the canonical address-bound key) on first use
    reg = await registryKey(m20);
    step({ step: "register K1 on QoreChain (MsgRegisterPQCKey with proof of possession)", registryKeyHash: reg ? h0x(keyHash(reg)) : null });
  } else step({ step: "registry key", registryKeyHash: regHash });

  const rel = await relayer();

  // 3. Enrol: MemberKeys pins K1 for (court, account); the court itself has no pin for an outside account.
  await sleep(PAUSE);
  const courtPin = await pub.readContract({ address: court, abi: courtAbi, functionName: "keyHashOf", args: [m20] });
  out.courtPin = courtPin;
  if ((await read<Hex>("baseKeyHashOf", [court, m20])) === `0x${"0".repeat(64)}`) {
    if (h0x(keyHash(reg!)) !== h1) throw new Error("enrolment would pin a key other than K1");
    step({ step: "enroll (pins K1 from pqcKeyStatus)", ...(await rel.send("enroll", [court, m20], 300_000n)) });
  }

  // 4. Epoch floor: the latest epoch the court's verifier proved; a rotation can only take effect after it.
  const lp = await latestProven(court);
  if (lp) {
    const floor = Number(await read<bigint>("epochFloor", [court]));
    if (floor < lp.epoch) step({ step: `noteEpoch (epoch ${lp.epoch} proven on the court's verifier)`, statementHash: lp.statementHash, ...(await rel.send("noteEpoch", [court, lp.statementHash], 200_000n)) });
  }
  const floor = Number(await read<bigint>("epochFloor", [court]));
  const rotations = Number(await read<bigint>("rotationCount", [court, m20]));
  const effectiveEpoch = BigInt(process.env.EFFECTIVE_EPOCH ?? floor + 2);
  out.epochFloor = floor;

  // 5. Rotate K1 -> K2 on QoreChain: MsgRotatePQCKey, both keys sign the chain's rotation bytes, hybrid-signed with K1.
  if (h0x(keyHash((await registryKey(m20))!)) === h1) {
    acct ??= await connect(SEED, 0, mnemonic);
    const sb = new TextEncoder().encode(rotationSignBytes(CHAIN_ID, 1, member, k1.publicKey, k2.publicKey));
    const msg = rotatePqcKeyMsg({ sender: member, oldPublicKey: k1.publicKey, newPublicKey: k2.publicKey, oldSignature: pqcSign(k1.secretKey, sb), newSignature: pqcSign(k2.secretKey, sb) });
    const res = await acct.tx.signAndBroadcast([msg], "auto");
    step({ step: "rotate K1 -> K2 on QoreChain (MsgRotatePQCKey)", tx: res.transactionHash, height: Number(res.height) });
    for (let i = 0; i < 20; i++) {
      await sleep(3_000);
      const k = await registryKey(m20);
      if (k && h0x(keyHash(k)) === h2) break;
    }
  }
  const now = await registryKey(m20);
  if (!now || h0x(keyHash(now)) !== h2) throw new Error("pqcKeyStatus does not return K2 yet");
  step({ step: "pqcKeyStatus returns K2 (registered, ML-DSA-87, possession proven)", registryKeyHash: h2 });

  if (rotations === 0) {
    // 6. Refused: the re-pin signed by K2 (the new key) instead of K1. MemberKeys reverts BadOldKeySignature.
    const forged = signRotation({ court, member, oldPublicKey: k1.publicKey, oldSecretKey: k2.secretKey, newPublicKey: k2.publicKey, effectiveEpoch });
    const args = [court, m20, h0x(k1.publicKey), effectiveEpoch, h0x(forged.signature)];
    const reason = await revertOf("rotate", args, rel.evm);
    if (reason !== "BadOldKeySignature") throw new Error(`the forged re-pin should be refused with BadOldKeySignature, got ${reason}`);
    step({ step: "REFUSED: re-pin signed by K2, not the pinned K1", expected: reason, ...(await rel.send("rotate", args, 3_000_000n)) });

    // 7. Accepted: the re-pin signed by K1, effective from `effectiveEpoch`.
    const good = signRotation({ court, member, oldPublicKey: k1.publicKey, oldSecretKey: k1.secretKey, newPublicKey: k2.publicKey, effectiveEpoch });
    const onchainMsg = await read<Hex>("rotateMessage", [court, m20, h1, h2, effectiveEpoch]);
    if (onchainMsg.toLowerCase() !== h0x(good.message)) throw new Error("core's rotation message differs from MemberKeys.rotateMessage");
    const goodArgs = [court, m20, h0x(k1.publicKey), effectiveEpoch, h0x(good.signature)];
    const pre = await revertOf("rotate", goodArgs, rel.evm);
    if (pre) throw new Error(`the valid re-pin would revert: ${pre}`);
    const ok = await rel.send("rotate", goodArgs, 3_000_000n);
    if (ok.status !== "success") throw new Error(`rotate failed ${ok.tx}`);
    step({ step: `ACCEPTED: re-pin signed by K1, K2 from epoch ${effectiveEpoch}`, message: h0x(good.message), ...ok });

    // 8. Refused: the same valid message replayed: K1 is no longer the pin (OldKeyMismatch).
    const replay = await revertOf("rotate", goodArgs, rel.evm);
    if (replay !== "OldKeyMismatch") throw new Error(`the replay should be refused with OldKeyMismatch, got ${replay}`);
    step({ step: "REFUSED: the accepted message replayed", expected: replay, ...(await rel.send("rotate", goodArgs, 3_000_000n)) });
  }

  // 9. Reads: which key the court's statements are judged against, by epoch.
  const r = await read<{ effectiveEpoch: bigint; at: bigint; keyHash: Hex }>("rotationAt", [court, m20, 0n]);
  const e = r.effectiveEpoch;
  const probe = new TextEncoder().encode("SETOFF/v1/stmt key-rotation probe");
  const [before, from, current] = await Promise.all([read<Hex>("keyHashAt", [court, m20, e - 1n]), read<Hex>("keyHashAt", [court, m20, e]), read<Hex>("currentKeyHash", [court, m20])]);
  const v = async (ep: bigint, k: { publicKey: Uint8Array; secretKey: Uint8Array }) =>
    read<boolean>("verifyAt", [court, m20, ep, 0n, h0x(k.publicKey), h0x(pqcSign(k.secretKey, probe)), h0x(probe)]);
  out.reads = {
    rotation: { effectiveEpoch: Number(e), recordedAt: Number(r.at), keyHash: r.keyHash },
    keyHashAtBefore: { epoch: Number(e - 1n), keyHash: before, isK1: before === h1 },
    keyHashAtFrom: { epoch: Number(e), keyHash: from, isK2: from === h2 },
    currentKeyHash: current,
    verifyAt: {
      k2AtEffectiveEpoch: await v(e, k2), k1AtEffectiveEpoch: await v(e, k1),
      k1BeforeEffectiveEpoch: await v(e - 1n, k1), k2BeforeEffectiveEpoch: await v(e - 1n, k2),
    },
  };
  log(JSON.stringify(out.reads));
  out.recordedAt = new Date().toISOString();
  const file = `${root}evidence/key-rotation.json`;
  const prev = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  if (prev?.steps?.length && (out.steps as unknown[]).length <= 2) out.steps = prev.steps; // a re-run of the reads keeps the recorded transactions
  writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  log(`wrote ${file}`);
}

// ---------------------------------------------------------------- a member's rotation, enforced by court v10

/**
 * `rotate member <role> <effectiveEpoch>`: a trading member (its own seed) rotates its ML-DSA-87 key from generation g
 * to g + 1 (keys.ts pqcKeyGeneration) on QoreChain (MsgRotatePQCKey), re-pins it in MemberKeys for court v10 from
 * `effectiveEpoch` (signed by the old key), and stores the old key in DebtorSignatures (rememberKey) so signatures of
 * earlier epochs stay checkable. From then on the role signs with generation g + 1 (~/.config/setoff/<role>.pqc-generation).
 * Writes evidence/key-rotation-v10.json.
 */
async function memberRotation(role: Role, effectiveEpoch: bigint) {
  const court = String(dep.clearingCourtV10?.address ?? "").toLowerCase() as Hex;
  if (!court || court !== String(dep.clearingCourt).toLowerCase()) throw new Error("court v10 is not the live court");
  const { mnemonic, index } = roleSeed(role);
  const member = (await roleKeys(role)).address;
  const m20 = asEvm(member);
  const g = pqcGeneration(role);
  const kOld = pqcKeyGeneration(member, mnemonic, g), kNew = pqcKeyGeneration(member, mnemonic, g + 1);
  const hOld = h0x(keyHash(kOld.publicKey)), hNew = h0x(keyHash(kNew.publicKey));
  const out: Record<string, unknown> = { court, memberKeys: MK(), role, member, evm: m20, oldGeneration: g, oldKeyHash: hOld, newKeyHash: hNew, effectiveEpoch: Number(effectiveEpoch), steps: [] };
  const step = (s: Record<string, unknown>) => {
    (out.steps as unknown[]).push(s);
    log(JSON.stringify(s));
  };
  const pin = await read<Hex>("currentKeyHash", [court, m20]);
  if (pin !== hOld) throw new Error(`${role}: MemberKeys' current key for court v10 is ${pin}, not generation ${g} (${hOld})`);
  // 1. MsgRotatePQCKey on QoreChain, hybrid-signed with the old key; both keys sign the chain's rotation bytes.
  if (h0x(keyHash((await registryKey(m20))!)) === hOld) {
    const acct = await connect("testnet", index, mnemonic, g);
    const sb = new TextEncoder().encode(rotationSignBytes(CHAIN_ID, 1, member, kOld.publicKey, kNew.publicKey));
    const msg = rotatePqcKeyMsg({ sender: member, oldPublicKey: kOld.publicKey, newPublicKey: kNew.publicKey, oldSignature: pqcSign(kOld.secretKey, sb), newSignature: pqcSign(kNew.secretKey, sb) });
    const res = await acct.tx.signAndBroadcast([msg], "auto");
    if (res.code) throw new Error(`MsgRotatePQCKey failed: ${res.rawLog}`);
    step({ step: `MsgRotatePQCKey generation ${g} -> ${g + 1} on QoreChain`, tx: res.transactionHash, height: Number(res.height) });
    for (let i = 0; i < 20; i++) {
      await sleep(3_000);
      const k = await registryKey(m20);
      if (k && h0x(keyHash(k)) === hNew) break;
    }
  }
  const now = await registryKey(m20);
  if (!now || h0x(keyHash(now)) !== hNew) throw new Error("pqcKeyStatus does not return the new key yet");
  setPqcGeneration(role, g + 1);
  step({ step: "pqcKeyStatus returns the new key (registered, ML-DSA-87, possession proven)", registryKeyHash: hNew });
  // 2. Re-pin in MemberKeys for court v10, signed by the OLD key.
  const rel = await relayer();
  const good = signRotation({ court, member, oldPublicKey: kOld.publicKey, oldSecretKey: kOld.secretKey, newPublicKey: kNew.publicKey, effectiveEpoch });
  const goodArgs = [court, m20, h0x(kOld.publicKey), effectiveEpoch, h0x(good.signature)];
  const pre = await revertOf("rotate", goodArgs, rel.evm);
  if (pre) throw new Error(`MemberKeys would refuse the rotation: ${pre}`);
  const ok = await rel.send("rotate", goodArgs, 3_000_000n);
  if (ok.status !== "success") throw new Error(`rotate failed ${ok.tx}`);
  step({ step: `MemberKeys.rotate for court v10: generation ${g + 1} from epoch ${effectiveEpoch}, signed by generation ${g}`, message: h0x(good.message), ...ok });
  // 3. The old key, stored by hash for signatures of earlier epochs.
  const sigs = dep.debtorSignatures.address as Hex;
  await sleep(PAUSE);
  const acc = await relayerAccount();
  const wallet = createWalletClient({ chain, transport, account: privateKeyToAccount(acc.privateKey as Hex) });
  const kh = await wallet.writeContract({ address: sigs, abi: parseAbi(["function rememberKey(bytes) returns (bytes32)"]), functionName: "rememberKey", args: [h0x(kOld.publicKey)], gas: 1_500_000n, chain });
  const krc = await pub.waitForTransactionReceipt({ hash: kh });
  step({ step: "DebtorSignatures.rememberKey(old key)", tx: kh, status: krc.status });
  const [before, from] = await Promise.all([read<Hex>("keyHashAt", [court, m20, effectiveEpoch - 1n]), read<Hex>("keyHashAt", [court, m20, effectiveEpoch])]);
  out.reads = { keyHashAtBefore: { epoch: Number(effectiveEpoch - 1n), keyHash: before, isOld: before === hOld }, keyHashAtFrom: { epoch: Number(effectiveEpoch), keyHash: from, isNew: from === hNew } };
  out.recordedAt = new Date().toISOString();
  writeFileSync(`${root}evidence/key-rotation-v10.json`, JSON.stringify(out, null, 2) + "\n");
  log(`wrote evidence/key-rotation-v10.json`);
}

// ---------------------------------------------------------------- CLI

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "message") {
  const [court, account, oldKeyHash, newKeyHash, epoch] = args;
  if (!epoch) throw new Error("usage: rotate message <court> <account> <oldKeyHash> <newKeyHash> <effectiveEpoch>");
  console.log(h0x(rotateMessage({ court, member: account, oldKeyHash: hexToBytes(oldKeyHash.replace(/^0x/, "")), newKeyHash: hexToBytes(newKeyHash.replace(/^0x/, "")), effectiveEpoch: BigInt(epoch) })));
} else if (cmd === "status") {
  console.log(JSON.stringify(await status(args[0], (args[1] ?? dep.clearingCourt).toLowerCase() as Hex), null, 2));
} else if (cmd === "submit") {
  const [court, account, keyFile, sigFile, epoch] = args;
  if (!epoch) throw new Error("usage: rotate submit <court> <account> <oldKey hex file> <oldSig hex file> <effectiveEpoch>");
  const fileHex = (f: string) => `0x${readFileSync(f, "utf8").trim().replace(/^0x/, "")}` as Hex;
  const a = [court.toLowerCase(), asEvm(account), fileHex(keyFile), BigInt(epoch), fileHex(sigFile)];
  const rel = await relayer();
  const reason = await revertOf("rotate", a, rel.evm);
  if (reason) throw new Error(`MemberKeys would refuse this rotation: ${reason}`);
  console.log(JSON.stringify(await rel.send("rotate", a, 3_000_000n)));
} else if (cmd === "member") {
  const lock = `${homedir()}/.config/setoff/cycle.lock`;
  if (existsSync(lock) && readFileSync(lock, "utf8").trim() !== process.env.SETOFF_LOCK_OWNER) throw new Error("a clearing cycle is running (cycle.lock)");
  if (!args[1]) throw new Error("usage: rotate member <role> <effectiveEpoch>");
  await memberRotation(args[0] as Role, BigInt(args[1]));
} else if (cmd === "demo") {
  // The relayer's EVM nonce is shared with the daemon: run between clearing cycles (SETOFF_LOCK_OWNER = the pid a
  // wrapper wrote in cycle.lock for this run).
  const lock = `${homedir()}/.config/setoff/cycle.lock`;
  if (existsSync(lock) && readFileSync(lock, "utf8").trim() !== process.env.SETOFF_LOCK_OWNER) throw new Error("a clearing cycle is running (cycle.lock): run the demo after it");
  await demo();
} else {
  console.error("usage: rotate message|status|submit|demo (see the header of src/rotate.ts)");
  process.exit(2);
}

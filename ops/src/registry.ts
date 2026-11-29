// AnchorRegistry: a public notary of the post-quantum anchors of every rollup on qorechain-diana.
//
//   tsx src/registry.ts record [--dry-run]   for every active rollup, verify and record its latest REGISTRY_N anchors
//                                            (default 3) not yet recorded (the contract checks each creator's
//                                            ML-DSA-87 signature with pqcVerify)
//   tsx src/registry.ts setoff [height…]      setoff-1 only, run by the daemon every cycle: record its anchors at the
//                                            given heights, or else its latest REGISTRY_SETOFF_N (default 4) not yet
//                                            recorded, then have both watchtowers attest final every recorded one
//                                            (among those and the latest 12) whose batch finalized with that root
//   tsx src/registry.ts final  [--dry-run]   for every recorded anchor whose RDK batch is finalized with the same state
//                                            root, both Setoff watchtowers sign the "SETOFF/v1/final" attestation and
//                                            the relayer submits attestFinal (quorum 2)
//
// The relayer only pays gas; its EVM window must list the registry (`npm run relayer -- window <targets>`).
// Layer height = batch index for RDK rollups: the script checks it against /qorechain/rdk/v1/batch/<id>/<height> and
// skips any anchor whose batch is missing or carries another root.
import { readFileSync } from "node:fs";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, evmAddress, finalMessage, sign } from "@setoff/core";
import { anchorRegistryAbi } from "./abi/AnchorRegistry.ts";
import { CHAIN_ID, connectRole, getJson } from "./chain.ts";
import { pub } from "./court.ts";
import { relayerAccount, EVM_RPC } from "./evm.ts";
import { log, sleep } from "./util.ts";

const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));
const REGISTRY = dep.anchorRegistry?.address as Hex | undefined;
if (!REGISTRY) {
  console.error("deployments/qorechain-diana.json has no anchorRegistry.address: deploy contracts/script/DeployAnchorRegistry.s.sol first");
  process.exit(2);
}
const N = Number(process.env.REGISTRY_N ?? 3);
const DRY = process.argv.includes("--dry-run");
const b64hex = (s: string | null | undefined) => (`0x${s ? Buffer.from(s, "base64").toString("hex") : ""}`) as Hex;

interface RawRollup { rollup_id: string; creator: string; status: string }
interface RawAnchor { layer_height: string; state_root: string; validator_set_hash: string | null; transaction_count: string; compressed_state_proof: string | null; pqc_aggregate_signature: string }

async function rollups(): Promise<RawRollup[]> {
  const j = await getJson<{ rollups: RawRollup[] }>(`/qorechain/rdk/v1/rollups?pagination.limit=200`);
  return (j?.rollups ?? []).filter((r) => r.status === "active");
}

async function latestAnchors(id: string): Promise<RawAnchor[]> {
  const j = await getJson<{ anchors: RawAnchor[] }>(`/qorechain/multilayer/v1/anchors/${id}`);
  return (j?.anchors ?? []).sort((a, b) => Number(b.layer_height) - Number(a.layer_height)).slice(0, N);
}

async function entry(layer: string, creator: Hex, h: bigint) {
  const [stateRoot, recordedAt, isFinal, conflicted] = (await pub.readContract({
    address: REGISTRY!, abi: anchorRegistryAbi, functionName: "anchorOf", args: [layer, creator, h],
  })) as [Hex, bigint, boolean, boolean];
  return { stateRoot, recordedAt, isFinal, conflicted };
}

async function wallet() {
  const account = privateKeyToAccount((await relayerAccount()).privateKey as Hex);
  return { account, client: createWalletClient({ chain: pub.chain, transport: http(EVM_RPC), account }) };
}

async function send(functionName: "recordAnchor" | "attestFinal", args: readonly unknown[], what: string): Promise<boolean> {
  if (DRY) return (log(`[dry-run] ${what}`), false);
  const { account, client } = await wallet();
  try {
    const { request } = await pub.simulateContract({ address: REGISTRY!, abi: anchorRegistryAbi, functionName, args: args as never, account });
    const hash = await client.writeContract(request);
    const rc = await pub.waitForTransactionReceipt({ hash });
    log(`${what}: ${hash} status ${rc.status} gas ${rc.gasUsed}`);
    return rc.status === "success";
  } catch (e) {
    log(`${what}: not sent (${(e as Error).message.split("\n")[0].slice(0, 160)})`);
    return false;
  }
}

async function allAnchors(id: string): Promise<RawAnchor[]> {
  const j = await getJson<{ anchors: RawAnchor[] }>(`/qorechain/multilayer/v1/anchors/${id}`);
  return (j?.anchors ?? []).sort((a, b) => Number(a.layer_height) - Number(b.layer_height));
}

async function recordOne(id: string, creatorBech: string, a: RawAnchor) {
  const creator = evmAddress(creatorBech);
  const h = BigInt(a.layer_height);
  if ((await entry(id, creator, h)).recordedAt !== 0n) return false;
  const ok = await send(
    "recordAnchor",
    [id, creator, h, b64hex(a.state_root), b64hex(a.validator_set_hash), BigInt(a.transaction_count), b64hex(a.compressed_state_proof), b64hex(a.pqc_aggregate_signature)],
    `record ${id} #${h} (root ${b64hex(a.state_root).slice(0, 14)}…, creator ${creatorBech.slice(0, 12)}…)`,
  );
  await sleep(300);
  return ok;
}

let watchers: Awaited<ReturnType<typeof connectRole>>[] | undefined;
async function finalOne(id: string, creatorBech: string, a: RawAnchor) {
  const creator = evmAddress(creatorBech);
  const h = BigInt(a.layer_height);
  const e = await entry(id, creator, h);
  if (e.recordedAt === 0n || e.isFinal || e.conflicted) return false;
  const batch = (await getJson<{ batch?: { status: string; state_root: string } }>(`/qorechain/rdk/v1/batch/${id}/${h}`))?.batch;
  const root = b64hex(a.state_root);
  if (!batch || batch.status !== "finalized") return false;
  if (`0x${batch.state_root}` !== root.toLowerCase() || root.toLowerCase() !== e.stateRoot.toLowerCase()) {
    log(`${id} #${h}: anchor root ${root.slice(0, 14)}… does not match batch ${h}'s root ${batch.state_root.slice(0, 12)}…; not attested`);
    return false;
  }
  watchers ??= [await connectRole("watchtower"), await connectRole("watchtower-2")];
  const message = finalMessage({ chainId: CHAIN_ID, layerId: id, creator, height: h, stateRoot: Buffer.from(root.slice(2), "hex") });
  const sigs = watchers.map((w) => `0x${bytesToHex(sign(w.pqcKeypair.secretKey, message))}` as Hex);
  const ok = await send("attestFinal", [id, creator, h, root, watchers.map((w) => evmAddress(w.address)), sigs], `final ${id} #${h} (2 of 2 watchtowers)`);
  await sleep(300);
  return ok;
}

/** The notary kept current for setoff-1: each new anchor recorded, each finalized one attested final. */
async function setoff(heights: number[]) {
  const id = dep.rollupId as string;
  const creator = (await getJson<{ rollup?: { creator?: string } }>(`/qorechain/rdk/v1/rollup/${id}`))?.rollup?.creator;
  if (!creator) throw new Error(`creator of ${id} not readable`);
  const all = await allAnchors(id);
  const n = Number(process.env.REGISTRY_SETOFF_N ?? 4);
  const pick = heights.length ? all.filter((a) => heights.includes(Number(a.layer_height))) : all.slice(-n);
  let rec = 0, fin = 0;
  for (const a of pick) if (await recordOne(id, creator, a)) rec++;
  const candidates = new Map([...all.slice(-12), ...pick].map((a) => [a.layer_height, a]));
  for (const a of candidates.values()) if (await finalOne(id, creator, a)) fin++;
  const latest = all[all.length - 1];
  const e = latest ? await entry(id, evmAddress(creator), BigInt(latest.layer_height)) : undefined;
  log(`${id}: ${rec} anchor(s) recorded, ${fin} attested final; latest anchor #${latest?.layer_height} ${e?.recordedAt ? `registered${e.isFinal ? " and final" : ""}` : "not registered"} in ${REGISTRY}`);
}

async function record() {
  let found = 0;
  for (const r of await rollups()) {
    const creator = evmAddress(r.creator);
    for (const a of await latestAnchors(r.rollup_id)) {
      found++;
      const h = BigInt(a.layer_height);
      if ((await entry(r.rollup_id, creator, h)).recordedAt !== 0n) continue;
      await send(
        "recordAnchor",
        [r.rollup_id, creator, h, b64hex(a.state_root), b64hex(a.validator_set_hash), BigInt(a.transaction_count), b64hex(a.compressed_state_proof), b64hex(a.pqc_aggregate_signature)],
        `record ${r.rollup_id} #${h} (root ${b64hex(a.state_root).slice(0, 14)}…, creator ${r.creator.slice(0, 12)}…)`,
      );
      await sleep(300);
    }
  }
  const count = await pub.readContract({ address: REGISTRY!, abi: anchorRegistryAbi, functionName: "recordedCount" });
  log(`${found} anchors seen across active rollups; ${count} recorded in ${REGISTRY}`);
}

async function final() {
  const w1 = await connectRole("watchtower");
  const w2 = await connectRole("watchtower-2");
  const signers = [evmAddress(w1.address), evmAddress(w2.address)];
  for (const r of await rollups()) {
    const creator = evmAddress(r.creator);
    for (const a of await latestAnchors(r.rollup_id)) {
      const h = BigInt(a.layer_height);
      const e = await entry(r.rollup_id, creator, h);
      if (e.recordedAt === 0n || e.isFinal || e.conflicted) continue;
      const batch = (await getJson<{ batch?: { status: string; state_root: string } }>(`/qorechain/rdk/v1/batch/${r.rollup_id}/${h}`))?.batch;
      const root = b64hex(a.state_root);
      if (!batch || batch.status !== "finalized") continue;
      if (`0x${batch.state_root}` !== root.toLowerCase() || root.toLowerCase() !== e.stateRoot.toLowerCase()) {
        log(`${r.rollup_id} #${h}: anchor root ${root.slice(0, 14)}… does not match batch ${h}'s root ${batch.state_root.slice(0, 12)}…; not attested`);
        continue;
      }
      const message = finalMessage({ chainId: CHAIN_ID, layerId: r.rollup_id, creator, height: h, stateRoot: Buffer.from(root.slice(2), "hex") });
      const sigs = [w1, w2].map((w) => `0x${bytesToHex(sign(w.pqcKeypair.secretKey, message))}` as Hex);
      await send("attestFinal", [r.rollup_id, creator, h, root, signers, sigs], `final ${r.rollup_id} #${h} (2 of 2 watchtowers)`);
      await sleep(300);
    }
  }
  const count = await pub.readContract({ address: REGISTRY!, abi: anchorRegistryAbi, functionName: "finalCount" });
  log(`${count} anchors marked final in ${REGISTRY}`);
}

/** Exactly what the registry holds, read back from the contract for every active rollup's latest anchors. */
async function stats() {
  const recorded = new Map<string, number>(), finals = new Map<string, number>();
  for (const r of await rollups()) {
    const creator = evmAddress(r.creator);
    for (const a of await latestAnchors(r.rollup_id)) {
      const e = await entry(r.rollup_id, creator, BigInt(a.layer_height));
      if (e.recordedAt !== 0n) recorded.set(r.rollup_id, (recorded.get(r.rollup_id) ?? 0) + 1);
      if (e.isFinal) finals.set(r.rollup_id, (finals.get(r.rollup_id) ?? 0) + 1);
    }
  }
  const total = (m: Map<string, number>) => [...m.values()].reduce((x, y) => x + y, 0);
  const [rc, fc] = await Promise.all(["recordedCount", "finalCount"].map((f) => pub.readContract({ address: REGISTRY!, abi: anchorRegistryAbi, functionName: f as "recordedCount" })));
  log(`registry ${REGISTRY}: ${rc} anchors recorded (contract counter), ${fc} final`);
  log(`latest anchors of active rollups: ${total(recorded)} recorded across ${recorded.size} rollups, ${total(finals)} final across ${finals.size} rollups`);
  for (const [id, n] of [...recorded].sort()) log(`  ${id.padEnd(22)} recorded ${n}, final ${finals.get(id) ?? 0}`);
}

const cmd = process.argv[2];
if (cmd === "stats") await stats();
else if (cmd === "record") await record();
else if (cmd === "final") await final();
else if (cmd === "setoff") await setoff(process.argv.slice(3).filter((x) => /^\d+$/.test(x)).map(Number));
else console.error("usage: registry.ts record|final|stats|setoff [height…] [--dry-run]");

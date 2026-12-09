// The netting STARK on the live rollup (docs/PROTOCOL.md §3.12).
//
//   tsx src/stark.ts prove <epoch> [role]     as the operator (or a member who can read the epoch): proves that the
//                                             epoch's statement is the netting of its sealed obligations and writes
//                                             evidence/stark/epoch-<n>.json (receipt and journal only)
//   tsx src/stark.ts execute <epoch> [role]   the same relation without proving: cycle count
//   tsx src/stark.ts commit <epoch>           as the operator: posts the proof commitment (kind 9) for a proved epoch
//   tsx src/stark.ts verify <epoch|file>      as anyone, no key: verifies the STARK, then checks its journal against the
//                                             chain (operator-signed opening and statement, registered keys, and the
//                                             operator's proof commitment if posted)
//
// The obligations are the prover's private input: they go to the prover through a 0600 file in a fresh temporary
// directory that is deleted right after, and they are never written anywhere else.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  KIND, STARK_FLAG_COMMITMENT, bytesToHex, checkStarkJournal, decodeStarkJournal, encodeOpening, encodeProofCommitment, encodeStarkInput, hexToBytes,
  post, replay, sha256, sign, signedBody, starkParties, type EpochView, type StarkBundle,
} from "@setoff/core";
import { CHAIN_ID, connectRole } from "./chain.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";
import { COURT, EARLIER_COURTS, ROLLUP_ID, replayAs } from "./epoch.ts";
import type { Role } from "./keys.ts";
import { nettingCommitment, starkSalt } from "@setoff/core/stark";
import { keccak_256 } from "@noble/hashes/sha3";
import { EVM_RPC } from "./evm.ts";

/** 32-byte big-endian encoding of a field element. */
const fe32 = (x: bigint) => hexToBytes(x.toString(16).padStart(64, "0"));

const root = new URL("../../", import.meta.url).pathname;
export const STARK_DIR = join(root, "evidence", "stark");
const BIN = process.env.STARK_BIN ?? join(root, "prover", "target", "release", "setoff-stark");

function bin(): string {
  if (!existsSync(BIN)) throw new Error(`prover not built: cd prover && cargo build --release (or set STARK_BIN)`);
  return BIN;
}

async function partyKeys(parties: string[]): Promise<Uint8Array[]> {
  return Promise.all(parties.map(async (p) => {
    const k = await pqcKey(p);
    if (!k) throw new Error(`${p} has no registered ML-DSA-87 key`);
    return k;
  }));
}

/** The prover's private input for an epoch the reader can open, and the agreed statement it proves. */
async function inputFor(epoch: bigint, role: Role, signatures = true) {
  const r = await replayAs(role);
  const v = r.epochs.get(epoch);
  if (!v?.opening) throw new Error(`no epoch ${epoch}`);
  if (!v.readable) throw new Error(`${role} cannot read epoch ${epoch}`);
  if (!v.agreed) throw new Error(`epoch ${epoch} has no statement equal to its netting: nothing true to prove`);
  const parties = starkParties(v.opening);
  const epochKey = r.epochKeys.find((k) => k.epoch === epoch)?.key;
  const valid = v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation);
  const salt = epochKey ? starkSalt(epochKey) : undefined;
  const commitment = epochKey ? nettingCommitment(v.opening, valid, epochKey) : undefined;
  const input = encodeStarkInput({
    opening: encodeOpening(v.opening),
    statement: v.agreed.bytes,
    obligations: valid.map((o) => o.bytes),
    // Without keys the guest skips ML-DSA-87 (about 15 M cycles each) and its journal says so (flag 1 clear).
    keys: signatures ? await partyKeys(parties) : [],
    // The salt of the on-chain AIR's commitment (§3.13): the zkVM proof then binds that commitment to these obligations.
    salt: salt !== undefined ? fe32(salt) : undefined,
  });
  return { input, statementHash: bytesToHex(v.agreed.hash), count: v.agreed.statement.count, commitment };
}

/** Runs the prover on a private input that exists only for the duration of the call. */
function withPrivateInput<T>(input: Uint8Array, run: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "setoff-stark-"));
  const path = join(dir, "input.bin");
  try {
    writeFileSync(path, input, { mode: 0o600 });
    return run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function prove(epoch: bigint, role: Role, signatures = true) {
  const { input, statementHash, count, commitment } = await inputFor(epoch, role, signatures);
  mkdirSync(STARK_DIR, { recursive: true });
  const out = join(STARK_DIR, signatures ? `epoch-${epoch}.json` : `epoch-${epoch}-nosig.json`);
  console.log(`epoch ${epoch}: proving the netting of ${count} sealed obligations (statement ${statementHash.slice(0, 16)}…)`);
  const t = Date.now();
  withPrivateInput(input, (path) => execFileSync(bin(), ["prove", path, out], { stdio: ["ignore", "inherit", "inherit"] }));
  const b = JSON.parse(readFileSync(out, "utf8")) as StarkBundle;
  const j = decodeStarkJournal(hexToBytes(b.journal));
  if (commitment !== undefined && bytesToHex(j.commitment) !== bytesToHex(fe32(commitment))) {
    throw new Error("the guest's commitment differs from core's nettingCommitment");
  }
  writeFileSync(out, JSON.stringify({ epoch: epoch.toString(), statementHash, ...b }, null, 1) + "\n");
  console.log(`wrote ${out} in ${((Date.now() - t) / 1000).toFixed(1)} s`);
}

async function execute(epoch: bigint, role: Role, signatures = true) {
  const { input } = await inputFor(epoch, role, signatures);
  withPrivateInput(input, (path) => execFileSync(bin(), ["execute", path], { stdio: ["ignore", "inherit", "inherit"] }));
}

/** The daemon holds this file while a cycle runs: no operator transaction meanwhile. */
const CYCLE_LOCK = join(homedir(), ".config", "setoff", "cycle.lock");

/** The operator commits the receipt on chain: post kind 9, ML-DSA-87-signed, binding statement, image, journal, receipt. */
async function commit(epoch: bigint) {
  if (existsSync(CYCLE_LOCK)) throw new Error("a daemon cycle holds cycle.lock: retry when it ends");
  const file = join(STARK_DIR, `epoch-${epoch}.json`);
  const verdict = await verifyBundle(file);
  if (!verdict.valid) throw new Error(`epoch ${epoch}: the bundle does not verify, refusing to commit it`);
  const b = JSON.parse(readFileSync(file, "utf8")) as StarkBundle & { commitment?: unknown };
  const message = encodeProofCommitment({
    chainId: CHAIN_ID, rollupId: ROLLUP_ID, epoch, statementHash: hexToBytes(verdict.statementHash), imageId: hexToBytes(b.imageId),
    journalHash: sha256(hexToBytes(b.journal)), receiptHash: hexToBytes(b.receiptSha256),
  });
  const op = await connectRole("operator");
  const payload = post(KIND.proof, signedBody(message, sign(op.pqcKeypair.secretKey, message)));
  const res = await op.rollup.postRollupData({ rollupId: ROLLUP_ID, data: payload });
  if (res.code !== 0) throw new Error(`PROOF post: ${res.rawLog}`);
  console.log(`operator posted PROOF for epoch ${epoch} (${payload.length} B) ${res.transactionHash}`);
  b.commitment = { kind: 9, tx: res.transactionHash, height: String(res.height), message: bytesToHex(message) };
  writeFileSync(file, JSON.stringify(b, null, 1) + "\n");
}

export interface StarkVerdict {
  stark: { valid: boolean; verifier: string; verifyMs?: number; error?: string };
  journal: ReturnType<typeof checkStarkJournal>;
  epoch: bigint;
  statementHash: string;
  coSigned: string[];
  /** The operator's kind-9 commitment to exactly this receipt, journal and image, if posted. */
  committed: boolean;
  /**
   * The on-chain netting STARK (NettingVerifier, §3.13) for the same statement: whether it is recorded as proven, and
   * whether its commitment is the one this receipt binds to the signed obligations. Undefined if no verifier is deployed.
   */
  onChain?: { name: string; verifier: string; proven: boolean; sameCommitment: boolean };
  valid: boolean;
}

const WASM_DIR = join(root, "web", "src", "stark-wasm");

/**
 * The WASM verifier (the one the web app runs), in Node: no Rust needed. The receipt must be a succinct STARK receipt
 * of the pinned image whose journal is the bundle's.
 */
async function verifyStarkWasm(bundle: StarkBundle): Promise<StarkVerdict["stark"]> {
  const verifier = "setoff-stark-wasm (risc0-zkvm verifier compiled to WebAssembly, succinct STARK)";
  try {
    const m = await import(join(WASM_DIR, "setoff_stark_wasm.js"));
    m.initSync({ module: readFileSync(join(WASM_DIR, "setoff_stark_wasm_bg.wasm")) });
    const receipt = new Uint8Array(Buffer.from(bundle.receipt, "base64"));
    if (m.receiptSha256(receipt) !== bundle.receiptSha256) throw new Error("receiptSha256 does not match the receipt");
    const ids = m.imageIds() as string[];
    if (!ids.includes(bundle.imageId)) throw new Error(`bundle names image ${bundle.imageId}, the verifier pins ${ids.join(" or ")}`);
    const t = performance.now();
    const journal = m.verifyImage(receipt, bundle.imageId) as string;
    const verifyMs = performance.now() - t;
    if (journal !== bundle.journal) throw new Error("the bundle's journal is not the receipt's journal");
    return { valid: true, verifier, verifyMs };
  } catch (e) {
    return { valid: false, verifier, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Verifies the STARK with the Rust CLI if built (STARK_VERIFIER=wasm to use the WASM verifier instead). */
async function verifyStark(file: string, bundle: StarkBundle): Promise<StarkVerdict["stark"]> {
  if (process.env.STARK_VERIFIER === "wasm" || !existsSync(BIN)) return verifyStarkWasm(bundle);
  try {
    const out = JSON.parse(execFileSync(bin(), ["verify", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    return { valid: out.valid === true, verifier: "setoff-stark (risc0-zkvm, succinct STARK)", verifyMs: out.verifyMs };
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    return { valid: false, verifier: "setoff-stark", error: (err.stderr || err.message).trim() };
  }
}

/**
 * `proven(bytes32)` on the EVM lane (eth_call, no key), asked of every NettingVerifier of the public deployment, newest
 * first (v5, v4, v3, v2, v1: same view function), or of NETTING_VERIFIER only. Returns the first that recorded the statement.
 */
async function onChainNetting(dep: Record<string, any>, statementHash: string, commitment: string | undefined): Promise<StarkVerdict["onChain"]> {
  const addr = (x: any): string | undefined => (typeof x === "string" ? x : x?.address);
  const verifiers: [string, string][] = process.env.NETTING_VERIFIER
    ? [["NettingVerifier", process.env.NETTING_VERIFIER]]
    : ([["NettingVerifierV7", addr(dep.nettingVerifierV7)], ["NettingVerifierV6", addr(dep.nettingVerifierV6)], ["NettingVerifierV5", addr(dep.nettingVerifierV5)], ["NettingVerifierV4", addr(dep.nettingVerifierV4)], ["NettingVerifierV3", addr(dep.nettingVerifierV3)],
        ["NettingVerifierV2", addr(dep.nettingVerifierV2)], ["NettingVerifier", addr(dep.nettingVerifier)]]
        .filter(([, a]) => !!a) as [string, string][]);
  if (verifiers.length === 0) return undefined;
  const selector = bytesToHex(keccak_256(new TextEncoder().encode("proven(bytes32)"))).slice(0, 8);
  let last: StarkVerdict["onChain"];
  for (const [name, verifier] of verifiers) {
    const res = await fetch(EVM_RPC, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: verifier, data: `0x${selector}${statementHash}` }, "latest"] }),
    });
    const out = ((await res.json()) as { result?: string }).result ?? "0x";
    const words = out.slice(2).match(/.{64}/g) ?? [];
    const proven = BigInt(`0x${words[0] ?? "0"}`) === 1n;
    last = { name, verifier, proven, sameCommitment: proven && !!commitment && words[1] === commitment };
    if (proven) return last;
  }
  return last;
}

/** Anyone: the STARK, then the journal against the public inbox and the PQC registry. */
export async function verifyBundle(file: string): Promise<StarkVerdict> {
  const bundle = JSON.parse(readFileSync(file, "utf8")) as StarkBundle;
  const stark = await verifyStark(file, bundle);
  const journal = decodeStarkJournal(hexToBytes(bundle.journal));
  // Addresses come from the public deployment file: the verifier needs no seed and no key.
  const dep = JSON.parse(readFileSync(join(root, "deployments", "qorechain-diana.json"), "utf8"));
  const watchtowers: string[] = [...(dep.watchtowers ?? []), ...(dep.watchtower3 ? [dep.watchtower3.address] : [])];
  const { entries } = await readInboxOrArchive(ROLLUP_ID);
  // An outsider's replay: no reader keys. It sees openings, statements and co-signatures, never an obligation.
  const pub = await replay({ chainId: CHAIN_ID, rollupId: ROLLUP_ID, operator: dep.operator, watchtower: dep.watchtower, watchtowers, pqcKey, court: COURT, courts: EARLIER_COURTS }, entries);
  const want = bytesToHex(journal.statementHash);
  const v: EpochView | undefined = [...pub.epochs.values()].find((e) => e.statements.some((s) => bytesToHex(s.hash) === want));
  if (!v?.opening) {
    return { stark, journal: { ok: false, checks: { "statement posted by the operator on chain": false } }, epoch: -1n, statementHash: want, coSigned: [], committed: false, valid: false };
  }
  const s = v.statements.find((x) => bytesToHex(x.hash) === want)!;
  const parties = starkParties(v.opening);
  const j = checkStarkJournal(journal, { opening: encodeOpening(v.opening), statement: s.bytes, parties, keys: await partyKeys(parties) });
  j.checks = { "statement posted by the operator on chain (ML-DSA-87)": s.validSig, ...j.checks };
  j.ok = j.ok && s.validSig;
  const coSigned = [...v.cosigns].filter(([, c]) => c.valid && c.statementHash === want).map(([m]) => m);
  const jh = bytesToHex(sha256(hexToBytes(bundle.journal)));
  const committed = v.proofs.some(({ proof: p }) =>
    bytesToHex(p.statementHash) === want && bytesToHex(p.imageId) === bundle.imageId && bytesToHex(p.journalHash) === jh && bytesToHex(p.receiptHash) === bundle.receiptSha256);
  const onChain = await onChainNetting(dep, want, journal.flags & STARK_FLAG_COMMITMENT ? bytesToHex(journal.commitment) : undefined);
  return { stark, journal: j, epoch: v.epoch, statementHash: want, coSigned, committed, onChain, valid: stark.valid && j.ok };
}

async function verify(arg: string) {
  const file = /^\d+$/.test(arg) ? join(STARK_DIR, `epoch-${arg}.json`) : arg;
  const r = await verifyBundle(file);
  const mark = (ok: boolean) => (ok ? "✓" : "✗");
  console.log(`  ${mark(r.stark.valid)} STARK valid (${r.stark.verifier}${r.stark.verifyMs ? `, ${r.stark.verifyMs.toFixed(0)} ms` : ""})${r.stark.error ? `: ${r.stark.error}` : ""}`);
  for (const [k, ok] of Object.entries(r.journal.checks)) console.log(`  ${mark(ok)} ${k}`);
  console.log(`  ${r.committed ? "✓" : "·"} ${r.committed ? "the operator committed this exact receipt on chain (post kind 9)" : "no on-chain commitment to this receipt yet (optional)"}`);
  if (r.onChain) {
    console.log(`  ${mark(r.onChain.proven)} netting STARK verified on chain by ${r.onChain.name} ${r.onChain.verifier} (§3.13)`);
    console.log(`  ${mark(r.onChain.sameCommitment)} its commitment is the one this receipt binds to the obligations behind obligationsHash`);
  }
  if (r.epoch >= 0n) console.log(`  epoch ${r.epoch}, statement ${r.statementHash.slice(0, 16)}…, co-signed on chain by ${r.coSigned.length} member(s)`);
  console.log(!r.valid ? "INVALID" : r.journal.signatures
    ? `VALID: epoch ${r.epoch}'s net plan is the netting of its sealed obligations, each signed by its debtor`
    : `VALID: epoch ${r.epoch}'s net plan is the netting of well-formed obligations folding to obligationsHash (debtor signatures not part of this receipt)`);
  process.exitCode = r.valid ? 0 : 1;
}

const argv = process.argv.slice(2);
const sigs = !argv.includes("--no-signatures");
const [cmd, a, b] = argv.filter((x) => !x.startsWith("--"));
if (import.meta.url === `file://${process.argv[1]}`) {
  if (cmd === "prove") await prove(BigInt(a), (b ?? "operator") as Role, sigs);
  else if (cmd === "execute") await execute(BigInt(a), (b ?? "operator") as Role, sigs);
  else if (cmd === "commit") await commit(BigInt(a));
  else if (cmd === "verify") await verify(a);
  else {
    console.error("usage: stark.ts prove <epoch> [role] [--no-signatures] | execute <epoch> [role] [--no-signatures] | commit <epoch> | verify <epoch|file>");
    process.exitCode = 1;
  }
}

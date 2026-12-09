// The netting STARKs as the chain holds them (docs/PROTOCOL.md §3.13): every NettingProven event of NettingVerifier v1,
// v2, v3, v4, v5, v6 and v7 (v5: with every debtor's signature on its obligation's leaf, from the attestLeaves calldata; v6: C
// as two elements and every member slot's debt-set root, no per-obligation debtor; v7: v6's proof verified over a `begin`
// transaction, whose calldata carries the public inputs and signatures, and `queries` transactions), the proof each statement was proven with rebuilt from the calldata of its `stage` transactions (exactly the
// words the verifier read back), the refusals (ProofProbe's ProveRefused, the courts' NettingNotProven) and the court
// locks that followed. Same steps as tools/stark_verify.py, in the browser.
//
// Transport: the app's EVM transport (dev/preview proxy, VITE_EVM, or Node direct). The static build answers from
// recordings made by `npm run snapshot:proofs`: one small file for the listing (stark/chain/index.json) and one per
// proof (stark/chain/<prove tx>.json, ≈ 0.4–0.9 MB of calldata), fetched only when a visitor verifies that proof.
import { decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, toEventSelector, type Hex } from "viem";
import { bytesToHex, decodeStatement, hexToBytes, qorAddress, sha256 } from "@setoff/core";
import { NotRecorded, dataSource, evmKey, evmRpc, type Source } from "./net.ts";
import { DEPLOYED_COURTS, DEPLOYED_PROBES, DEPLOYED_VERIFIERS, NETTING_GATE, courtByAddress } from "./deployment.ts";
import type { ProofCase } from "./stark-verify.ts";

/** Words of a proof under each verifier version's parameters (NettingStark*.PROOF_WORDS in contracts/src). */
const PROOF_WORDS: Record<number, number> = { 1: 5991, 2: 13163, 3: 17925, 4: 27045, 5: 29241, 6: 31030, 7: 31030 };

export interface VerifierInfo {
  /** The verifier versions core's verifier implements (PARAMS_V1 … PARAMS_V6; v7 checks v6's proofs). */
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  address: string;
  /** Deployment block (deploy receipts): logs are read from here. */
  fromBlock: bigint;
  /** Words of a proof under this verifier's parameters (NettingStark.PROOF_WORDS). */
  proofWords: number;
  queries: number;
  grindingBits: number;
}
/** Every NettingVerifier of deployments/qorechain-diana.json whose parameters core's verifier implements, oldest first. */
export const VERIFIERS: VerifierInfo[] = DEPLOYED_VERIFIERS.filter((v) => PROOF_WORDS[v.version]).map((v) => ({
  version: v.version as VerifierInfo["version"], address: v.address, fromBlock: BigInt(v.block), proofWords: PROOF_WORDS[v.version], queries: v.queries, grindingBits: v.grindingBits,
}));
/** ProofProbe deployments (`proofProbe`, `proofProbeV<n>`), each bound to the verifier it calls. */
const PROBES = DEPLOYED_PROBES.flatMap((p) => {
  const v = VERIFIERS.find((x) => x.address === p.verifier);
  return v ? [{ version: v.version, address: p.address, fromBlock: BigInt(p.block) }] : [];
});
/**
 * Courts whose MarginLocked events show a proven statement being locked: every court that reads a NettingVerifier, and
 * the court NettingGate stood in front of (court v5, epoch 19) until the first proof-gated court was deployed.
 */
type LockCourt = { name: string; address: string; fromBlock: bigint; toBlock?: bigint; verifier?: string };
const LOCK_COURTS: LockCourt[] = (() => {
  const gated = DEPLOYED_COURTS.filter((c) => c.nettingVerifier && c.block !== undefined).sort((a, b) => a.n - b.n);
  const out: LockCourt[] = gated.map((c) => ({ name: `court ${c.name}`, address: c.address, fromBlock: BigInt(c.block!), verifier: c.nettingVerifier }));
  const gateCourt = NETTING_GATE?.court ? courtByAddress(NETTING_GATE.court) : undefined;
  const v1 = VERIFIERS[0];
  if (gateCourt && v1 && gated[0]) out.unshift({ name: `court ${gateCourt.name} (via NettingGate)`, address: gateCourt.address, fromBlock: v1.fromBlock, toBlock: BigInt(gated[0].block!) });
  return out;
})();

export const ABI = parseAbi([
  "function stage(bytes32 id, uint256[] words)",
  "function proveStaged(bytes statement, address[4] members, int256[4] nets, uint256 commitment, bytes operatorSignature, bytes32 id)",
  "function probe(bytes statement, address[4] members, int256[4] nets, uint256 commitment, bytes operatorSignature, bytes32 id)",
  "function proveStaged(bytes statement, address[4] members, int256[4] nets, uint256 commitment, bytes operatorSignature, bytes[4] memberSigs, bytes32 id)",
  "function probe(bytes statement, address[4] members, int256[4] nets, uint256 commitment, bytes operatorSignature, bytes[4] memberSigs, bytes32 id)",
  "function proveStaged(bytes statement, address[8] members, int256[8] nets, uint256 commitment, bytes operatorSignature, bytes[8] memberSigs, bytes32 id)",
  "function probe(bytes statement, address[8] members, int256[8] nets, uint256 commitment, bytes operatorSignature, bytes[8] memberSigs, bytes32 id)",
  // v5: every obligation slot's leaf and debtor (the Slots struct) before the id; proveStagedFrom reads another uploader's staging
  "function proveStaged(bytes statement, address[8] members, int256[8] nets, uint256 commitment, bytes operatorSignature, bytes[8] memberSigs, (uint256[64] leaves, uint256[64] debtors) slots, bytes32 id)",
  "function proveStagedFrom(address uploader, bytes statement, address[8] members, int256[8] nets, uint256 commitment, bytes operatorSignature, bytes[8] memberSigs, (uint256[64] leaves, uint256[64] debtors) slots, bytes32 id)",
  // v6: C as two elements and every member slot's debt-set root (two elements each); no per-slot debtor
  "function proveStaged(bytes statement, address[8] members, int256[8] nets, uint256[2] commitment, bytes operatorSignature, bytes[8] memberSigs, uint256[16] roots, bytes32 id)",
  "function proveStagedFrom(address uploader, bytes statement, address[8] members, int256[8] nets, uint256[2] commitment, bytes operatorSignature, bytes[8] memberSigs, uint256[16] roots, bytes32 id)",
  // v7: v6's arguments, in the first transaction of the verification; then the queries in order
  "function begin(bytes statement, address[8] members, int256[8] nets, uint256[2] commitment, bytes operatorSignature, bytes[8] memberSigs, uint256[16] roots, bytes32 id)",
  "function beginFrom(address uploader, bytes statement, address[8] members, int256[8] nets, uint256[2] commitment, bytes operatorSignature, bytes[8] memberSigs, uint256[16] roots, bytes32 id)",
  "function queries(bytes32 id, uint256 from, uint256 to)",
  "function queriesFrom(address uploader, bytes32 id, uint256 from, uint256 to)",
]);
/** v5's DebtorSignatures: the debtors' ML-DSA-87 signatures over their leaves. */
export const ATTEST_ABI = parseAbi(["function attestLeaves(uint64 epoch, address[] debtors, uint256[] leaves, bytes[] sigs)"]);
export const TOPIC = {
  proven: toEventSelector("NettingProven(bytes32,uint64,uint256,uint32,address)"),
  /** v6: NettingProven also carries C's second element. */
  provenV6: toEventSelector("NettingProven(bytes32,uint64,uint256,uint256,uint32,address)"),
  staged: toEventSelector("ProofStaged(address,bytes32,uint256)"),
  refusedV1: toEventSelector("ProveRefused(bytes32,bytes4,bytes)"),
  refusedV2: toEventSelector("ProveRefused(bytes32,bytes4,bytes,uint256)"),
  locked: toEventSelector("MarginLocked(address,bytes32,uint8,uint64)"),
  leafAttested: toEventSelector("LeafAttested(uint64,address,uint256,bytes32)"),
  /** v7: the verification's first transaction, and each batch of queries after it. */
  begun: toEventSelector("VerificationBegun(bytes32,address,bytes32,address)"),
  queries: toEventSelector("QueriesVerified(bytes32,address,bytes32,uint256,uint256)"),
};
/** Revert selectors the page names. */
export const ERRORS: Record<string, string> = {
  "0x09bde339": "InvalidProof",
  [keccak256(new TextEncoder().encode("NettingNotProven(bytes32)")).slice(0, 10)]: "NettingNotProven",
  [keccak256(new TextEncoder().encode("AlreadyProven(bytes32)")).slice(0, 10)]: "AlreadyProven",
};

// ---------------------------------------------------------------- transport

const env = ((import.meta as unknown as { env?: Record<string, string | boolean | undefined> }).env ?? {}) as Record<string, string | boolean | undefined>;
type Bucket = Record<string, unknown>;
let recorder: Record<string, Bucket> | undefined;
const files = new Map<string, Promise<Bucket>>();

/** Record every EVM response this module reads, by file (used by scripts/snapshot-proofs.ts). */
export function startProofRecording(): Record<string, Bucket> {
  recorder = {};
  return recorder;
}

function bucketFile(name: string): Promise<Bucket> {
  if (!files.has(name)) {
    const url = `${String(env.BASE_URL ?? "./")}stark/chain/${name}.json`;
    const p = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error(`This build has no recording of ${name === "index" ? "the netting proofs" : "this proof"} (stark/chain/${name}.json). Run \`npm run snapshot:proofs\` in web/.`);
      return ((await r.json()) as { responses: Bucket }).responses;
    });
    p.catch(() => files.delete(name));
    files.set(name, p);
  }
  return files.get(name)!;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

/**
 * One EVM read through the app's transport, recorded into `bucket`; retried with back-off when rate limited (here and
 * in evmRpc). A live browser read the node still refuses falls back to this proof's recording, if it holds the call.
 */
export async function rpc<T = unknown>(method: string, params: unknown[], bucket = "index", source: Source = "auto"): Promise<T> {
  const key = evmKey(method, params);
  if (source === "recorded" && dataSource() !== "snapshot") {
    const f = await bucketFile(bucket);
    if (!(key in f)) throw new NotRecorded(`not in the proof recording: ${method}`);
    return f[key] as T;
  }
  if (dataSource() === "snapshot") {
    const f = await bucketFile(bucket);
    if (!(key in f)) throw new Error(`not in the proof recording: ${method}`);
    return f[key] as T;
  }
  // The public RPC rate-limits: the recorder spaces its reads (about four a second); a browser page goes through net.ts's queue.
  const gap = typeof window === "undefined" ? 250 : 0;
  for (let attempt = 0; ; attempt++) {
    const at = Math.max(Date.now(), lastCall + gap);
    lastCall = at;
    if (at > Date.now()) await sleep(at - Date.now());
    try {
      const r = (await evmRpc(method, params)) as T;
      if (recorder) (recorder[bucket] ??= {})[key] = r;
      return r;
    } catch (e) {
      const msg = (e as Error).message;
      const transient = /429|rate|limit|timeout|fetch|ECONN|50\d|network/i.test(msg);
      if (transient && attempt >= 2 && typeof window !== "undefined") {
        const f = await bucketFile(bucket).catch(() => undefined);
        if (f && key in f) return f[key] as T;
      }
      if (!transient || attempt >= 2) throw e;
      await sleep(800 * 2 ** attempt);
    }
  }
}

// ---------------------------------------------------------------- shapes

export interface RawLog { address: string; topics: Hex[]; data: Hex; blockNumber: Hex; transactionHash: Hex; transactionIndex: Hex; logIndex: Hex }
export interface RawTx { from: string; to: string; input: Hex; blockNumber: Hex; transactionIndex: Hex; hash: Hex }
export interface RawReceipt { status: Hex; gasUsed: Hex; blockNumber: Hex; transactionIndex: Hex; logs: RawLog[] }

export interface ProveCall {
  via: "proveStaged" | "probe" | "proveStagedFrom" | "begin" | "beginFrom";
  /** 1, 2, or 3 for eight member slots (v3 and v4 share the calldata; the verifier tells them apart); 5 with leaves; 6 with C[2] and roots (v7's begin too). */
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  statement: Uint8Array;
  members: Uint8Array[]; // 4 (v1, v2) or 8 (v3 to v6) × 20 bytes, zeros for an unused slot
  nets: bigint[];
  commitment: bigint; // C (v6: C0)
  /** v6: C's second element. */
  commitment1?: bigint;
  /** v6: every member slot's debt-set root, two elements each (R_0,1, R_0,2, R_1,1, …). */
  roots?: bigint[];
  operatorSignature: Uint8Array;
  memberSigs: Uint8Array[]; // v2: one per slot (empty for an unused one); v1: []
  id: Hex;
  /** v5: per obligation slot, its leaf and its debtor's member slot + 1. */
  leaves?: bigint[];
  debtors?: number[];
  /** v5 proveStagedFrom: whose staging the proof was read from. */
  uploader?: string;
}

const bytes = (h: string) => hexToBytes(h.replace(/^0x/, ""));
const hex0x = (b: Uint8Array): Hex => `0x${bytesToHex(b)}`;

/** proveStaged / probe / (v7) begin calldata → its arguments. */
export function decodeProveCall(input: Hex): ProveCall {
  const d = decodeFunctionData({ abi: ABI, data: input });
  const fn = d.functionName;
  if (fn !== "proveStaged" && fn !== "probe" && fn !== "proveStagedFrom" && fn !== "begin" && fn !== "beginFrom") throw new Error(`not a prove call: ${fn}`);
  const all = d.args as readonly unknown[];
  if (fn === "proveStagedFrom" || fn === "beginFrom" || all.length === 8) {
    const from = fn === "proveStagedFrom" || fn === "beginFrom";
    const a = from ? all.slice(1) : all;
    if (Array.isArray(a[3])) {
      // v6: uint256[2] commitment and uint256[16] roots where v5 has one commitment and the Slots struct
      const c = a[3] as readonly bigint[];
      return {
        via: fn as "proveStaged" | "proveStagedFrom" | "begin" | "beginFrom", version: 6,
        statement: bytes(a[0] as string), members: (a[1] as readonly string[]).map(bytes), nets: [...(a[2] as readonly bigint[])],
        commitment: c[0], commitment1: c[1], operatorSignature: bytes(a[4] as string), memberSigs: (a[5] as readonly string[]).map(bytes),
        roots: [...(a[6] as readonly bigint[])], id: a[7] as Hex,
        ...(from ? { uploader: lc(all[0] as string) } : {}),
      };
    }
    const slots = a[6] as { leaves: readonly bigint[]; debtors: readonly bigint[] };
    return {
      via: d.functionName as "proveStaged" | "proveStagedFrom", version: 5,
      statement: bytes(a[0] as string), members: (a[1] as readonly string[]).map(bytes), nets: [...(a[2] as readonly bigint[])],
      commitment: a[3] as bigint, operatorSignature: bytes(a[4] as string), memberSigs: (a[5] as readonly string[]).map(bytes),
      leaves: [...slots.leaves], debtors: slots.debtors.map(Number), id: a[7] as Hex,
      ...(from ? { uploader: lc(all[0] as string) } : {}),
    };
  }
  const a = all;
  const v2 = a.length === 7;
  const eight = (a[1] as readonly string[]).length === 8;
  return {
    via: fn as "proveStaged" | "probe", version: eight ? 3 : v2 ? 2 : 1,
    statement: bytes(a[0] as string),
    members: (a[1] as readonly string[]).map(bytes),
    nets: [...(a[2] as readonly bigint[])],
    commitment: a[3] as bigint,
    operatorSignature: bytes(a[4] as string),
    memberSigs: v2 ? (a[5] as readonly string[]).map(bytes) : [],
    id: (v2 ? a[6] : a[5]) as Hex,
  };
}

/** v7: queries / queriesFrom calldata → the session it continued (uploader: the argument, or the sender). */
export function decodeQueriesCall(input: Hex, sender: string): { uploader: string; id: Hex; from: number; to: number } {
  const d = decodeFunctionData({ abi: ABI, data: input });
  if (d.functionName === "queries") {
    const [id, from, to] = d.args as readonly [Hex, bigint, bigint];
    return { uploader: lc(sender), id, from: Number(from), to: Number(to) };
  }
  if (d.functionName === "queriesFrom") {
    const [uploader, id, from, to] = d.args as readonly [string, Hex, bigint, bigint];
    return { uploader: lc(uploader), id, from: Number(from), to: Number(to) };
  }
  throw new Error(`not a queries call: ${d.functionName}`);
}

/** stage(id, words) calldata → its arguments. */
export function decodeStageCall(input: Hex): { id: Hex; words: bigint[] } {
  const d = decodeFunctionData({ abi: ABI, data: input });
  if (d.functionName !== "stage") throw new Error(`not a stage call: ${d.functionName}`);
  const [id, words] = d.args as readonly [Hex, readonly bigint[]];
  return { id, words: [...words] };
}

/** ProofProbe stages under keccak256(abi.encode(caller, id)) in the verifier. */
export function probeStagingKey(caller: string, id: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [caller as Hex, id]));
}

const n = (h: Hex | string) => BigInt(h);
const lc = (s: string) => s.toLowerCase();
const topicAddr = (t: Hex) => `0x${t.slice(26)}`.toLowerCase();

export interface StageInput {
  log: RawLog; // its ProofStaged event
  tx: RawTx;
}

export interface Rebuilt {
  words: bigint[];
  stageTxs: { hash: string; block: number; words: number }[];
  /** "<uploader> / <id>" the verifier read the proof under. */
  slot: { uploader: string; key: Hex };
}

/**
 * The proof the verifier read in `prove`, from its staging: each ProofStaged event of (uploader, key) before the prove
 * transaction, in chain order, must extend the staged length by exactly its transaction's chunk (an event whose length
 * equals its chunk starts over, after an `unstage`), the transactions must be `stage(id, …)` calls from the prover's
 * sender to the contract it called, and the result must be the verifier's proof length. Pure: tested on the vectors.
 */
export function assembleStaged(
  prove: { tx: RawTx; call: ProveCall; verifier: string; proofWords: number },
  stages: StageInput[],
): Rebuilt {
  const probe = prove.call.via === "probe";
  // v5 proveStagedFrom: the proof `uploader` staged (its stage transactions are its own, to the verifier)
  const sender = prove.call.uploader ?? lc(prove.tx.from);
  const uploader = probe ? lc(prove.tx.to) : sender;
  const key = probe ? probeStagingKey(sender, prove.call.id) : prove.call.id;
  const stageTo = prove.call.uploader ? lc(prove.verifier) : lc(prove.tx.to);
  const at = (b: Hex, i: Hex) => n(b) * 100_000n + n(i);
  const proveAt = at(prove.tx.blockNumber, prove.tx.transactionIndex);
  const ordered = [...stages].sort((x, y) => Number(at(x.log.blockNumber, x.log.logIndex) - at(y.log.blockNumber, y.log.logIndex)));
  let words: bigint[] = [];
  let used: Rebuilt["stageTxs"] = [];
  for (const { log, tx } of ordered) {
    if (lc(log.address) !== lc(prove.verifier) || log.topics[0] !== TOPIC.staged) throw new Error(`stage ${tx.hash}: not a ProofStaged event of the verifier`);
    if (topicAddr(log.topics[1]) !== uploader || lc(log.topics[2]) !== lc(key)) throw new Error(`stage ${tx.hash}: staged under another (uploader, id) than the prove call reads`);
    if (at(tx.blockNumber, tx.transactionIndex) >= proveAt) continue; // after the proof: not what it read
    if (lc(tx.from) !== sender || lc(tx.to) !== stageTo) throw new Error(`stage ${tx.hash}: not sent by the prover's sender to the contract it called`);
    const s = decodeStageCall(tx.input);
    if (lc(s.id) !== lc(prove.call.id)) throw new Error(`stage ${tx.hash}: stages another id`);
    const length = Number(n(log.data));
    if (length === s.words.length) {
      words = [];
      used = [];
    }
    if (length !== words.length + s.words.length) throw new Error(`stage ${tx.hash}: staged length ${length}, expected ${words.length + s.words.length} (chunks missing or extra)`);
    words = words.concat(s.words);
    used.push({ hash: tx.hash, block: Number(n(tx.blockNumber)), words: s.words.length });
  }
  if (words.length !== prove.proofWords) throw new Error(`rebuilt ${words.length} words, the verifier's proofs have ${prove.proofWords}`);
  return { words, stageTxs: used, slot: { uploader, key } };
}

// ---------------------------------------------------------------- reads

const heads = new Map<Source, Promise<bigint>>();
export function latest(source: Source = "auto"): Promise<bigint> {
  if (!heads.has(source)) {
    const h = rpc<Hex>("eth_blockNumber", [], "index", source).then(n);
    h.catch(() => heads.delete(source));
    heads.set(source, h);
  }
  return heads.get(source)!;
}

/** eth_getLogs over [from, to] in windows of at most 10,000 blocks (the node's limit). */
export async function logsIn(address: string, topics: (Hex | null)[], from: bigint, to: bigint, bucket = "index", source: Source = "auto"): Promise<RawLog[]> {
  const out: RawLog[] = [];
  for (let a = from; a <= to; a += 10_000n) {
    const b = a + 9_999n < to ? a + 9_999n : to;
    out.push(...(await rpc<RawLog[]>("eth_getLogs", [{ address, topics, fromBlock: `0x${a.toString(16)}`, toBlock: `0x${b.toString(16)}` }], bucket, source)));
  }
  return out;
}

export interface ProvenEpoch {
  verifier: VerifierInfo;
  epoch: number;
  statementHash: Hex;
  commitment: bigint;
  /** v6: C's second element (NettingProven's commitment1). */
  commitment1?: bigint;
  count: number;
  submitter: string;
  /** The transaction that emitted NettingProven (v7: the last `queries`). */
  tx: Hex;
  /** The transaction whose calldata holds the public inputs and signatures: tx, or (v7) the `begin` before it. */
  proveTx: Hex;
  block: number;
  gasUsed: bigint;
  /** v7: every transaction of the verification, begin first, with its gas; NettingProven is in the last. */
  split?: { txs: { tx: Hex; gasUsed: bigint; what: string }[]; maxGas: bigint; totalGas: bigint };
  call: ProveCall;
  members: string[]; // qor1 per listed slot (unused slots dropped)
  nets: bigint[]; // per listed slot
  payments: { debtor: string; creditor: string; amount: bigint }[];
  /** Locks of this statement's payments afterwards (MarginLocked, read from the courts). */
  locks: { court: string; tx: Hex; block: number; index: number; debtor: string }[];
}

async function txOf(hash: string, bucket = "index", source: Source = "auto"): Promise<RawTx> {
  return rpc<RawTx>("eth_getTransactionByHash", [hash], bucket, source);
}
async function receiptOf(hash: string, bucket = "index", source: Source = "auto"): Promise<RawReceipt> {
  return rpc<RawReceipt>("eth_getTransactionReceipt", [hash], bucket, source);
}

const ZERO20 = (m: Uint8Array) => m.every((b) => b === 0);

/**
 * Every statement the `verifiers` (default: every NettingVerifier) marked netting proven, oldest first, with the court
 * locks after it (for a subset, only the locks of those verifiers' courts are read).
 */
export async function readProvenEpochs(source: Source = "auto", verifiers: VerifierInfo[] = VERIFIERS): Promise<ProvenEpoch[]> {
  const to = await latest(source);
  const out: ProvenEpoch[] = [];
  const every = verifiers.length === VERIFIERS.length;
  const lockCourts = every ? LOCK_COURTS : LOCK_COURTS.filter((c) => c.verifier && verifiers.some((v) => v.address === c.verifier));
  for (const v of verifiers) {
    const v6 = v.version >= 6;
    for (const l of await logsIn(v.address, [v6 ? TOPIC.provenV6 : TOPIC.proven], v.fromBlock, to, "index", source)) {
      const [tx, rc] = [await txOf(l.transactionHash, "index", source), await receiptOf(l.transactionHash, "index", source)];
      const split = v.version >= 7 ? await splitVerification(v, tx, rc, l.topics[1], "index", source) : undefined;
      const proveTx = split ? split.txs[0].tx : l.transactionHash;
      const call = { ...decodeProveCall(split ? (await txOf(proveTx, "index", source)).input : tx.input), version: v.version };
      const st = decodeStatement(call.statement);
      const listed = call.members.map((m, i) => ({ m, net: call.nets[i] })).filter((x) => !ZERO20(x.m));
      // data: commitment, (v6: commitment1,) count, submitter
      const data = l.data.slice(2);
      const w = (i: number) => `0x${data.slice(64 * i, 64 * i + 64)}`;
      const k = v6 ? 1 : 0;
      out.push({
        verifier: v, epoch: Number(n(l.topics[2])), statementHash: lc(l.topics[1]) as Hex,
        commitment: n(w(0)), ...(v6 ? { commitment1: n(w(1)) } : {}), count: Number(n(w(1 + k))), submitter: `0x${w(2 + k).slice(2 + 24)}`,
        tx: l.transactionHash, proveTx, block: Number(n(l.blockNumber)), gasUsed: n(rc.gasUsed), ...(split ? { split } : {}), call,
        members: listed.map((x) => qorAddress(x.m)), nets: listed.map((x) => x.net),
        payments: st.payments, locks: [],
      });
    }
  }
  const byStatement = new Map(out.map((e) => [e.statementHash, e]));
  for (const c of lockCourts) {
    for (const l of await logsIn(c.address, [TOPIC.locked], c.fromBlock, c.toBlock && c.toBlock < to ? c.toBlock : to, "index", source)) {
      const e = byStatement.get(lc(l.topics[2]) as Hex);
      if (!e) continue;
      e.locks.push({ court: c.name, tx: l.transactionHash, block: Number(n(l.blockNumber)), index: Number(n(`0x${l.data.slice(2, 66)}`)), debtor: qorAddress(bytes(topicAddr(l.topics[1]))) });
    }
  }
  return out.sort((a, b) => a.block - b.block);
}

/**
 * v7: the transactions of one verification, from the one that emitted NettingProven (a `queries` call): its session
 * (uploader, id), the VerificationBegun event of that session for the statement at or before it (the latest), and the
 * QueriesVerified events between the two. The begin transaction's calldata is what the proof is checked with.
 */
export async function splitVerification(v: VerifierInfo, last: RawTx, lastReceipt: RawReceipt, statementHash: Hex, bucket = "index", source: Source = "auto"): Promise<NonNullable<ProvenEpoch["split"]>> {
  const q = decodeQueriesCall(last.input, last.from);
  const block = n(last.blockNumber);
  const uploaderTopic = `0x${"0".repeat(24)}${q.uploader.slice(2)}` as Hex;
  const topics = (t: Hex) => [t, statementHash, uploaderTopic, q.id];
  let begun = await logsIn(v.address, topics(TOPIC.begun), block > 9_999n ? block - 9_999n : 0n, block, bucket, source);
  if (!begun.length) begun = await logsIn(v.address, topics(TOPIC.begun), v.fromBlock, block, bucket, source);
  const begin = begun.sort((a, b) => Number(n(a.blockNumber) - n(b.blockNumber)) || Number(n(a.logIndex) - n(b.logIndex))).at(-1);
  if (!begin) throw new Error(`${last.hash}: no VerificationBegun event for its session`);
  const qs = (await logsIn(v.address, topics(TOPIC.queries), n(begin.blockNumber), block, bucket, source))
    .sort((a, b) => Number(n(a.blockNumber) - n(b.blockNumber)) || Number(n(a.logIndex) - n(b.logIndex)));
  const txs: { tx: Hex; gasUsed: bigint; what: string }[] = [{ tx: begin.transactionHash, gasUsed: n((await receiptOf(begin.transactionHash, bucket, source)).gasUsed), what: "begin" }];
  for (const l of qs) {
    const range = `queries ${Number(n(`0x${l.data.slice(2, 66)}`))}–${Number(n(`0x${l.data.slice(66, 130)}`))}`;
    const gasUsed = lc(l.transactionHash) === lc(last.hash) ? n(lastReceipt.gasUsed) : n((await receiptOf(l.transactionHash, bucket, source)).gasUsed);
    txs.push({ tx: l.transactionHash, gasUsed, what: range });
  }
  const gas = txs.map((x) => x.gasUsed);
  return { txs, maxGas: gas.reduce((a, b) => (a > b ? a : b)), totalGas: gas.reduce((a, b) => a + b, 0n) };
}

/** What the verifier pinned and names: read once per verifier (eth_call). */
export interface VerifierPins {
  chainId: string;
  rollupId: string;
  operator: string; // 0x
  operatorKeyHash: Hex;
  imageId: Hex;
  court?: string; // v2
  keyHashOf: Record<string, Hex>; // v2: lower-case 0x member → pinned hash (v5, v6: MemberKeys' keyHashFor for the epoch)
  /** v5, v6: the MemberKeys registry and the DebtorSignatures contract the verifier reads (v6 only judges signatures with it). */
  memberKeys?: string;
  signatures?: string;
}

const sel = (sig: string) => keccak256(new TextEncoder().encode(sig)).slice(0, 10);
async function callIn(to: string, data: string, bucket = "index", source: Source = "auto"): Promise<Hex> {
  return rpc<Hex>("eth_call", [{ to, data }, "latest"], bucket, source);
}
function abiString(h: Hex): string {
  const b = bytes(h);
  const off = Number(BigInt(hex0x(b.subarray(0, 32))));
  const len = Number(BigInt(hex0x(b.subarray(off, off + 32))));
  return new TextDecoder().decode(b.subarray(off + 32, off + 32 + len));
}

const pins = new Map<string, Promise<VerifierPins>>();
/**
 * What the verifier pinned and names. v5 and v6 pin nothing themselves: the operator's and the members' key hashes are MemberKeys'
 * keyHashFor(court, account, epoch, provenAt) for the proven statement (`at`), and a key the registry no longer returns
 * is the verifier's keyOfHash.
 */
export function verifierPins(v: VerifierInfo, members: string[] = [], at?: { epoch: bigint; provenAt: bigint }, bucket = "index", source: Source = "auto"): Promise<VerifierPins> {
  const k = `${v.address}:${members.join(",")}:${at?.epoch ?? ""}:${at?.provenAt ?? ""}:${bucket}:${source}`;
  if (!pins.has(k)) {
    const call = (to: string, data: string) => callIn(to, data, bucket, source);
    pins.set(k, (async () => {
      const word = (h: Hex) => `0x${h.slice(2, 66)}` as Hex;
      const addrOf = async (fn: string) => `0x${(await call(v.address, sel(fn))).slice(26, 66)}`;
      if (v.version >= 5) {
        const court = await addrOf("court()"), memberKeys = await addrOf("memberKeys()");
        const pad = (x: bigint | string) => (typeof x === "string" ? `${"0".repeat(24)}${x.slice(2).toLowerCase()}` : x.toString(16).padStart(64, "0"));
        const keyHashFor = async (a: string) => word(await call(memberKeys, `${sel("keyHashFor(address,address,uint64,uint64)")}${pad(court)}${pad(a)}${pad(at?.epoch ?? 0n)}${pad(at?.provenAt ?? 0n)}`));
        const operator = await addrOf("operator()");
        const p: VerifierPins = {
          chainId: abiString(await call(v.address, sel("chainId()"))), rollupId: abiString(await call(v.address, sel("rollupId()"))),
          operator, operatorKeyHash: await keyHashFor(operator), imageId: word(await call(v.address, sel("imageId()"))),
          court, keyHashOf: {}, memberKeys, signatures: await addrOf("signatures()"),
        };
        for (const m of members) p.keyHashOf[lc(m)] = await keyHashFor(m);
        return p;
      }
      const p: VerifierPins = {
        chainId: abiString(await call(v.address, sel("chainId()"))),
        rollupId: abiString(await call(v.address, sel("rollupId()"))),
        operator: `0x${(await call(v.address, sel("operator()"))).slice(26, 66)}`,
        operatorKeyHash: word(await call(v.address, sel("operatorKeyHash()"))),
        imageId: word(await call(v.address, sel("imageId()"))),
        keyHashOf: {},
      };
      if (v.version >= 2) {
        p.court = `0x${(await call(v.address, sel("court()"))).slice(26, 66)}`;
        for (const m of members) p.keyHashOf[lc(m)] = word(await call(v.address, `${sel("keyHashOf(address)")}${"0".repeat(24)}${m.slice(2).toLowerCase()}`));
      }
      return p;
    })());
    pins.get(k)!.catch(() => pins.delete(k));
  }
  return pins.get(k)!;
}

/** The proof a prove (or probe) transaction was checked with, rebuilt from its staging calldata. */
export async function rebuildProof(
  proveTx: Hex, v: VerifierInfo, source: Source = "auto", onProgress?: (done: number, total: number) => void,
): Promise<Rebuilt & { call: ProveCall; tx: RawTx }> {
  const bucket = proveTx.toLowerCase();
  const tx = await txOf(proveTx, bucket, source);
  const call = { ...decodeProveCall(tx.input), version: v.version };
  const probe = call.via === "probe";
  const uploader = probe ? lc(tx.to) : call.uploader ?? lc(tx.from);
  const key = probe ? probeStagingKey(tx.from, call.id) : call.id;
  const block = n(tx.blockNumber);
  const uploaderTopic = `0x${"0".repeat(24)}${uploader.slice(2)}` as Hex;
  const logs = await logsIn(v.address, [TOPIC.staged, uploaderTopic, key], block > 9_999n ? block - 9_999n : 0n, block, bucket, source);
  const stages: StageInput[] = [];
  onProgress?.(0, logs.length);
  for (const log of logs) {
    stages.push({ log, tx: await txOf(log.transactionHash, bucket, source) });
    onProgress?.(stages.length, logs.length);
  }
  return { ...assembleStaged({ tx, call, verifier: v.address, proofWords: v.proofWords }, stages), call, tx };
}

export interface ProbeRefusal {
  probe: string;
  version: VerifierInfo["version"];
  tx: Hex;
  block: number;
  gasUsed: bigint;
  selector: Hex;
  error: string;
  epoch: number;
  statementHash: Hex;
  /** v2: the gas the probe passed on to the verifier (it refuses to run under 20M, audit L-3). */
  gasBefore?: bigint;
}

/** Every proof ProofProbe v1 and v2 saw the verifier refuse (ProveRefused), read from the chain. */
export async function readProbeRefusals(source: Source = "auto"): Promise<ProbeRefusal[]> {
  const to = await latest(source);
  const out: ProbeRefusal[] = [];
  for (const p of PROBES) {
    for (const l of await logsIn(p.address, [p.version >= 2 ? TOPIC.refusedV2 : TOPIC.refusedV1], p.fromBlock, to, "index", source)) {
      const [tx, rc] = [await txOf(l.transactionHash, "index", source), await receiptOf(l.transactionHash, "index", source)];
      const c = decodeProveCall(tx.input);
      const selector = l.topics[2].slice(0, 10) as Hex;
      // data: offset, uint256 gasBefore (v2), then the revert bytes
      const gasBefore = p.version >= 2 ? n(`0x${l.data.slice(66, 130)}`) : undefined;
      out.push({
        probe: p.address, version: p.version, tx: l.transactionHash, block: Number(n(l.blockNumber)), gasUsed: n(rc.gasUsed),
        selector, error: ERRORS[selector] ?? selector, epoch: Number(decodeStatement(c.statement).epoch), statementHash: hex0x(sha256(c.statement)), gasBefore,
      });
    }
  }
  return out.sort((a, b) => a.block - b.block);
}

/**
 * v5: the debtors' signatures a proof's slots carry, per obligation slot: every attestLeaves call to the verifier's
 * DebtorSignatures that emitted LeafAttested for the epoch before the proof, decoded from its calldata; a slot gets the
 * signature attested for (its debtor, its leaf). runChecks verifies each with ML-DSA-87.
 */
export async function debtorSignatures(v: VerifierInfo, signatures: string, call: ProveCall, proveBlock: bigint, bucket = "index", source: Source = "auto"): Promise<(Uint8Array | undefined)[]> {
  const epoch = decodeStatement(call.statement).epoch;
  const logs = await logsIn(signatures, [TOPIC.leafAttested, `0x${epoch.toString(16).padStart(64, "0")}` as Hex], v.fromBlock, proveBlock, bucket, source);
  const byKey = new Map<string, Uint8Array>();
  for (const h of [...new Set(logs.map((l) => l.transactionHash))]) {
    const tx = await txOf(h, bucket, source);
    if (lc(tx.to ?? "") !== lc(signatures)) continue; // relayed through another contract: not decoded
    const d = decodeFunctionData({ abi: ATTEST_ABI, data: tx.input });
    const [e, ds, ls, ss] = d.args as readonly [bigint, readonly string[], readonly bigint[], readonly Hex[]];
    if (e !== epoch) continue;
    ds.forEach((x, i) => byKey.set(`${lc(x)}:${ls[i]}`, bytes(ss[i])));
  }
  return (call.leaves ?? []).map((leaf, i) => {
    const d = call.debtors?.[i] ?? 0;
    return d ? byKey.get(`${hex0x(call.members[d - 1]).toLowerCase()}:${leaf}`) : undefined;
  });
}

/** A recorded transaction's receipt as the chain returns it now: status and gas (reverted ones keep no logs). */
export async function receiptSummary(hash: string, source: Source = "auto"): Promise<{ ok: boolean; gasUsed: bigint; block: number } | undefined> {
  try {
    const rc = await receiptOf(hash, "index", source);
    return rc ? { ok: n(rc.status) === 1n, gasUsed: n(rc.gasUsed), block: Number(n(rc.blockNumber)) } : undefined;
  } catch {
    return undefined;
  }
}

/** The listed (non-zero) member slots of a prove call, as lower-case 0x addresses: what verifierPins reads keys for. */
export const listedMembers = (members: Uint8Array[]): string[] => members.filter((m) => !ZERO20(m)).map((m) => hex0x(m).toLowerCase());

/** v5: when the statement was proven (the verifier's record), for MemberKeys' keyHashFor. */
export async function provenAtOf(v: VerifierInfo, statementHash: Hex, bucket = "index", source: Source = "auto"): Promise<bigint> {
  const r = await callIn(v.address, `${sel("proven(bytes32)")}${statementHash.slice(2)}`, bucket, source);
  return BigInt(`0x${r.slice(2 + 64 * 4, 2 + 64 * 5)}`);
}

/** v5: a key the registry no longer returns, from the verifier's key store (keyOfHash), or undefined. */
export async function storedKey(v: VerifierInfo, keyHash: Hex, bucket = "index", source: Source = "auto"): Promise<Uint8Array | undefined> {
  const r = bytes(await callIn(v.address, `${sel("keyOfHash(bytes32)")}${keyHash.slice(2)}`, bucket, source));
  const off = Number(BigInt(hex0x(r.subarray(0, 32))));
  const len = Number(BigInt(hex0x(r.subarray(off, off + 32))));
  return len ? r.slice(off + 32, off + 32 + len) : undefined;
}

/**
 * A value read through `live` (not an EVM call: a registry key from the REST), kept in the proof's recording under
 * `key` so that a recorded pass needs nothing but that one file. A recorded pass reads it from there only.
 */
async function recordedValue(bucket: string, key: string, source: Source, live: () => Promise<string | null>): Promise<string | null> {
  if (source === "recorded" || dataSource() === "snapshot") {
    const f = await bucketFile(bucket);
    if (!(key in f)) throw new NotRecorded(`not in the proof recording: ${key}`);
    return f[key] as string | null;
  }
  const v = await live();
  if (recorder) (recorder[bucket] ??= {})[key] = v;
  return v;
}

export type CaseStage = { stage: "staging"; done: number; total: number } | { stage: "keys" } | { stage: "signatures" };

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Everything the browser verifier needs for one proof, read for the prove (or probe) transaction `proveTx`: the proof
 * rebuilt from its staging calldata, the verifier's pins, the registered keys and (v5) the debtors' attested
 * signatures (v6 has none: every member's cosign6 over its debt-set root is in the prove calldata). Every read goes into the proof's own recording (stark/chain/<prove tx>.json), so with source
 * "recorded" the case is rebuilt from that one bundled file, with no network but the file.
 */
export async function proofCase(
  proveTx: Hex, v: VerifierInfo, registryKey: (qorAddress: string) => Promise<Uint8Array | undefined>,
  source: Source = "auto", onStage?: (s: CaseStage) => void,
): Promise<{ c: ProofCase; rebuild: { words: number; stageTxs: Rebuilt["stageTxs"]; ms: number } }> {
  const bucket = proveTx.toLowerCase();
  const t0 = now();
  const r = await rebuildProof(proveTx, v, source, (done, total) => onStage?.({ stage: "staging", done, total }));
  const rebuild = { words: r.words.length, stageTxs: r.stageTxs, ms: now() - t0 };
  onStage?.({ stage: "keys" });
  // v5, v6: keys as MemberKeys assigned them for the statement's epoch when it was proven
  const at = v.version >= 5
    ? { epoch: decodeStatement(r.call.statement).epoch, provenAt: await provenAtOf(v, `0x${bytesToHex(sha256(r.call.statement))}`, bucket, source) }
    : undefined;
  const pins = await verifierPins(v, listedMembers(r.call.members), at, bucket, source);
  const registered = async (a: string) => {
    const q = qorAddress(bytes(a));
    const h = await recordedValue(bucket, `pqc:${q}`, source, async () => {
      const k = await registryKey(q);
      return k ? bytesToHex(k) : null;
    });
    return h ? hexToBytes(h) : undefined;
  };
  // a key the registry no longer returns (rotated after the epoch) comes from the verifier's key store
  const keyOf = async (a: string, h?: string) => {
    const k = await registered(a);
    if (v.version < 5 || !h || (k && keccak256(k).toLowerCase() === h.toLowerCase())) return k;
    return (await storedKey(v, h as Hex, bucket, source)) ?? k;
  };
  const operatorKey = await keyOf(pins.operator, pins.operatorKeyHash);
  const memberKeys: (Uint8Array | undefined)[] = [];
  for (const m of r.call.members) memberKeys.push(ZERO20(m) ? undefined : await keyOf(hex0x(m), pins.keyHashOf[hex0x(m).toLowerCase()]));
  if (v.version === 5) onStage?.({ stage: "signatures" });
  const debtorSigs = v.version === 5 && pins.signatures ? await debtorSignatures(v, pins.signatures, r.call, n(r.tx.blockNumber), bucket, source) : undefined;
  const c: ProofCase = {
    version: r.call.version, statement: r.call.statement, members: r.call.members, nets: r.call.nets, commitment: r.call.commitment,
    operatorSignature: r.call.operatorSignature, memberSigs: r.call.memberSigs, words: r.words,
    scope: { chainId: pins.chainId, rollupId: pins.rollupId }, imageId: bytes(pins.imageId), court: pins.court, verifier: v.address,
    operatorKey, operatorKeyHash: pins.operatorKeyHash, memberKeys,
    memberKeyHashes: r.call.members.map((m) => pins.keyHashOf[hex0x(m).toLowerCase()]),
    ...(v.version === 5 ? { leaves: r.call.leaves, debtors: r.call.debtors, debtorSigs } : {}),
    // v6: no per-obligation debtor; C's second element and the debt-set roots every member co-signed (cosign6)
    ...(v.version >= 6 ? { commitment1: r.call.commitment1, roots: r.call.roots } : {}),
  };
  return { c, rebuild };
}

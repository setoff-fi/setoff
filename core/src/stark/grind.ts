// The proof-of-work search of the STARK transcript, spread over worker threads: find a u64 nonce such that
// keccak256(s ‖ nonce) starts with `bits` zero bits (merkle.ts, Transcript.grind). 26 bits is 2^26 ≈ 67M hashes on
// average, about 10 minutes on one thread in TypeScript, so the search runs on several threads at once; the caller
// blocks (Atomics.wait) until one finds a nonce, so `prove` stays synchronous. The result is checked again by the
// caller with the ordinary single-threaded code (acceptNonce), so a bug here can only cost time, never soundness.
// Node's modules are loaded on demand (process.getBuiltinModule), so this file also bundles for the browser, where
// grindParallel returns undefined and the caller searches on its own thread.

type NodeModules = {
  Worker: typeof import("node:worker_threads").Worker;
  availableParallelism: () => number;
  sha3: string;
};
let node: NodeModules | null | undefined;
function nodeModules(): NodeModules | null {
  if (node !== undefined) return node;
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
  if (!get) return (node = null);
  const wt = get("node:worker_threads") as typeof import("node:worker_threads");
  const os = get("node:os") as typeof import("node:os");
  const mod = get("node:module") as typeof import("node:module");
  return (node = { Worker: wt.Worker, availableParallelism: os.availableParallelism, sha3: mod.createRequire(import.meta.url).resolve("@noble/hashes/sha3") });
}

// Each worker scans nonces start, start + stride, … with Keccak-f[1600] applied in place to one padded block
// (40-byte message, rate 136: 0x01 after the message, 0x80 at byte 135), checking the shared flag every 4096 tries.
const WORKER = `
const { workerData } = require("node:worker_threads");
const { keccakP } = require(workerData.sha3);
const { seed, bits, start, stride, flag } = workerData;
const st = new Uint32Array(50), b = new Uint8Array(st.buffer);
const shared = new Int32Array(flag);
const fullBytes = bits >> 3, rest = bits & 7, mask = rest ? (0xff << (8 - rest)) & 0xff : 0;
let n = start;
for (let i = 0; ; i++) {
  if ((i & 4095) === 0 && Atomics.load(shared, 0) !== 0) break;
  st.fill(0);
  b.set(seed, 0);
  let v = n;
  for (let k = 39; k >= 32; k--) { b[k] = v % 256; v = Math.floor(v / 256); }
  b[40] = 0x01;
  b[135] = 0x80;
  keccakP(st, 24);
  let ok = true;
  for (let k = 0; k < fullBytes; k++) if (b[k] !== 0) { ok = false; break; }
  if (ok && rest && (b[fullBytes] & mask) !== 0) ok = false;
  if (ok) {
    if (Atomics.compareExchange(shared, 0, 0, 1) === 0) {
      shared[1] = n % 2 ** 32;
      shared[2] = Math.floor(n / 2 ** 32);
      Atomics.notify(shared, 0);
    }
    break;
  }
  n += stride;
}
`;

/** Threads for the search: STARK_THREADS, else all cores but two (at least 2, at most 12); 1 outside Node. */
export function grindThreads(): number {
  const env = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.STARK_THREADS);
  if (Number.isInteger(env) && env > 0) return env;
  const n = nodeModules();
  return n ? Math.max(2, Math.min(12, n.availableParallelism() - 2)) : 1;
}

/** A nonce for transcript state `s`, or undefined when threads are unavailable (the caller then searches itself). */
export function grindParallel(s: Uint8Array, bits: number, threads = grindThreads()): bigint | undefined {
  const n = nodeModules();
  if (!n || threads < 2) return undefined;
  const flag = new SharedArrayBuffer(12);
  const shared = new Int32Array(flag);
  const workers: InstanceType<NodeModules["Worker"]>[] = [];
  try {
    for (let t = 0; t < threads; t++) {
      workers.push(new n.Worker(WORKER, { eval: true, workerData: { sha3: n.sha3, seed: s, bits, start: t, stride: threads, flag } }));
    }
    // Blocks this thread until a worker sets the flag (the workers run on their own threads meanwhile).
    while (Atomics.load(shared, 0) === 0) Atomics.wait(shared, 0, 0, 1000);
    return BigInt(shared[1] >>> 0) + (BigInt(shared[2] >>> 0) << 32n);
  } catch {
    return undefined;
  } finally {
    Atomics.store(shared, 0, 1);
    for (const w of workers) void w.terminate();
  }
}

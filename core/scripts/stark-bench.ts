// Proving time, memory and proof size of the v3 transcript at a given AIR size (8 member slots, S obligation slots):
// what sizing NettingVerifierV3 rested on (evidence/stark-onchain.md, "Size"). S = 64 is the deployed AIR; other sizes
// use PARAMS_V3 with a benchmark shape that no deployed verifier accepts.
//   npx tsx scripts/stark-bench.ts [slots = 64] [obligations = slots]
import { PARAMS_V3, prove, verify, type StarkParams } from "../src/stark/stark.ts";
import { proofWords } from "../src/stark/netting-proof.ts";

const slots = Number(process.argv[2] ?? 64);
const n = Number(process.argv[3] ?? slots);
const params: StarkParams = slots === 64 ? PARAMS_V3 : { ...PARAMS_V3, benchShape: { members: 8, slots } };
const obligations = Array.from({ length: n }, (_, i) => ({ debtor: i % 8, creditor: (i + 1 + ((i >> 3) % 7)) % 8, amount: BigInt(1_000 + 7 * i) }));
const nets = new Array<bigint>(8).fill(0n);
for (const o of obligations) {
  nets[o.debtor] -= o.amount;
  nets[o.creditor] += o.amount;
}
const members = Array.from({ length: 8 }, (_, i) => new Uint8Array(20).fill(i + 1));
let peak = 0;
const t0 = Date.now();
const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 200);
const steps: Record<string, number> = {};
const { proof, pub } = prove({ obligations, salt: 12345n, statementHash: new Uint8Array(32).fill(7), nets, members }, (s) => {
  steps[s] = (Date.now() - t0) / 1000;
  peak = Math.max(peak, process.memoryUsage().rss);
}, params);
clearInterval(timer);
const proving = (Date.now() - t0) / 1000;
const t1 = Date.now();
const ok = verify(pub, proof, params).ok;
const words = proofWords(proof).length;
console.log(JSON.stringify({ slots, obligations: n, provingSeconds: proving, steps, verifySeconds: (Date.now() - t1) / 1000, ok, words, bytes: 32 * words, peakRssMB: Math.round(peak / 1e6) }));

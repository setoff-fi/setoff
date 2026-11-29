// Netting STARKs in the browser (docs/PROTOCOL.md §3.12): the RISC Zero verifier compiled to WASM checks the receipt,
// then the journal is checked against the outsider replay (operator-signed opening and statement) and the parties'
// keys in the chain's PQC registry. Nothing here needs a key.
import {
  bytesToHex, checkStarkJournal, decodeStarkJournal, encodeOpening, hexToBytes, sha256, starkParties, STARK_FLAG_COMMITMENT,
  type EpochView, type JournalCheck, type StarkBundle,
} from "@setoff/core";
import { evmClient } from "./court.ts";

/** Published proof bundles (web/public/stark/, copied from evidence/stark/). */
export const PROVED: { epoch: number; file: string; signatures: boolean }[] = [{ epoch: 19, file: "epoch-19-nosig.json", signatures: false }];

export interface BrowserStarkVerdict {
  stark: boolean;
  starkError?: string;
  verifyMs: number;
  imageId: string;
  /** The on-chain netting STARK's Poseidon commitment this receipt binds to the signed obligations (hex, §3.13). */
  commitment?: string;
  /** NettingVerifier (on chain, §3.13) proved this statement, with this same commitment. */
  onChain?: { proven: boolean; sameCommitment: boolean };
  journal: JournalCheck;
  committed: boolean;
  valid: boolean;
}

type Wasm = {
  verifyImage(receipt: Uint8Array, imageId: string): string; imageId(): string; imageIds(): string[]; receiptSha256(receipt: Uint8Array): string;
};
let wasm: Promise<Wasm> | undefined;
async function loadWasm(): Promise<Wasm> {
  wasm ??= import("./stark-wasm/setoff_stark_wasm.js").then(async (m) => {
    await m.default();
    return m as unknown as Wasm;
  });
  return wasm;
}

export async function fetchBundle(file: string): Promise<StarkBundle & { commitment?: { tx: string } }> {
  const res = await fetch(`${import.meta.env.BASE_URL}stark/${file}`);
  if (!res.ok) throw new Error(`no proof bundle ${file} (HTTP ${res.status})`);
  return res.json();
}

function b64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The NettingVerifier on the EVM lane (deployments/qorechain-diana.json, docs/PROTOCOL.md §3.13). */
export const NETTING_VERIFIER = "0x49e3f5bddb228d510a94b7311426dc5302b9d4b1";
/** Every NettingVerifier (v1, v2, v3; same `proven` view): a receipt's statement is looked up in each, in this order. */
export const NETTING_VERIFIERS = [NETTING_VERIFIER, "0xa1dda7ed9f0a4af7b1c42f59e11c0e082321b733", "0xcceee0453a1984243d7469c178c5f810e3f83f8b"] as const;
const provenAbi = [{
  type: "function", name: "proven", stateMutability: "view", inputs: [{ name: "statementHash", type: "bytes32" }],
  outputs: [{ name: "", type: "bool" }, { name: "commitment", type: "uint256" }, { name: "epoch", type: "uint64" }, { name: "count", type: "uint32" }, { name: "provenAt", type: "uint64" }],
}] as const;

/** Whether NettingVerifier proved this statement, and with this commitment (read-only call). */
async function nettingVerified(statementHash: string, commitment: string): Promise<{ proven: boolean; sameCommitment: boolean } | undefined> {
  let last: { proven: boolean; sameCommitment: boolean } | undefined;
  for (const address of NETTING_VERIFIERS) {
    try {
      const [proven, c] = (await evmClient.readContract({ address, abi: provenAbi, functionName: "proven", args: [`0x${statementHash}`] })) as readonly [boolean, bigint, bigint, number, bigint];
      last = { proven, sameCommitment: proven && c === BigInt(`0x${commitment}`) };
      if (proven) return last;
    } catch {
      // try the next verifier
    }
  }
  return last;
}

/** Pure part: the journal against an epoch of the outsider replay. */
export async function checkAgainstChain(
  journalHex: string,
  epochs: Map<bigint, EpochView>,
  pqcKey: (a: string) => Promise<Uint8Array | undefined>,
): Promise<{ check: JournalCheck; view?: EpochView }> {
  const journal = decodeStarkJournal(hexToBytes(journalHex));
  const want = bytesToHex(journal.statementHash);
  const view = [...epochs.values()].find((e) => e.statements.some((s) => bytesToHex(s.hash) === want));
  if (!view?.opening) return { check: { ok: false, checks: { "statement posted by the operator on chain": false } } };
  const s = view.statements.find((x) => bytesToHex(x.hash) === want)!;
  const parties = starkParties(view.opening);
  const keys = await Promise.all(parties.map(async (p) => (await pqcKey(p)) ?? new Uint8Array()));
  const check = checkStarkJournal(journal, { opening: encodeOpening(view.opening), statement: s.bytes, parties, keys });
  check.checks = { "statement posted by the operator on chain (ML-DSA-87)": s.validSig, ...check.checks };
  check.ok = check.ok && s.validSig;
  return { check, view };
}

export async function verifyInBrowser(
  bundle: StarkBundle,
  epochs: Map<bigint, EpochView>,
  pqcKey: (a: string) => Promise<Uint8Array | undefined>,
): Promise<BrowserStarkVerdict> {
  const w = await loadWasm();
  const receipt = b64(bundle.receipt);
  let stark = false, starkError: string | undefined;
  const t = performance.now();
  try {
    if (w.receiptSha256(receipt) !== bundle.receiptSha256) throw new Error("receiptSha256 does not match the receipt");
    if (!w.imageIds().includes(bundle.imageId)) throw new Error(`bundle names image ${bundle.imageId}, not one this verifier pins`);
    stark = w.verifyImage(receipt, bundle.imageId) === bundle.journal;
    if (!stark) starkError = "the bundle's journal is not the receipt's journal";
  } catch (e) {
    starkError = e instanceof Error ? e.message : String(e);
  }
  const verifyMs = performance.now() - t;
  const { check, view } = await checkAgainstChain(bundle.journal, epochs, pqcKey);
  const jh = bytesToHex(sha256(hexToBytes(bundle.journal)));
  const committed = !!view?.proofs.some(({ proof: p }) =>
    bytesToHex(p.imageId) === bundle.imageId && bytesToHex(p.journalHash) === jh && bytesToHex(p.receiptHash) === bundle.receiptSha256);
  const j = decodeStarkJournal(hexToBytes(bundle.journal));
  const commitment = j.flags & STARK_FLAG_COMMITMENT ? bytesToHex(j.commitment) : undefined;
  const onChain = view && commitment ? await nettingVerified(bytesToHex(j.statementHash), commitment) : undefined;
  return { stark, starkError, verifyMs, imageId: bundle.imageId, commitment, onChain, journal: check, committed, valid: stark && check.ok };
}

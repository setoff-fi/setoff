// PROOF.md: every claim in evidence/claims.json, re-checked against qorechain-diana.
//
// For each claim it re-reads the transaction (native: REST; EVM: JSON-RPC) and checks the facts recorded with it:
// success, message type, signer, Setoff post kind, qledger-v1 payload, events and their attributes; or, on the EVM lane,
// sender, contract and the function called. A reverted transaction keeps no revert data on chain, so for a claimed
// refusal with a named error (`replayError`) the call is replayed with eth_call at the block before it, from the same
// sender with the same calldata, and the error it returns must be that one. It then writes PROOF.md at the repo root.
//
//   tsx src/proof.ts            write PROOF.md
//   tsx src/proof.ts --check    the same, and exit 1 if any claim no longer holds
import { clearingCourtAbi } from "./abi/ClearingCourt.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, decodeEventLog, http, parseAbi, toFunctionSelector, type Abi, type Hex } from "viem";
import { anchorVerifierAbi } from "./abi/AnchorVerifier.ts";
import { nettingVerifierAbi } from "./abi/NettingVerifier.ts";
import { proofProbeAbi } from "./abi/ProofProbe.ts";

import { nettingVerifierV2Abi } from "./abi/NettingVerifierV2.ts";
import { proofProbeV2Abi } from "./abi/ProofProbeV2.ts";
import { nettingVerifierV3Abi } from "./abi/NettingVerifierV3.ts";
import { proofProbeV3Abi } from "./abi/ProofProbeV3.ts";
import { nettingVerifierV4Abi } from "./abi/NettingVerifierV4.ts";
import { proofProbeV4Abi } from "./abi/ProofProbeV4.ts";
import { nettingVerifierV5Abi } from "./abi/NettingVerifierV5.ts";
import { nettingVerifierV6Abi } from "./abi/NettingVerifierV6.ts";
import { nettingVerifierV7Abi } from "./abi/NettingVerifierV7.ts";
import { revertProbeAbi } from "./abi/RevertProbe.ts";
import { debtorSignaturesAbi } from "./abi/DebtorSignatures.ts";
import { anchorRegistryAbi } from "./abi/AnchorRegistry.ts";

const EVENT_ABIS: Abi[] = [clearingCourtAbi as Abi, anchorVerifierAbi as Abi, nettingVerifierAbi as Abi, proofProbeAbi as Abi, nettingVerifierV2Abi as Abi, proofProbeV2Abi as Abi,
  nettingVerifierV3Abi as Abi, proofProbeV3Abi as Abi, nettingVerifierV4Abi as Abi, proofProbeV4Abi as Abi,
  nettingVerifierV5Abi as Abi, nettingVerifierV6Abi as Abi, nettingVerifierV7Abi as Abi, revertProbeAbi as Abi, debtorSignaturesAbi as Abi, anchorRegistryAbi as Abi,
  parseAbi(["event KeyRotated(address indexed court, address indexed account, bytes32 oldKeyHash, bytes32 newKeyHash, uint64 effectiveEpoch, uint256 index)"]) as Abi];
import { decodeQledgerTx } from "@qorechain/rdk";
import { REST } from "./chain.ts";
import { sleep } from "./util.ts";

const root = new URL("../../", import.meta.url).pathname;
const EVM_RPC = "https://evm-testnet.qore.host";

interface NativeCheck {
  type: string;
  signer: string;
  stf1Kind?: number;
  qledgerTx?: boolean;
  events?: { type: string; attrs?: Record<string, string> }[];
}
interface EvmCheck {
  to: string | null;
  function: string | null;
  from: string;
  /** An event the transaction must emit, with argument values (decimal strings for numbers, lowercase addresses). */
  event?: { name: string; args: Record<string, string> };
  /** "reverted" for a claim that a call was refused on chain (default: the transaction succeeded). */
  status?: "reverted";
  /** For a reverted call: the custom error (e.g. "NettingNotProven(bytes32)") an eth_call replay at the block before must return. */
  replayError?: string;
}
interface Claim {
  id: string;
  requirement: string;
  claim: string;
  lane: "native" | "evm";
  tx: string;
  evidence: string;
  check: NativeCheck | EvmCheck;
}

const file = JSON.parse(readFileSync(`${root}evidence/claims.json`, "utf8")) as { chainId: string; rollupId: string; claims: Claim[] };
const evm = createPublicClient({ transport: http(EVM_RPC) });

async function withRetry<T>(f: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i + 1 >= tries) throw e;
      await sleep(1000 * (i + 1));
    }
  }
}

/** Every `qor1…` string anywhere in a message. */
function addresses(x: unknown, out = new Set<string>()): Set<string> {
  if (typeof x === "string" && x.startsWith("qor1")) out.add(x);
  else if (x && typeof x === "object") for (const v of Object.values(x)) addresses(v, out);
  return out;
}

async function checkNative(c: Claim): Promise<{ height: number; problems: string[] }> {
  const k = c.check as NativeCheck;
  const j = await withRetry(async () => {
    const res = await fetch(`${REST}/cosmos/tx/v1beta1/txs/${c.tx}`, { headers: { "user-agent": "setoff-proof" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as {
      tx: { body: { messages: Record<string, unknown>[] } };
      tx_response: { height: string; code: number; events: { type: string; attributes: { key: string; value: string }[] }[] };
    };
  });
  const problems: string[] = [];
  const r = j.tx_response;
  const m = j.tx.body.messages[0];
  if (r.code !== 0) problems.push(`code ${r.code}`);
  if (m["@type"] !== k.type) problems.push(`type ${m["@type"]}`);
  if (!addresses(m).has(k.signer)) problems.push(`signer ${k.signer.slice(0, 12)}… absent`);
  const data = typeof m.data === "string" ? Buffer.from(m.data, "base64") : undefined;
  if (k.stf1Kind !== undefined && !(data && data.subarray(0, 4).toString() === "STF1" && data[4] === k.stf1Kind)) problems.push(`not a Setoff post of kind ${k.stf1Kind}`);
  if (k.qledgerTx && !(data && decodeQledgerTx(data))) problems.push("not a qledger-v1 transaction");
  for (const want of k.events ?? []) {
    const hit = r.events.find((e) => {
      if (e.type !== want.type) return false;
      const a = Object.fromEntries(e.attributes.map((x) => [x.key, x.value]));
      return Object.entries(want.attrs ?? {}).every(([key, v]) => a[key] === v);
    });
    if (!hit) problems.push(`event ${want.type}${want.attrs ? " " + JSON.stringify(want.attrs) : ""} missing`);
  }
  return { height: Number(r.height), problems };
}

async function checkEvm(c: Claim): Promise<{ height: number; problems: string[] }> {
  const k = c.check as EvmCheck;
  const [tx, rc] = await withRetry(() => Promise.all([evm.getTransaction({ hash: c.tx as Hex }), evm.getTransactionReceipt({ hash: c.tx as Hex })]));
  const problems: string[] = [];
  if (rc.status !== (k.status ?? "success")) problems.push(`status ${rc.status}`);
  if (tx.from.toLowerCase() !== k.from) problems.push(`from ${tx.from}`);
  if (k.to === null) {
    if (tx.to !== null || !rc.contractAddress) problems.push("not a contract creation");
  } else {
    if (tx.to?.toLowerCase() !== k.to) problems.push(`to ${tx.to}`);
    if (k.function && tx.input.slice(0, 10) !== toFunctionSelector(`function ${k.function}`)) problems.push(`not ${k.function}`);
  }
  if (k.replayError) {
    const want = toFunctionSelector(`function ${k.replayError}`);
    const got = await withRetry(async () => {
      const res = await fetch(EVM_RPC, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ from: tx.from, to: tx.to, data: tx.input, gas: `0x${tx.gas.toString(16)}` }, `0x${(rc.blockNumber - 1n).toString(16)}`] }),
      });
      const j = (await res.json()) as { result?: string; error?: { data?: string; message?: string } };
      return j.error?.data ?? (j.result !== undefined ? "success" : j.error?.message ?? "no answer");
    });
    if (String(got).slice(0, 10) !== want) problems.push(`replay at block ${rc.blockNumber - 1n} returned ${String(got).slice(0, 10)}, not ${k.replayError}`);
  }
  if (k.event) {
    const found = rc.logs.some((l) => {
      for (const abi of EVENT_ABIS) {
        try {
          const d = decodeEventLog({ abi, data: l.data, topics: l.topics }) as unknown as { eventName: string; args: Record<string, unknown> };
          if (d.eventName !== k.event!.name) continue;
          return Object.entries(k.event!.args).every(([key, want]) => String(d.args[key]).toLowerCase() === want.toLowerCase());
        } catch { /* another contract's event */ }
      }
      return false;
    });
    if (!found) problems.push(`no ${k.event.name} event with ${JSON.stringify(k.event.args)}`);
  }
  return { height: Number(rc.blockNumber), problems };
}

const rows: { c: Claim; height: number; problems: string[] }[] = [];
for (const c of file.claims) {
  let out: { height: number; problems: string[] };
  try {
    out = c.lane === "native" ? await checkNative(c) : await checkEvm(c);
  } catch (e) {
    out = { height: 0, problems: [`not found: ${(e as Error).message.slice(0, 80)}`] };
  }
  rows.push({ c, ...out });
  console.log(`${c.id.padEnd(4)} ${out.problems.length ? "✗ " + out.problems.join("; ") : "✓"} ${c.claim.slice(0, 90)}`);
  await sleep(500); // ≤2 REST requests per second
}

const tip = await withRetry(async () => {
  const res = await fetch(`${REST}/cosmos/base/tendermint/v1beta1/blocks/latest`, { headers: { "user-agent": "setoff-proof" } });
  return Number(((await res.json()) as { block: { header: { height: string } } }).block.header.height);
});
const ok = rows.filter((r) => !r.problems.length).length;
const date = new Date().toISOString().slice(0, 16).replace("T", " ");
// Native transactions open in the explorer; EVM ones are shown with their hash (check them with
// `cast receipt <hash> --rpc-url https://evm-testnet.qore.host`), since the explorer opens the native lane.
const link = (c: Claim) =>
  c.lane === "evm" ? `\`${c.tx.slice(0, 12)}…\`` : `[\`${c.tx.slice(0, 10)}…\`](https://explore.qore.network/tx/${c.tx})`;

let md = `# Proof\n\n**${ok} of ${rows.length} claims re-checked against ${file.chainId} at height ${tip.toLocaleString("en")}** (${date} UTC).\n\n`;
md += `Generated by \`npm run proof\` in \`ops/\` from [\`evidence/claims.json\`](evidence/claims.json). Each claim names the transaction that proves it and the facts re-read from the chain: success, message type, signer, Setoff post kind, qledger-v1 payload and events with their amounts (native lane), or sender, contract, function and emitted events with their values (EVM lane). \`npm run proof:check\` fails if any claim stops holding; it runs every 6 hours in CI.\n\n`;
md += `| Id | Requirement | Claim | Transaction | Height | Check |\n|---|---|---|---|---|---|\n`;
for (const r of rows) {
  md += `| ${r.c.id} | ${r.c.requirement} | ${r.c.claim} ([${r.c.evidence}](evidence/${r.c.evidence})) | ${link(r.c)} | ${r.height ? r.height.toLocaleString("en") : "—"} | ${r.problems.length ? "✗ " + r.problems.join("; ") : "✓"} |\n`;
}
writeFileSync(`${root}PROOF.md`, md);
console.log(`\n${ok} of ${rows.length} claims hold at height ${tip}`);
if (process.argv.includes("--check") && ok !== rows.length) process.exit(1);

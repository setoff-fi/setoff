// The race path of the fleet watcher: challenges signed before they are needed and sent the moment they can win.
//
// What the chain does, measured (evidence/fleet-races.md, `tsx src/race-probe.ts`):
// - the mempool of qorechain-diana orders a block by gas price (fee / gas), highest first, not by arrival;
// - a challenge included in the same block as the batch, but ordered before it, fails with `batch not found`
//   (drill 2 on setoff-1: ours paid 0.2 uqor/gas, the batch 0.15);
// - the other watchers react to the committed block and land in the next one at about 0.15 uqor/gas.
// So a race is two transactions from two keys of our own:
//   1. as soon as the wrong batch is in the mempool, a challenge priced just BELOW the batch, so that the proposer
//      orders it after the batch in the same block (it then executes against the batch and wins outright);
//   2. signed at the same moment but held back: a challenge priced well ABOVE the other watchers, broadcast the instant
//      the batch's block is committed (NewBlock over the websocket), so it is ordered first in the next block.
// Each key holds nothing but test QOR for fees and is used by nothing else, so its sequence can be cached.
import {
  buildHybridTx, deriveNativeAccount, derivePqcCanonical, directSignerFromPrivateKey, resolveSignBytesVersion,
  type PqcKeypair,
} from "@qorechain/sdk";
import { challengeBatchMsg, createRdkRegistry } from "@qorechain/rdk";
import type { EncodeObject, OfflineDirectSigner } from "@cosmjs/proto-signing";
import { createHash } from "node:crypto";
import { CHAIN_ID, REST, client, connect } from "./chain.ts";
import { roleSeed, type Role } from "./keys.ts";
import { log } from "./util.ts";
import { rawFetch } from "./fetch-retry.ts";

/** Every consensus RPC we can broadcast to (comma-separated FLEET_RPCS); the public one by default. */
export const RPCS = (process.env.FLEET_RPCS ?? client.network.endpoints.rpc).split(",").map((s) => s.trim()).filter(Boolean);
/** The chain's minimum gas price (node config `minimum_gas_price`, 0.1 uqor). */
export const MIN_GAS_PRICE = 0.1;
/** The price of the held-back challenge; the other watchers pay about 0.15. */
export const HIGH_GAS_PRICE = Number(process.env.FLEET_GAS_PRICE ?? 1);

const registry = createRdkRegistry(); // includes the cosmos bank types

export const txHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").toUpperCase();

/** Gas for a challenge carrying `proofBytes` of proof: 10 gas per tx byte at `txSize` and the re-execution. */
export function challengeGas(proofBytes: number) {
  return 3_000_000 + 15 * proofBytes;
}

/** A price strictly below the batch's own (so the proposer orders our challenge after it), at least the minimum. */
export function priceBelow(batchFee: number, batchGas: number, gas: number) {
  const fee = Math.ceil((gas * batchFee) / batchGas) - 1;
  return fee / gas >= MIN_GAS_PRICE ? fee / gas : undefined;
}

/** Fee and gas of an encoded transaction. */
export async function feeOf(bytes: Uint8Array) {
  const { TxRaw, AuthInfo } = await import("cosmjs-types/cosmos/tx/v1beta1/tx");
  const ai = AuthInfo.decode(TxRaw.decode(bytes).authInfoBytes);
  return { fee: Number(ai.fee?.amount.find((c) => c.denom === "uqor")?.amount ?? 0), gas: Number(ai.fee?.gasLimit ?? 0n) };
}

export interface Signed { bytes: Uint8Array; hash: string; sequence: number; gas: number; price: number }

export class Challenger {
  private constructor(
    readonly role: Role,
    readonly address: string,
    private readonly signer: OfflineDirectSigner,
    private readonly pqcKeypair: PqcKeypair,
    private readonly accountNumber: number,
    private seq: number,
    private readonly version: "v1" | "v2",
  ) {}

  /** Connects a role with its own seed: registers its ML-DSA-87 key on first use, then caches account and sequence. */
  static async open(role: Role): Promise<Challenger> {
    const { mnemonic, index } = roleSeed(role);
    await connect(role, index, mnemonic); // registers the PQC key if needed
    const acc = await deriveNativeAccount(mnemonic, { accountIndex: index });
    const signer = await directSignerFromPrivateKey(acc.privateKey, "qor");
    const pqcKeypair = derivePqcCanonical(acc.address, mnemonic);
    const version = (await resolveSignBytesVersion({ chainId: CHAIN_ID, rest: REST })) as "v1" | "v2";
    const { accountNumber, sequence } = await accountOf(acc.address);
    return new Challenger(role, acc.address, signer, pqcKeypair, accountNumber, sequence, version);
  }

  get sequence() {
    return this.seq;
  }

  /** Re-reads the committed sequence (only when none of this key's transactions can still be pending). */
  async resync() {
    this.seq = (await accountOf(this.address)).sequence;
  }

  /** Signs offline at the cached sequence; nothing is sent. */
  async sign(messages: EncodeObject[], gas: number, price: number, sequence = this.seq): Promise<Signed> {
    const fee = { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * price)) }], gas: String(gas) };
    const built = await buildHybridTx({
      registry, signer: this.signer, pqcKeypair: this.pqcKeypair, messages, fee, chainId: CHAIN_ID,
      accountNumber: this.accountNumber, sequence, signBytesVersion: this.version,
    });
    return { bytes: built.txRawBytes, hash: txHash(built.txRawBytes), sequence, gas, price };
  }

  signChallenge(rollupId: string, batchIndex: string | bigint, proof: Uint8Array, price: number, sequence = this.seq) {
    const msg = challengeBatchMsg({ challenger: this.address, rollupId, batchIndex: String(batchIndex), proof });
    return this.sign([msg], challengeGas(proof.length), price, sequence);
  }

  /** Broadcasts a signed transaction to every RPC at once; on CheckTx success the cached sequence moves past it. */
  async send(tx: Signed): Promise<BroadcastResult> {
    const res = await broadcastAll(tx.bytes);
    if (res.code === 0) this.seq = Math.max(this.seq, tx.sequence + 1);
    else if (res.code === 32) await this.resync().catch(() => undefined); // account sequence mismatch
    return res;
  }

  /** Signs (again, if the cached sequence moved since `tx` was signed) and sends. */
  async sendFresh(tx: Signed, messages: () => EncodeObject[]): Promise<{ tx: Signed; res: BroadcastResult }> {
    const t = tx.sequence === this.seq ? tx : await this.sign(messages(), tx.gas, tx.price);
    let res = await this.send(t);
    if (res.code === 32) {
      const again = await this.sign(messages(), tx.gas, tx.price);
      res = await this.send(again);
      return { tx: again, res };
    }
    return { tx: t, res };
  }
}

async function accountOf(address: string) {
  const res = await fetch(`${REST}/cosmos/auth/v1beta1/account_info/${address}`);
  const j = (await res.json()) as { info?: { account_number: string; sequence: string } };
  if (!j.info) throw new Error(`account ${address} not found (fund it first)`);
  return { accountNumber: Number(j.info.account_number), sequence: Number(j.info.sequence) };
}

export interface BroadcastResult { code: number; hash: string; log: string; rpc: string; ms: number }

type RpcAnswer = { result?: { code: number; hash: string; log: string }; error?: { message: string; data?: string } };

/**
 * A websocket kept open per RPC for broadcasts only: a JSON-RPC call over an open socket skips the HTTP request (and
 * the CDN in front of the public RPC, which answered drill 4's two HTTP broadcasts with an HTML page).
 */
const sockets = new Map<string, { ws: WebSocket; ready: Promise<void>; pending: Map<number, (a: RpcAnswer) => void> }>();
let nextId = 1000;
function socketFor(rpc: string) {
  const have = sockets.get(rpc);
  if (have && have.ws.readyState <= 1) return have;
  const ws = new WebSocket(rpc.replace(/^http/, "ws").replace(/\/?$/, "/websocket"));
  const pending = new Map<number, (a: RpcAnswer) => void>();
  const ready = new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("websocket error"));
  });
  ready.catch(() => undefined);
  ws.onmessage = (m) => {
    try {
      const j = JSON.parse(String(m.data)) as RpcAnswer & { id?: number };
      if (typeof j.id === "number") pending.get(j.id)?.(j), pending.delete(j.id);
    } catch {
      /* not ours */
    }
  };
  ws.onclose = () => sockets.delete(rpc);
  const s = { ws, ready, pending };
  sockets.set(rpc, s);
  return s;
}
/** Opens the broadcast sockets ahead of a race. */
export function warmBroadcast() {
  for (const rpc of RPCS) socketFor(rpc);
}

/**
 * `broadcast_tx_sync` to every RPC in parallel, over its open websocket and over HTTP (retried at once when the
 * answer is not JSON-RPC); the first accepted answer wins (a node that already has the tx says so).
 */
export async function broadcastAll(bytes: Uint8Array): Promise<BroadcastResult> {
  const tx = Buffer.from(bytes).toString("base64");
  const t0 = Date.now();
  const read = (j: RpcAnswer, rpc: string): BroadcastResult => {
    if (j.error) {
      const already = /already exists in cache/i.test(`${j.error.data ?? ""} ${j.error.message}`);
      return { code: already ? 0 : -1, hash: txHash(bytes), log: `${j.error.message} ${j.error.data ?? ""}`, rpc, ms: Date.now() - t0 };
    }
    return { code: j.result!.code, hash: j.result!.hash, log: j.result!.log, rpc, ms: Date.now() - t0 };
  };
  const http = async (rpc: string): Promise<BroadcastResult> => {
    let last = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await rawFetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "broadcast_tx_sync", params: { tx } }),
      });
      const text = await r.text();
      try {
        return read(JSON.parse(text) as RpcAnswer, `${rpc} (http)`);
      } catch {
        last = `HTTP ${r.status}: ${text.slice(0, 60).replace(/\s+/g, " ")}`;
        await new Promise((res) => setTimeout(res, 120));
      }
    }
    return { code: -1, hash: txHash(bytes), log: last, rpc: `${rpc} (http)`, ms: Date.now() - t0 };
  };
  const socket = async (rpc: string): Promise<BroadcastResult> => {
    const s = socketFor(rpc);
    await s.ready;
    const id = nextId++;
    const answer = new Promise<RpcAnswer>((res, rej) => {
      s.pending.set(id, res);
      setTimeout(() => rej(new Error("websocket broadcast: no answer in 5 s")), 5000);
    });
    s.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method: "broadcast_tx_sync", params: { tx } }));
    return read(await answer, `${rpc} (ws)`);
  };
  const fail = (rpc: string) => (e: unknown) => ({ code: -1, hash: txHash(bytes), log: String((e as Error).message), rpc, ms: Date.now() - t0 });
  const all = RPCS.flatMap((rpc) => [socket(rpc).catch(fail(`${rpc} (ws)`)), http(rpc).catch(fail(`${rpc} (http)`))]);
  const first = await Promise.any(all.map((p) => p.then((r) => (r.code === 0 ? r : Promise.reject(r))))).catch(() => undefined);
  if (first) return first;
  const answers = await Promise.all(all);
  return answers.find((r) => r.code > 0) ?? answers[0];
}

export interface CommittedBlock {
  height: number;
  time: string;
  /** Local time the NewBlock event arrived. */
  seenAt: number;
  txs: { hash: string; code: number; log: string; bytes: Buffer }[];
}

/**
 * NewBlock events over the consensus websocket (raw JSON-RPC, no polling), with each transaction's hash and result
 * code. Reconnects by itself.
 */
export function blockFeed(onBlock: (b: CommittedBlock) => void, url = RPCS[0].replace(/^http/, "ws").replace(/\/?$/, "/websocket")) {
  let ws: WebSocket | undefined;
  let closed = false;
  const open = () => {
    ws = new WebSocket(url);
    ws.onopen = () => ws!.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id: 1, params: { query: "tm.event='NewBlock'" } }));
    ws.onmessage = (m) => {
      const seenAt = Date.now();
      let j: { result?: { data?: { value?: { block?: { header: { height: string; time: string }; data: { txs: string[] | null } }; result_finalize_block?: { tx_results?: { code?: number; log?: string }[] } } } } };
      try {
        j = JSON.parse(String(m.data));
      } catch {
        return;
      }
      const v = j.result?.data?.value;
      if (!v?.block) return;
      const results = v.result_finalize_block?.tx_results ?? [];
      const txs = (v.block.data.txs ?? []).map((b64, i) => {
        const bytes = Buffer.from(b64, "base64");
        return { hash: txHash(bytes), code: results[i]?.code ?? 0, log: results[i]?.log ?? "", bytes };
      });
      onBlock({ height: Number(v.block.header.height), time: v.block.header.time, seenAt, txs });
    };
    ws.onclose = () => {
      if (!closed) setTimeout(open, 1000);
    };
    ws.onerror = () => {
      try {
        ws?.close();
      } catch {
        /* reopened by onclose */
      }
    };
  };
  open();
  return {
    close() {
      closed = true;
      ws?.close();
    },
  };
}

/** Gas price a transaction pays (uqor per gas), from its encoded bytes. */
export async function gasPriceOf(bytes: Uint8Array): Promise<number> {
  const { TxRaw, AuthInfo } = await import("cosmjs-types/cosmos/tx/v1beta1/tx");
  const ai = AuthInfo.decode(TxRaw.decode(bytes).authInfoBytes);
  const amount = Number(ai.fee?.amount.find((c) => c.denom === "uqor")?.amount ?? 0);
  const gas = Number(ai.fee?.gasLimit ?? 0n);
  return gas ? amount / gas : 0;
}

export function logRace(s: string) {
  log(`race: ${s}`);
}

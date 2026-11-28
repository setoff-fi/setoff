import { describe, expect, it } from "vitest";
import { generatePqcKeypair, hexToBech32 } from "@qorechain/sdk";
import { encodeQledgerTx, qledgerKeypairFromSeed, signQledgerTx, encodeQledgerDeposit, type BatchView } from "@qorechain/rdk";
import {
  KIND, buildStatement, encodeOpening, post, replay, sign, signObligation, signedBody, sealedObligationPost, sha256,
  type InboxEntry, type Opening,
} from "@setoff/core";
import { entryKind, epochNumbers, epochTimeline, latestEpoch, positions, totals } from "../src/model.ts";
import type { ChainEntry } from "../src/chain.ts";
import { keyOf, UPSTREAM } from "../src/net.ts";

const chainId = "qorechain-diana";
const rollupId = "setoff-test";
const addr = (n: number) => hexToBech32(n.toString(16).padStart(40, "0"), "qor");

async function fixture() {
  const op = { address: addr(100), pqc: generatePqcKeypair() };
  const wt = { address: addr(101), pqc: generatePqcKeypair() };
  const A = { address: addr(1), pqc: generatePqcKeypair() };
  const B = { address: addr(2), pqc: generatePqcKeypair() };
  const keys = new Map([op, wt, A, B].map((p) => [p.address, p.pqc.publicKey]));
  const opening: Opening = {
    chainId, rollupId, epoch: 1n, settleBy: 10n,
    members: [{ member: A.address, accountId: sha256(Uint8Array.of(1)) }, { member: B.address, accountId: sha256(Uint8Array.of(2)) }, { member: wt.address, accountId: new Uint8Array(32) }],
  };
  const ob = encodeOpening(opening);
  const o1 = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: A.address, creditor: B.address, amount: 3_000_000n, memo: "" }, A.pqc.secretKey);
  const o2 = signObligation({ chainId, rollupId, epoch: 1n, seq: 1n, debtor: B.address, creditor: A.address, amount: 1_000_000n, memo: "" }, B.pqc.secretKey);
  const stmt = buildStatement({ chainId, rollupId, opening, obligations: [o1, o2] });
  const epochKey = { epoch: 1n, key: new Uint8Array(32).fill(5) };
  const q = qledgerKeypairFromSeed(new Uint8Array(32).fill(1));
  const transfer = encodeQledgerTx(signQledgerTx({ chainId, rollupId, secretKey: q.secretKey, publicKey: q.publicKey, nonce: 0, amount: 2_000_000, to: opening.members[1].accountId }));
  const payloads: [string, Uint8Array][] = [
    [op.address, post(KIND.open, signedBody(ob, sign(op.pqc.secretKey, ob)))],
    [op.address, sealedObligationPost({ rollupId, epochKey, index: 0, obligation: o1 })],
    [op.address, sealedObligationPost({ rollupId, epochKey, index: 1, obligation: o2 })],
    [op.address, post(KIND.statement, signedBody(stmt.bytes, sign(op.pqc.secretKey, stmt.bytes)))],
    [A.address, transfer],
    [`deposit:${A.address}`, encodeQledgerDeposit(opening.members[0].accountId, 5_000_000n)],
  ];
  const entries: ChainEntry[] = payloads.map(([poster, payload], i) => ({ seq: BigInt(i + 1), height: 1n, poster, payload, txHash: `H${i}`, size: payload.length }));
  const r = await replay({ chainId, rollupId, operator: op.address, watchtower: wt.address, pqcKey: async (a) => keys.get(a), knownKeys: [epochKey] }, entries as InboxEntry[]);
  return { entries, r };
}

describe("model", () => {
  it("classifies every kind of inbox entry", async () => {
    const { entries } = await fixture();
    expect(entries.map(entryKind)).toEqual(["opening", "sealed obligation", "sealed obligation", "statement", "ledger transfer", "deposit"]);
    expect(entryKind({ poster: "x", payload: new Uint8Array([1, 2, 3]) })).toBe("other");
  });

  it("derives the epoch numbers and totals from the statement", async () => {
    const { r } = await fixture();
    const v = latestEpoch(r.epochs)!;
    expect(positions(v)).toBe(2);
    const n = epochNumbers(v);
    expect(n).toMatchObject({ obligations: 2, payments: 1, settled: 2_000_000n, gross: 4_000_000n });
    expect(totals(r.epochs)).toEqual({ obligations: 2, payments: 1, settled: 2_000_000n });
  });

  it("walks the epoch timeline up to the first missing step", async () => {
    const { entries, r } = await fixture();
    const v = latestEpoch(r.epochs)!;
    const batch = { batchIndex: 0, status: "submitted", inboxEnd: 6 } as BatchView;
    const steps = epochTimeline(v, entries, [batch]);
    expect(steps.map((s) => s.state)).toEqual(["done", "current", "done", "done", "waiting", "done", "done", "waiting"]);
    expect(steps[3].detail).toBe("2 obligations → 1 payment");
    const final = epochTimeline(v, entries, [{ ...batch, status: "finalized" }]);
    expect(final[7].state).toBe("done");
  });

  it("keys snapshot responses by path and query", () => {
    expect(keyOf(`${UPSTREAM}/qorechain/rdk/v1/inbox/setoff-1`)).toBe("/qorechain/rdk/v1/inbox/setoff-1");
    expect(keyOf("/other")).toBe("/other");
  });
});

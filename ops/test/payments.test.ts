import { test } from "node:test";
import assert from "node:assert/strict";
import { QLEDGER_DEPOSIT_POSTER_PREFIX, encodeQledgerDeposit, encodeQledgerTx, qledgerKeypairFromSeed, signQledgerTx, type QledgerEntry } from "@qorechain/rdk";
import { sha256, type EpochView, type SeenStatement } from "@setoff/core";
import { assignPayments, executedTransfers } from "../src/payments.ts";

const env = { chainId: "qorechain-diana", rollupId: "setoff-test" };
const D = qledgerKeypairFromSeed(new Uint8Array(32).fill(1)); // debtor
const C = qledgerKeypairFromSeed(new Uint8Array(32).fill(2)); // creditor
const X = qledgerKeypairFromSeed(new Uint8Array(32).fill(3)); // someone else
const deposit = (acc: Uint8Array, amount: bigint): QledgerEntry => ({ height: 1n, poster: QLEDGER_DEPOSIT_POSTER_PREFIX + "qor1depositor", payload: encodeQledgerDeposit(acc, amount) });
const transfer = (k: typeof D, nonce: bigint, to: Uint8Array, amount: bigint): QledgerEntry => ({
  height: 1n, poster: "qor1poster",
  payload: encodeQledgerTx(signQledgerTx({ ...env, secretKey: k.secretKey, publicKey: k.publicKey, nonce, amount, to })),
});

test("C1: only transfers the ledger executed count", () => {
  const forged = encodeQledgerTx({ ...signQledgerTx({ ...env, secretKey: D.secretKey, publicKey: D.publicKey, nonce: 1n, amount: 50n, to: C.accountId }) });
  forged[forged.length - 1] ^= 1; // corrupt the signature
  const entries = [
    deposit(D.accountId, 100n),
    transfer(D, 0n, C.accountId, 60n), // executes
    { height: 1n, poster: "qor1poster", payload: forged }, // bad signature: skipped by the ledger
    transfer(D, 1n, C.accountId, 999n), // insufficient balance: skipped
    transfer(D, 0n, C.accountId, 10n), // stale nonce: skipped
    transfer(X, 0n, C.accountId, 5n), // X has no balance: skipped
  ];
  const t = executedTransfers(env, entries);
  assert.deepEqual(t.map((x) => [x.seq, x.amount]), [[2n, 60n]]);
});

function epoch(n: bigint, statementSeq: bigint, amount: bigint): EpochView {
  const st = { seq: statementSeq, statement: { payments: [{ debtor: "qor1d", creditor: "qor1c", amount }] }, hash: sha256(Uint8Array.of(Number(n))) } as unknown as SeenStatement;
  return {
    epoch: n, opening: { members: [{ member: "qor1d", accountId: D.accountId }, { member: "qor1c", accountId: C.accountId }] },
    statements: [st], expected: { hash: st.hash },
  } as unknown as EpochView;
}

test("H2: one transfer pays one payment, never one in each of two epochs", () => {
  const transfers = [{ seq: 30n, from: D.accountId, to: C.accountId, amount: 100n }];
  const a = assignPayments([epoch(1n, 10n, 100n), epoch(2n, 20n, 100n)], transfers);
  assert.equal(a.length, 1);
  assert.equal(a[0].epoch, 1n);
  const b = assignPayments([epoch(1n, 10n, 100n), epoch(2n, 20n, 100n)], [...transfers, { seq: 31n, from: D.accountId, to: C.accountId, amount: 100n }]);
  assert.deepEqual(b.map((x) => [x.epoch, x.transfer.seq]), [[1n, 30n], [2n, 31n]]);
});

test("a transfer made before the statement, or too small, does not pay it", () => {
  const a = assignPayments([epoch(1n, 10n, 100n)], [
    { seq: 5n, from: D.accountId, to: C.accountId, amount: 100n },
    { seq: 12n, from: D.accountId, to: C.accountId, amount: 99n },
    { seq: 13n, from: X.accountId, to: C.accountId, amount: 100n },
  ]);
  assert.equal(a.length, 0);
});

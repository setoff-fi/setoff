// Generates tools/qledger_vectors.json, the test vectors of tools/test_qledger.py, with the TypeScript RDK.
// This script is the only place the RDK is used: the Python side (tools/qledger.py) does not run it and shares no code
// with it; the vectors are committed so the Python tests need no Node.
//     npm ci && node tools/qledger_vectors.mjs
import { writeFileSync } from "node:fs";
import {
  QLEDGER_WITHDRAWAL_COUNTER_ID, QledgerLedger, bytesToHex, encodeQledgerDeposit, encodeQledgerTx, executeQledger,
  isCanonicalQorAddress, qledgerAccountId, qledgerEmptyRoot, qledgerKeypairFromSeed, qledgerLeafHash, qledgerWithdrawalLeaf,
  qledgerWithdrawalProof, signQledgerTx,
} from "@qorechain/rdk";

const env = { chainId: "qorechain-diana", rollupId: "setoff-1" };
const hex = (b) => bytesToHex(b);
const seed = (n) => new Uint8Array(32).fill(n);
const [a, b, c] = [1, 2, 3].map((n) => qledgerKeypairFromSeed(seed(n)));
const addrA = "qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts";
const addrB = "qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue";

const sign = (k, fields) => encodeQledgerTx(signQledgerTx({ ...env, secretKey: k.secretKey, publicKey: k.publicKey, ...fields }));
const dep = (who, acct, amount) => ({ poster: `deposit:${who}`, payload: encodeQledgerDeposit(acct, amount) });
const post = (payload) => ({ poster: "qor1poster", payload });

const forged = sign(a, { nonce: 1n, amount: 5n, to: b.accountId });
forged[forged.length - 1] ^= 1; // a flipped signature byte: skipped
const otherChain = encodeQledgerTx(signQledgerTx({ chainId: "other", rollupId: env.rollupId, secretKey: a.secretKey,
  publicKey: a.publicKey, nonce: 1n, amount: 5n, to: b.accountId })); // signed for another chain: skipped

const steps = [
  [dep(addrA, a.accountId, 10_000_000n), dep(addrB, b.accountId, 3_000_000n), dep(addrA, QLEDGER_WITHDRAWAL_COUNTER_ID, 9n)],
  [post(sign(a, { nonce: 0n, amount: 2_500_000n, to: b.accountId })), post(forged), post(otherChain),
    post(sign(b, { nonce: 5n, amount: 1n, to: a.accountId })), // wrong nonce: skipped
    post(sign(b, { nonce: 0n, amount: 99_000_000n, to: a.accountId })), // over the balance: skipped
    post(sign(c, { nonce: 0n, amount: 1n, to: a.accountId })), // empty sender: skipped
    post(sign(b, { nonce: 0n, amount: 7n, to: b.accountId })), // self-transfer: only the nonce moves
    post(sign(a, { nonce: 1n, amount: 1n, to: QLEDGER_WITHDRAWAL_COUNTER_ID })), // to the counter: skipped
    post(new TextEncoder().encode("STF1 not a qledger transaction"))],
  [post(sign(a, { nonce: 1n, amount: 1_000_000n, recipient: addrA })),
    post(sign(b, { nonce: 1n, amount: 2_000_000n, recipient: addrB })),
    post(sign(a, { nonce: 2n, amount: 1n, recipient: addrA.toUpperCase() }))], // not canonical: skipped
  [post(sign(a, { nonce: 2n, amount: 300n, recipient: addrB })),
    post(sign(b, { nonce: 2n, amount: 400n, recipient: addrA })),
    post(sign(a, { nonce: 3n, amount: 500n, recipient: addrA })),
    post(sign(c, { nonce: 0n, amount: 1n, recipient: addrA })), dep(addrB, c.accountId, 1n)],
];

const ledger = new QledgerLedger();
const batches = steps.map((entries) => {
  const r = executeQledger(env, ledger, entries);
  return {
    entries: entries.map((e) => ({ poster: e.poster, payload: hex(e.payload) })),
    stateRoot: hex(r.stateRoot),
    withdrawalsRoot: hex(r.withdrawalsRoot),
    withdrawals: r.withdrawals.map((w, i) => ({ index: Number(w.index), recipient: w.recipient, amount: Number(w.amount),
      proof: qledgerWithdrawalProof(env.chainId, env.rollupId, r.withdrawals, i).map(hex) })),
  };
});

const out = {
  generatedBy: "tools/qledger_vectors.mjs with @qorechain/rdk",
  ...env,
  emptyRoot: hex(qledgerEmptyRoot()),
  counterId: hex(QLEDGER_WITHDRAWAL_COUNTER_ID),
  accounts: [a, b, c].map((k) => ({ publicKey: hex(k.publicKey), accountId: hex(qledgerAccountId(k.publicKey)) })),
  leaf: { id: hex(a.accountId), balance: 7, nonce: 3, hash: hex(qledgerLeafHash(a.accountId, 7n, 3n)) },
  withdrawalLeaf: { index: 8, recipient: addrA, amount: 1000000, hash: hex(qledgerWithdrawalLeaf(env.chainId, env.rollupId, 8n, addrA, 1000000n)) },
  addresses: [addrA, addrA.toUpperCase(), addrA.slice(0, -1) + "q", "cosmos1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts", "qor1", "qor1qqqqqqqq",
    "qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjZ9q4ts", " " + addrA].map((s) => ({ s, ok: isCanonicalQorAddress(s) })),
  batches,
};
writeFileSync(new URL("./qledger_vectors.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log(`wrote ${batches.length} batches, ${batches.reduce((n, x) => n + x.withdrawals.length, 0)} withdrawals`);

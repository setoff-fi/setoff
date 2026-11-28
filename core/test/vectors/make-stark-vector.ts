// Writes core/test/vectors/stark.json: a synthetic epoch (fresh throwaway ML-DSA-87 keys, nothing from the testnet)
// that the Rust relation (prover/netting/tests) and core's encoders (core/test/stark.test.ts) are both tested against.
//   npx tsx core/test/vectors/make-stark-vector.ts
import { writeFileSync } from "node:fs";
import { generatePqcKeypair, hexToBech32 } from "@qorechain/sdk";
import {
  buildStatement, bytesToHex, encodeOpening, encodeStarkInput, encodeStarkJournal, encodeStatement, sha256, signObligation,
  starkKeysHash, starkParties, STARK_FLAG_COMMITMENT, STARK_FLAG_SIGNATURES, STARK_JOURNAL_VERSION, type Opening,
} from "../../src/index.ts";
import { nettingCommitment, starkSalt } from "../../src/stark/netting-proof.ts";
import { feBytes } from "../../src/stark/field.ts";

const chainId = "qorechain-diana", rollupId = "setoff-test";
const a20 = (n: number) => hexToBech32(n.toString(16).padStart(40, "0"), "qor");
const parties = [3, 1, 2].map((n) => ({ address: a20(n), pqc: generatePqcKeypair(), accountId: sha256(Uint8Array.of(n)) }));
const opening: Opening = {
  chainId, rollupId, epoch: 7n, settleBy: 1_800_000_000n,
  members: [...parties.map((p) => ({ member: p.address, accountId: p.accountId })), { member: a20(9), accountId: new Uint8Array(32) }],
};
const [c, a, b] = parties;
const ob = (d: typeof a, cr: typeof a, seq: bigint, amount: bigint, memo: string) =>
  signObligation({ chainId, rollupId, epoch: 7n, seq, debtor: d.address, creditor: cr.address, amount, memo }, d.pqc.secretKey);
const obligations = [ob(a, b, 1n, 5_000_000n, "invoice 1"), ob(b, c, 1n, 3_000_000n, ""), ob(c, a, 1n, 1_250_000n, "fx"), ob(a, c, 2n, 700_000n, "fee")];
const { statement, bytes } = buildStatement({ chainId, rollupId, opening, obligations });
const lie = encodeStatement({ ...statement, payments: statement.payments.map((p, i) => (i === 0 ? { ...p, amount: p.amount + 1n } : p)) });
const keys = starkParties(opening).map((p) => parties.find((x) => x.address === p)!.pqc.publicKey);
const openingBytes = encodeOpening(opening);
// A throwaway epoch key: the salt and the on-chain AIR's commitment derive from it (core/src/stark/netting-proof.ts).
const epochKey = sha256(new TextEncoder().encode("stark vector epoch key"));
const salt = feBytes(starkSalt(epochKey));
const commitment = feBytes(nettingCommitment(opening, obligations, epochKey));
const journal = encodeStarkJournal({
  version: STARK_JOURNAL_VERSION, flags: STARK_FLAG_SIGNATURES | STARK_FLAG_COMMITMENT, openingHash: sha256(openingBytes),
  statementHash: sha256(bytes), keysHash: starkKeysHash(starkParties(opening), keys), commitment,
});
const hex = (x: Uint8Array) => bytesToHex(x);
writeFileSync(new URL("./stark.json", import.meta.url), JSON.stringify({
  note: "synthetic epoch, throwaway keys; regenerate with npx tsx core/test/vectors/make-stark-vector.ts",
  opening: hex(openingBytes),
  statement: hex(bytes),
  lyingStatement: hex(lie),
  obligations: obligations.map((o) => hex(o.bytes)),
  parties: starkParties(opening),
  keys: keys.map(hex),
  salt: hex(salt),
  commitment: hex(commitment),
  input: hex(encodeStarkInput({ opening: openingBytes, statement: bytes, obligations: obligations.map((o) => o.bytes), keys, salt })),
  journal: hex(journal),
  payments: statement.payments.map((p) => ({ debtor: p.debtor, creditor: p.creditor, amount: p.amount.toString() })),
}, null, 1) + "\n");
console.log(`wrote stark.json: ${obligations.length} obligations, ${statement.payments.length} payments`);

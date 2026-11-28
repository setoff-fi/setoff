// Writes test/vectors/protocol.json: messages encoded by @setoff/core that the Solidity codec must read back
// identically (contracts/test/Vectors.t.sol). Run: npx tsx scripts/vectors.ts
import { writeFileSync } from "node:fs";
import { bytesToHex, encodePaid, encodeStatement, cosignMessage, statementHash, withdrawMessage, bondOutMessage, sha256, finalMessage, hexToBytes } from "../src/index.ts";

const hx = (b: Uint8Array) => "0x" + bytesToHex(b);
const A = "0x1111111111111111111111111111111111111111", B = "0x2222222222222222222222222222222222222222", C = "0x3333333333333333333333333333333333333333";
const court = "0xa0d0254976df3a71cd7b169b0719b157826b6366";
const statement = encodeStatement({
  chainId: "qorechain-diana", rollupId: "setoff-1", epoch: 7n, settleBy: 1_795_880_188n,
  obligationsHash: sha256(new TextEncoder().encode("vectors")), count: 5,
  payments: [{ debtor: B, creditor: C, amount: 5_000_000n }, { debtor: A, creditor: C, amount: 7_500_000n }],
});
const h = statementHash(statement);
const FINAL_CREATOR = "0x833fd3c33f2be2eddd747c75e9577a71cc6e1345";
const FINAL_ROOT = "0xf5ec63934fd732b7" + "00".repeat(24);
const vectors = {
  statement: hx(statement),
  statementHash: hx(h),
  epoch: 7, settleBy: 1795880188, count: 5,
  payment0: { debtor: B, creditor: C, amount: 5000000 },
  payment1: { debtor: A, creditor: C, amount: 7500000 },
  cosign: hx(cosignMessage(h, court)),
  paid: hx(encodePaid({ statementHash: h, index: 1, batchIndex: 3n })),
  withdraw: hx(withdrawMessage({ chainId: "qorechain-diana", rollupId: "setoff-1", court, member: B, amountWei: 40n * 10n ** 18n, nonce: 2n })),
  bondout: hx(bondOutMessage({ chainId: "qorechain-diana", rollupId: "setoff-1", court, amountWei: 300n * 10n ** 18n, nonce: 0n })),
  court, member: B,
  final: {
    chainId: "qorechain-diana", layerId: "setoff-1", creator: FINAL_CREATOR, height: 9, stateRoot: FINAL_ROOT,
    message: hx(finalMessage({ chainId: "qorechain-diana", layerId: "setoff-1", creator: FINAL_CREATOR, height: 9n, stateRoot: hexToBytes(FINAL_ROOT) })),
  },
};
writeFileSync(new URL("../test/vectors/protocol.json", import.meta.url), JSON.stringify(vectors, null, 2) + "\n");
console.log("wrote test/vectors/protocol.json");

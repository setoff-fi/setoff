// Prints the domain constants NettingStarkV2.sol (default) or, with --v3, NettingStarkV3.sol hard-codes (recomputed again
// in core/test/stark-air.test.ts against the Solidity sources).
//   npx tsx scripts/stark-constants.ts [--v3]
import { inv, pow, rootOfUnity } from "../src/stark/field.ts";
import { BLOCK } from "../src/stark/air.ts";
import { PARAMS_V2, PARAMS_V3, domainOf, paramDigest } from "../src/stark/stark.ts";

export function starkConstants(v3: boolean): Record<string, bigint> {
  const d = domainOf(v3 ? PARAMS_V3 : PARAMS_V2), a = d.air;
  const wLde = rootOfUnity(d.LOG_LDE), wRows = rootOfUnity(a.LOG_ROWS);
  const out: Record<string, bigint> = {
    OMEGA_LDE: wLde,
    OMEGA_LDE_INV: inv(wLde),
    OMEGA_ROWS: wRows,
    ROW_LAST_POINT: pow(wRows, BigInt(a.ROWS - 1)),
    ROW_COMMIT_POINT: pow(wRows, BigInt(a.COMMIT_ROW)),
  };
  if (a.twoLength) {
    out.ROW_SMALL_COMMIT_POINT = pow(wRows, BigInt(a.SMALL_COMMIT_ROW!));
    out.ROW_SMALL_END_POINT = pow(wRows, BigInt(a.SMALL_END_ROW!));
  }
  Object.assign(out, {
    OMEGA_BLOCK: rootOfUnity(7),
    SHIFT_INV: inv(3n),
    REM_SHIFT: pow(3n, 1n << BigInt(d.FRI_LAYERS)),
    OMEGA_REM: rootOfUnity(d.LOG_LDE - d.FRI_LAYERS),
    INV_BLOCK: inv(BigInt(BLOCK)),
    INV_2: inv(2n),
  });
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const v3 = process.argv.includes("--v3");
  const hex = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
  for (const [k, v] of Object.entries(starkConstants(v3))) console.log(`    uint256 internal constant ${k} = ${hex(v)};`);
  const hx = Buffer.from(paramDigest(v3 ? PARAMS_V3 : PARAMS_V2)).toString("hex");
  console.log(`    // paramDigest = 0x${hx}`);
}

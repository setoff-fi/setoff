// PROTOTYPE. Prints the domain constants NettingStarkV6.sol hard-codes (checked again in core/test/stark-v6.test.ts
// against the Solidity source).
//   npx tsx scripts/stark-constants-v6.ts
import { inv, pow, rootOfUnity } from "../src/stark/field.ts";
import { BLOCK } from "../src/stark/air.ts";
import { PARAMS_V6, domainOf, paramDigest } from "../src/stark/stark.ts";

export function starkConstantsV6(): Record<string, bigint> {
  const d = domainOf(PARAMS_V6), a = d.air;
  const wLde = rootOfUnity(d.LOG_LDE), wRows = rootOfUnity(a.LOG_ROWS);
  return {
    OMEGA_LDE: wLde,
    OMEGA_LDE_INV: inv(wLde),
    OMEGA_ROWS: wRows,
    ROW_LAST_POINT: pow(wRows, BigInt(a.ROWS - 1)),
    OMEGA_BLOCK: rootOfUnity(7),
    SHIFT_INV: inv(3n),
    REM_SHIFT: pow(3n, 1n << BigInt(d.FRI_LAYERS)),
    OMEGA_REM: rootOfUnity(d.LOG_LDE - d.FRI_LAYERS),
    INV_BLOCK: inv(BigInt(BLOCK)),
    INV_2: inv(2n),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const hex = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
  for (const [k, v] of Object.entries(starkConstantsV6())) console.log(`    uint256 internal constant ${k} = ${hex(v)};`);
  console.log(`    // paramDigest = 0x${Buffer.from(paramDigest(PARAMS_V6)).toString("hex")}`);
}

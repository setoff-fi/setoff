// Prints the domain constants NettingVerifier.sol hard-codes (checked again in the Foundry tests against TS vectors).
import { inv, pow, rootOfUnity } from "../src/stark/field.ts";
import { COMMIT_ROW, ROWS } from "../src/stark/air.ts";

const hex = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
const wLde = rootOfUnity(15), wRows = rootOfUnity(10);
const out = {
  OMEGA_LDE: wLde,
  OMEGA_LDE_INV: inv(wLde),
  OMEGA_ROWS: wRows,
  ROW_LAST_POINT: pow(wRows, BigInt(ROWS - 1)),
  ROW_COMMIT_POINT: pow(wRows, BigInt(COMMIT_ROW)),
  OMEGA_BLOCK: rootOfUnity(7),
  SHIFT_INV: inv(3n),
  REM_SHIFT: pow(3n, 128n),
  OMEGA_REM: rootOfUnity(8),
  INV_BLOCK: inv(128n),
  INV_2: inv(2n),
};
for (const [k, v] of Object.entries(out)) console.log(`    uint256 internal constant ${k} = ${hex(v)};`);

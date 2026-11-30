// Fails when a Markdown file contradicts deployments/qorechain-diana.json about what is live:
//   1. it names a court or a netting verifier as live / current that is not `clearingCourt` or that court's verifier;
//   2. it says MemberKeys is not enforced / read by no court while the live court reads MemberKeys.
// Offline (the deployments file is the reference; `npm run judge` checks the file against the chain). Run in CI.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("../../", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(`${ROOT}deployments/qorechain-diana.json`, "utf8")) as Record<string, any>;

const live = String(dep.clearingCourt).toLowerCase();
const courtKey = Object.keys(dep).find((k) => /^clearingCourtV\d+$/.test(k) && String(dep[k].address).toLowerCase() === live);
if (!courtKey) throw new Error("deployments: no clearingCourtV<N> entry has the address of clearingCourt");
const court = Number(courtKey.slice("clearingCourtV".length));
const nvAddress = String(dep[courtKey].nettingVerifier ?? "").toLowerCase();
const nvKey = Object.keys(dep).find((k) => /^nettingVerifier(V\d+)?$/.test(k) && String(dep[k].address).toLowerCase() === nvAddress);
const verifier = nvKey ? (nvKey === "nettingVerifier" ? 1 : Number(nvKey.slice("nettingVerifierV".length))) : undefined;
const readsMemberKeys = Boolean(dep[courtKey].memberKeys);

const SKIP = new Set(["node_modules", ".git", ".claude", "dist", "lib", "out", "cache", "target"]);
function mdFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (SKIP.has(name)) return [];
    if (statSync(p).isDirectory()) return mdFiles(p);
    return name.endsWith(".md") ? [p] : [];
  });
}

const LIVE = String.raw`(?:live|current)`;
const COURT = String.raw`(?:ClearingCourt\s?V?|court\s?v)(\d+)`;
const NV = String.raw`NettingVerifier\s?[vV](\d+)`;
/** Each pattern's group 1 is the version a line calls live. */
const courtLive = [
  new RegExp(String.raw`${COURT}\`?\s*\(${LIVE}\b`, "gi"), //            court v9 (live
  new RegExp(String.raw`${COURT}\`?,?\s+(?:is|stays|remains)\s+(?:the\s+)?${LIVE}\b`, "gi"), // court v9 is live
  new RegExp(String.raw`\b(?:the\s+)?${LIVE}\s+court\b[^.;|]{0,12}?\b${COURT}`, "gi"), // the live court, court v9
  new RegExp(String.raw`\b${LIVE}\s+contracts(?:\s+are|:)\s+${COURT}`, "gi"), //   live contracts are ClearingCourt v9 / Live contracts: court v9
];
const nvLive = [
  new RegExp(String.raw`${NV}\`?\s*\(${LIVE}\b`, "gi"),
  new RegExp(String.raw`${NV}\`?,?\s+(?:is|stays|remains)\s+(?:the\s+)?${LIVE}\b`, "gi"),
  new RegExp(String.raw`\b(?:the\s+)?${LIVE}\s+(?:netting\s+)?verifier\b[^.;|]{0,12}?\b\(?\`?${NV}`, "gi"),
  new RegExp(String.raw`(?:^|[|\s])V(\d+)\s*\(${LIVE}\b`, "g"), //            | V5 (live) | in a comparison table
];
const notRead = /not enforced|no (?:deployed )?court reads|read by no (?:deployed )?court|not (?:yet )?read by any court|no court (?:reads|uses) it/i;

const problems: string[] = [];
for (const file of mdFiles(ROOT)) {
  const rel = relative(ROOT, file);
  const text = readFileSync(file, "utf8");
  // Newlines become spaces (same length), so a phrase wrapped over two lines still matches and an index maps to its line.
  const flat = text.replace(/\n/g, " ");
  const lineOf = (index: number) => text.slice(0, index).split("\n").length;
  for (const re of courtLive) for (const m of flat.matchAll(re)) {
    if (Number(m[1]) !== court) problems.push(`${rel}:${lineOf(m.index!)}: calls court v${m[1]} live/current; the live court is v${court} (${dep.clearingCourt})`);
  }
  if (verifier !== undefined) for (const re of nvLive) for (const m of flat.matchAll(re)) {
    if (Number(m[1]) !== verifier) problems.push(`${rel}:${lineOf(m.index!)}: calls NettingVerifierV${m[1]} live/current; court v${court}'s verifier is V${verifier} (${nvAddress})`);
  }
  if (readsMemberKeys) text.split("\n").forEach((line, i) => {
    if (/MemberKeys|key rotation|rotated key/i.test(line) && notRead.test(line)) {
      problems.push(`${rel}:${i + 1}: says MemberKeys / key rotation is not enforced or read by no court; court v${court} reads MemberKeys (${dep[courtKey].memberKeys})`);
    }
  });
}

if (problems.length) {
  console.error(`docs contradict deployments/qorechain-diana.json:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`docs coherent with the deployments: live court v${court}, NettingVerifierV${verifier}${readsMemberKeys ? ", MemberKeys read" : ""}`);

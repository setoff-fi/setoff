// Selective disclosure on the live rollup: a member shows an auditor one obligation of an epoch, nothing else.
//
//   tsx src/disclose.ts make <epoch> <index> [role]   as a member (default member-a): writes evidence/disclosure/
//   tsx src/disclose.ts check <file.json>             as anyone, no key: checks the bundle against the chain
//
// `check` verifies, with keys read from the chain's PQC registry: the operator's ML-DSA-87 signature on the statement,
// the debtor's ML-DSA-87 signature on the obligation, that the obligation is leaf `index` of the statement's
// obligationsHash, that this exact statement was posted on setoff-1 by the operator, and that every debtor of the
// epoch co-signed it on chain. The other obligations stay sealed: the bundle carries only their hashes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { bytesToHex, makeDisclosure, replay, verifyDisclosure, type Disclosure } from "@setoff/core";
import { CHAIN_ID, getJson } from "./chain.ts";
import { pqcKey, readInboxOrArchive } from "./inbox.ts";
import { replayAs } from "./epoch.ts";
import type { Role } from "./keys.ts";

const dir = new URL("../../evidence/disclosure/", import.meta.url).pathname;
const dep = JSON.parse(readFileSync(new URL("../../deployments/qorechain-diana.json", import.meta.url), "utf8"));

async function make(epoch: bigint, index: number, role: Role) {
  const r = await replayAs(role);
  const v = r.epochs.get(epoch);
  if (!v?.readable || !v.agreed) throw new Error(`${role} cannot read epoch ${epoch}, or it has no agreed statement`);
  const valid = v.obligations.filter((o) => o.status === "valid").map((o) => o.obligation);
  const d = makeDisclosure({ statement: { bytes: v.agreed.bytes, sig: v.agreed.sig, statement: v.agreed.statement }, obligations: valid, index });
  mkdirSync(dir, { recursive: true });
  const base = `${dir}epoch-${epoch}-obligation-${index}`;
  writeFileSync(`${base}.json`, JSON.stringify(d, null, 1) + "\n");
  // A tampered copy: the amount changed inside the disclosed obligation. Its debtor signature and leaf both fail.
  const ob = d.obligation;
  const tampered = { ...d, obligation: ob.slice(0, ob.length - 9300) + (ob[ob.length - 9300] === "0" ? "1" : "0") + ob.slice(ob.length - 9299) };
  writeFileSync(`${base}.tampered.json`, JSON.stringify(tampered, null, 1) + "\n");
  console.log(`wrote ${base}.json (obligation ${index} of ${valid.length}) and a tampered copy`);
}

async function check(file: string) {
  const d = JSON.parse(readFileSync(file, "utf8")) as Disclosure;
  // The operator is the rollup's creator, read from the chain, not from the bundle.
  const rollup = await getJson<{ rollup?: { creator: string } }>(`/qorechain/rdk/v1/rollup/${d.rollupId}`);
  const operator = rollup?.rollup?.creator;
  if (!operator) throw new Error("rollup not found");
  const opKey = await pqcKey(operator);
  const keys = new Map<string, Uint8Array | undefined>();
  const r = verifyDisclosure(d, {
    operator: opKey!,
    debtor: (a) => keys.get(a),
  });
  // Fetch the debtor's key (the sync callback above needs it beforehand), then check again.
  if (r.obligation) keys.set(r.obligation.debtor, await pqcKey(r.obligation.debtor));
  const res = verifyDisclosure(d, { operator: opKey!, debtor: (a) => keys.get(a) });
  // On chain: the statement was posted by the operator and co-signed by every debtor of the epoch.
  const { entries } = await readInboxOrArchive(d.rollupId);
  const pub = await replay({ chainId: CHAIN_ID, rollupId: d.rollupId, operator, watchtower: dep.watchtower, pqcKey, court: dep.clearingCourt, courts: Object.keys(dep).filter((k) => /^clearingCourtV\d+$/.test(k)).map((k) => dep[k]?.address).filter((a) => a && a.toLowerCase() !== dep.clearingCourt.toLowerCase()) }, entries);
  const v = pub.epochs.get(BigInt(d.epoch));
  const onChain = !!v?.statements.some((s) => bytesToHex(s.hash) === res.statementHash);
  const debtors = [...new Set(res.obligation ? (v?.statements.find((s) => bytesToHex(s.hash) === res.statementHash)?.statement.payments.map((p) => p.debtor) ?? []) : [])];
  const cosigned = debtors.filter((m) => { const c = v?.cosigns.get(m); return c?.valid && c.statementHash === res.statementHash; });
  const allOk = res.valid && onChain && cosigned.length === debtors.length;
  const o = res.obligation;
  for (const [k, ok] of Object.entries(res.checks)) console.log(`  ${ok ? "✓" : "✗"} ${k}`);
  console.log(`  ${onChain ? "✓" : "✗"} statement ${res.statementHash.slice(0, 12)}… posted on ${d.rollupId} by the operator`);
  console.log(`  ${cosigned.length === debtors.length ? "✓" : "✗"} co-signed on chain by ${cosigned.length}/${debtors.length} debtors of the epoch`);
  if (o) console.log(`  disclosed: epoch ${o.epoch}, ${o.debtor.slice(0, 12)}… owes ${o.creditor.slice(0, 12)}… ${Number(o.amount) / 1e6} QOR, "${o.memo}"; the other ${res.count - 1} obligations stay sealed`);
  console.log(allOk ? "VALID disclosure" : "INVALID disclosure");
  process.exitCode = allOk ? 0 : 1;
}

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === "make") await make(BigInt(a), Number(b), (c ?? "member-a") as Role);
else if (cmd === "check") await check(a);
else console.error("usage: disclose.ts make <epoch> <index> [role] | check <file.json>");

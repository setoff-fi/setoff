// The numbers the docs quote, read from the chain and the repo, written into README.md, JUDGES.md, EVIDENCE.md,
// docs/METRICS.md (and any other file in DOCS) between `<!-- numbers:start -->` / `<!-- numbers:end -->` and inside
// `<!-- n:key -->…<!-- /n -->`. The values are kept in docs/numbers.json with the block height they were read at.
//
//   tsx src/numbers.ts             read the chain (no key, ≤2 REST requests/s) and the repo; write numbers.json and the docs
//   tsx src/numbers.ts --offline   recount the repo numbers only, keep the chain numbers of numbers.json; write the docs
//   tsx src/numbers.ts --check     no network: exit 1 if the repo numbers changed since numbers.json or a doc is stale
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, formatEther, http, type Hex } from "viem";
import { DOCS, NUMBERS_FILE, ROOT, loadNumbers, postingText, render, repoNumbers, settlementText, type ChainNumbers, type Numbers } from "./numbers-lib.ts";

const CHECK = process.argv.includes("--check");
const OFFLINE = CHECK || process.argv.includes("--offline");

async function chainNumbers(): Promise<ChainNumbers> {
  const { REST } = await import("./chain.ts");
  // Every REST call of this process, including the RDK's and the replay's, goes through one queue: ≤2 requests/s,
  // with exponential back-off on 429.
  const raw = globalThis.fetch;
  let queue = Promise.resolve();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(REST)) return raw(input, init);
    for (let i = 0; ; i++) {
      const slot = queue.then(() => new Promise<void>((r) => setTimeout(r, 500)));
      queue = slot;
      await slot;
      const res = await raw(input, init);
      if (res.status !== 429 || i >= 5) return res;
      await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
    }
  }) as typeof fetch;

  const { CHAIN_ID, getJson } = await import("./chain.ts");
  const { allBatches } = await import("./batches.ts");
  const { pqcKey, readInboxOrArchive } = await import("./inbox.ts");
  const { clearingCourtAbi } = await import("./abi/ClearingCourt.ts");
  const { anchorRegistryAbi } = await import("./abi/AnchorRegistry.ts");
  const { anchorVerifierAbi } = await import("./abi/AnchorVerifier.ts");
  const { evmAddress, hexToBytes, replay } = await import("@setoff/core");
  const { sealKeysFromSeed } = await import("@qorechain/qoreseal");

  const dep = JSON.parse(readFileSync(`${ROOT}deployments/qorechain-diana.json`, "utf8"));
  const ROLLUP: string = dep.rollupId;
  const evm = createPublicClient({ transport: http("https://evm-testnet.qore.host") });

  const tip = await getJson<{ block: { header: { height: string; time: string } } }>("/cosmos/base/tendermint/v1beta1/blocks/latest");
  const nativeHeight = Number(tip!.block.header.height);
  const evmBlock = Number(await evm.getBlockNumber());
  console.log(`native height ${nativeHeight}, EVM block ${evmBlock}`);

  const batches = await allBatches(ROLLUP);
  const anchors = (await getJson<{ anchors: { layer_height: string }[] }>(`/qorechain/multilayer/v1/anchors/${ROLLUP}`))?.anchors ?? [];
  // A batch with no anchor at its height: who submitted it (the sender of the MsgSubmitBatch that consumed its inbox).
  const anchoredAt = new Set(anchors.map((a) => Number(a.layer_height)));
  const unanchored: { batch: number; submitter: string; label?: string; tx: string }[] = [];
  for (const b of batches.filter((x) => !anchoredAt.has(x.batchIndex))) {
    const q = `rdk_inbox_consumed.rollup_id='${ROLLUP}' AND rdk_inbox_consumed.batch_index='${b.batchIndex}'`;
    const res = await getJson<{ tx_responses?: { txhash: string; code?: number; events?: { type: string; attributes?: { key: string; value: string }[] }[] }[] }>(`/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(q)}&limit=5`);
    const tx = (res?.tx_responses ?? []).filter((t) => !t.code).pop();
    const submitter = tx?.events?.find((e) => e.type === "message" && e.attributes?.some((a) => a.key === "sender"))?.attributes?.find((a) => a.key === "sender")?.value ?? b.submitter ?? "unknown";
    const label = submitter === dep.standbySubmitter?.address ? "the standby submitter" : submitter === dep.operator ? "the operator" : submitter === dep.rogue ? "the rogue" : undefined;
    unanchored.push({ batch: b.batchIndex, submitter, ...(label ? { label } : {}), tx: tx?.txhash ?? "" });
  }
  const rollup = { batches: batches.length, finalized: batches.filter((b) => b.status === "finalized").length, anchors: anchors.length, unanchored };
  console.log("rollup", rollup);

  const recorded = Number(await evm.readContract({ address: dep.anchorVerifier.address, abi: anchorVerifierAbi, functionName: "recordedCount" }));
  const anchorVerifier = { address: dep.anchorVerifier.address as string, recorded };

  // AnchorRegistry: the contract's counters, and the rollups behind them from its events (≤10,000 blocks per query).
  const reg = dep.anchorRegistry.address as Hex;
  const from = (await evm.getTransactionReceipt({ hash: dep.anchorRegistry.deployTx })).blockNumber;
  const recLayers = new Set<string>(), finLayers = new Set<string>();
  for (let a = from; a <= BigInt(evmBlock); a += 10_000n) {
    const b = a + 9_999n > BigInt(evmBlock) ? BigInt(evmBlock) : a + 9_999n;
    for (const l of await evm.getContractEvents({ address: reg, abi: anchorRegistryAbi, eventName: "AnchorRecorded", fromBlock: a, toBlock: b })) recLayers.add((l.args as { layerId: string }).layerId);
    for (const l of await evm.getContractEvents({ address: reg, abi: anchorRegistryAbi, eventName: "AnchorFinal", fromBlock: a, toBlock: b })) finLayers.add((l.args as { layerId: string }).layerId);
  }
  const [rc, fc] = await Promise.all((["recordedCount", "finalCount"] as const).map((f) => evm.readContract({ address: reg, abi: anchorRegistryAbi, functionName: f })));
  const anchorRegistry = { recorded: Number(rc), recordedRollups: recLayers.size, final: Number(fc), finalRollups: finLayers.size };
  console.log("registry", anchorRegistry);

  // Epochs: every opening in the public inbox; demo epochs are the ones the published observer key opens.
  const { entries } = await readInboxOrArchive(ROLLUP);
  const observer = { address: dep.observer as string, keys: sealKeysFromSeed(hexToBytes(dep.observerSealSeedHex)) };
  const r = await replay({ chainId: CHAIN_ID, rollupId: ROLLUP, operator: dep.operator, watchtower: dep.watchtower, pqcKey, reader: observer }, entries);
  const opened = [...r.epochs.values()].filter((v) => v.opening);
  const demo = opened.filter((v) => v.readable).length;
  const demoList = opened.filter((v) => v.readable).map((v) => Number(v.epoch)).sort((a, b) => a - b);
  // Trading members of each epoch: the opening's members with a settlement account (watchtowers and the observer have none).
  const trading = opened.map((v) => [Number(v.epoch), v.opening!.members.filter((m) => m.accountId.some((b) => b !== 0)).length] as [number, number]).sort((a, b) => a[0] - b[0]);
  const epochs = { total: opened.length, demo, confidential: opened.length - demo, latest: Math.max(...opened.map((v) => Number(v.epoch))), demoList, trading };
  console.log("epochs", epochs);

  // Net payments qledger applied, from the public statements (src/payments.ts publicStatement) and the inbox.
  const { paymentOutcomes, publicStatement, summarize } = await import("./payments.ts");
  const outside = await replay({ chainId: CHAIN_ID, rollupId: ROLLUP, operator: dep.operator, watchtower: dep.watchtower, pqcKey }, entries);
  const lateFile = `${ROOT}evidence/late-payments.jsonl`;
  const late = existsSync(lateFile) ? readFileSync(lateFile, "utf8").split("\n").filter(Boolean).length : 0;
  const outcomes = paymentOutcomes({ chainId: CHAIN_ID, rollupId: ROLLUP }, outside.epochs.values(), entries, { statementOf: publicStatement, batches });
  const payments = { ...summarize(outcomes), late };
  console.log("payments", payments);
  // How each payment settled: the ledger, else every court's claims on its statement and index (src/settlement.ts).
  const { courtClaims, settlement: settle } = await import("./settlement.ts");
  const claims = await courtClaims(evm, dep, (await evm.getTransactionReceipt({ hash: dep.clearingCourtV2.deployTx })).blockNumber);
  const s = settle(outcomes, outside.epochs.values(), publicStatement, claims, dep.clearingCourt, late);
  const settlement = { ...s, text: settlementText(s).replace(/`/g, "") };
  console.log("settlement", settlement.text);
  // Who posted the obligations NettingVerifierV5 proved (src/posted.ts): each slot's debtor against the sealed posts.
  const { provenSlots, posting: postedBy } = await import("./posted.ts");
  const p = postedBy(entries, outside, dep.operator, await provenSlots(evm, dep));
  const posting = { ...p, text: postingText(p) };
  console.log("posting", posting.text);

  const ops = readFileSync(`${ROOT}evidence/operations.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { epoch: number; startedAt?: string });
  const daemon = { cycles: ops.length, firstEpoch: ops[0]?.epoch ?? 0, lastEpoch: ops[ops.length - 1]?.epoch ?? 0, lastAt: ops[ops.length - 1]?.startedAt };

  // Every IBC exit from an address of the deployments file (src/ibc-exits.ts), for evidence/ibc-exit.md.
  const { ibcExits: readIbcExits } = await import("./ibc-exits.ts");
  const ibcExits = (await readIbcExits(dep)).map((x) => ({ txhash: x.txhash, height: x.height, role: x.role }));
  console.log("ibc exits", ibcExits);

  const w = await getJson<{ total: string }>(`/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`rdk_withdrawal_executed.rollup_id='${ROLLUP}'`)}&limit=1`);
  const withdrawalsExecuted = Number(w?.total ?? 0);

  // Every netting verifier (v1 to the live one): statements whose netting a STARK proved on chain, and their epochs
  // (NettingProven events; the same event in every version up to V5, V6's and V7's also carry C1).
  const { nettingVerifierAbi } = await import("./abi/NettingVerifier.ts");
  const verifiers: { key: string; address: string; proven: number; epochs: number[] }[] = [];
  for (const [key, v] of Object.entries(dep).filter(([k]) => /^nettingVerifier(V\d+)?$/.test(k)) as [string, { address: Hex; deployTx: Hex; block?: number }][]) {
    const nvFrom = v.block ? BigInt(v.block) : (await evm.getTransactionReceipt({ hash: v.deployTx })).blockNumber;
    const provenEpochs: number[] = [];
    for (let a = nvFrom; a <= BigInt(evmBlock); a += 10_000n) {
      const b = a + 9_999n > BigInt(evmBlock) ? BigInt(evmBlock) : a + 9_999n;
      for (const l of await evm.getContractEvents({ address: v.address, abi: (Number(key.slice(16)) >= 6 ? (await import("./abi/NettingVerifierV6.ts")).nettingVerifierV6Abi : nettingVerifierAbi) as typeof nettingVerifierAbi, eventName: "NettingProven", fromBlock: a, toBlock: b })) provenEpochs.push(Number((l.args as { epoch: bigint }).epoch));
    }
    verifiers.push({ key, address: v.address, proven: Number(await evm.readContract({ address: v.address, abi: nettingVerifierAbi, functionName: "provenCount" })), epochs: provenEpochs.sort((x, y) => x - y) });
  }
  const netting = { proven: verifiers.reduce((n, v) => n + v.proven, 0), epochs: verifiers.flatMap((v) => v.epochs).sort((x, y) => x - y), verifiers };
  console.log("netting", netting);

  const court = dep.clearingCourt as Hex;
  const read = (functionName: string, args: unknown[] = []) => evm.readContract({ address: court, abi: clearingCourtAbi, functionName: functionName as "bond", args: args as [] });
  const marginQor: Record<string, number> = {};
  for (const [m, a] of Object.entries(dep.members as Record<string, string>)) marginQor[m] = Number(formatEther((await read("marginOf", [evmAddress(a)])) as bigint));
  const courtKey = Object.keys(dep).find((k) => /^clearingCourtV\d+$/.test(k) && String(dep[k].address).toLowerCase() === court.toLowerCase());
  const courtNumbers = {
    address: court,
    version: courtKey ? `v${courtKey.slice("clearingCourtV".length)}` : "live",
    bondQor: Number(formatEther((await read("bond")) as bigint)),
    marginQor,
    totalMarginQor: Number(formatEther((await read("totalMargin")) as bigint)),
    watchtowers: ((await read("watchtowers")) as unknown as unknown[]).length,
    quorum: Number(await read("quorum")),
    firstEpoch: Number(await read("firstEpoch")),
  };
  console.log("court", courtNumbers);

  const { raceRecord } = await import("./races.ts");
  const races = await raceRecord(dep);
  console.log("races", { rejected: races.rejected, ours: races.ours, others: races.others, sinceFix: `${races.sinceFixOurs}/${races.sinceFix}` });

  return {
    nativeHeight, evmBlock, at: `${tip!.block.header.time.slice(0, 16).replace("T", " ")} UTC`,
    rollup, anchorVerifier, anchorRegistry, epochs, daemon, ibcExits, withdrawalsExecuted, payments, settlement, posting, netting, races, court: courtNumbers,
  };
}

const saved = loadNumbers();
const repo = repoNumbers();
const problems: string[] = [];

if (CHECK) {
  if (!saved) {
    console.error("docs/numbers.json is missing: run `npm run docs:numbers`");
    process.exit(1);
  }
  for (const k of Object.keys(repo) as (keyof typeof repo)[]) {
    // Compare the counts only: when they were measured (height, time) is not a drift.
    const strip = (v: unknown) => JSON.stringify(v, (key, val) => (key === "height" || key === "at" ? undefined : val));
    if (strip(repo[k]) === strip(saved.repo[k])) continue;
    const msg = `${k}: repo now ${JSON.stringify(repo[k])}, docs/numbers.json has ${JSON.stringify(saved.repo[k])}`;
    // Test counts move with every added test: a warning, not a failure. Claims and the fleet audit must match exactly.
    if (k === "tests") console.warn(`warning (not a failure): ${msg}; refresh with \`npm run docs:numbers -- --offline\``);
    else problems.push(msg);
  }
}
if (repo.claims.total !== repo.claims.checked) problems.push(`PROOF.md checks ${repo.claims.checked} claims, evidence/claims.json has ${repo.claims.total}: run \`npm run proof\``);
if (OFFLINE && !saved) {
  console.error("docs/numbers.json is missing: run `npm run docs:numbers` once with network");
  process.exit(1);
}
const numbers: Numbers = { repo, chain: OFFLINE ? saved!.chain : await chainNumbers() };
// The plain-text forms the web app shows, re-rendered from the measured values (so --offline keeps them current).
if (numbers.chain.settlement) numbers.chain.settlement.text = settlementText(numbers.chain.settlement).replace(/`/g, "");
if (numbers.chain.posting) numbers.chain.posting.text = postingText(numbers.chain.posting);

for (const f of DOCS) {
  const path = `${ROOT}${f}`;
  const before = readFileSync(path, "utf8");
  const after = render(f, before, CHECK ? saved! : numbers);
  if (after === before) continue;
  if (CHECK) problems.push(`${f}: a numbers block or inline value differs from docs/numbers.json`);
  else {
    writeFileSync(path, after);
    console.log(`updated ${f}`);
  }
}

if (CHECK) {
  if (problems.length) {
    console.error(`docs are stale:\n  ${problems.join("\n  ")}\nRegenerate with \`npm run docs:numbers -- --offline\` (repo numbers only) or \`npm run docs:numbers\` (also the chain), then commit.`);
    process.exit(1);
  }
  console.log(`docs numbers up to date (measured at height ${saved!.chain.nativeHeight}; tests ${repo.tests.total}, claims ${repo.claims.total})`);
} else {
  writeFileSync(NUMBERS_FILE, JSON.stringify(numbers, null, 2) + "\n");
  console.log(`wrote docs/numbers.json (height ${numbers.chain.nativeHeight})`);
}

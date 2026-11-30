// Reads the ClearingCourts on the EVM lane (chain 9800) through the app's transport (proxy, snapshot or direct).
// The live court and its history come from deployments/qorechain-diana.json (src/deployment.ts): courts from v6 on lock
// and claim only for statements whose netting STARK their NettingVerifier proved; the earlier courts keep the history
// of the first epochs.
import { createPublicClient, custom, type Address, type Hex } from "viem";
import { evmAddress } from "@setoff/core";
import { clearingCourtAbi } from "./courtAbi.ts";
import { claimsFrom, qorOf, slashesFrom, type ClaimRow, type CourtLog, type Slash } from "./courtModel.ts";
import { evmRpc, evmRpcFrom, fallbackActive, onFallback, type Source } from "./net.ts";
import { DEPLOYED_COURTS, verifierByAddress, verifierFacts, type DeployedCourt } from "./deployment.ts";
import dep from "../../deployments/qorechain-diana.json";
import { PERSONAS } from "./config.ts";

export interface CourtInfo {
  /** "v9" */
  version: string;
  /** The version number: v4 and later add the claim window and pinned keys, v5 and later per-payment locks. */
  n: number;
  address: Address;
  /** The block the court was deployed in: logs are read from here. */
  fromBlock: bigint;
  live: boolean;
  summary: string;
}

/** What the courts before the netting proof hold (fixed history, deployments/qorechain-diana.json notes). */
const HISTORY: Record<number, string> = {
  5: "three watchtowers (a quorum of two, the third with its own seed), each payment's margin locked per payment and released when it is paid, an epoch slashed at most once.",
  4: "After the red-team round: keys pinned on first use, margin locked until the claim window ends, co-signatures that name the court, a 24 h claim window, an equivocation slash that pays the reporter 10% and burns 90%, creditors paid by pull.",
  3: "Two watchtowers with a quorum of two. Holds epoch 5: a claim disproved by both watchtowers, and a lying watchtower whose lone attestation was refused.",
  2: "One watchtower. Holds epochs 1–2: the equivocation slash, a claim paid from margin, a claim disproved, and a margin withdrawal signed with ML-DSA-87.",
};

function epochsLabel(c: DeployedCourt, next?: DeployedCourt): string | undefined {
  if (c.firstEpoch === undefined) return undefined;
  const last = c.lastEpoch ?? (next?.firstEpoch !== undefined ? next.firstEpoch - 1 : undefined);
  if (c.live) return `Settles epochs from ${c.firstEpoch}`;
  return last !== undefined ? `Settled epochs ${c.firstEpoch}–${last}` : `Settled epochs from ${c.firstEpoch}`;
}

/** A court's one-line summary, from what the deployments file says about it and the verifier it reads. */
export function courtSummary(c: DeployedCourt, next?: DeployedCourt): string {
  const epochs = epochsLabel(c, next);
  const v = c.nettingVerifier ? verifierByAddress(c.nettingVerifier) : undefined;
  if (v) {
    const sigs = v.cosign
      ? ` together with the operator's and every member's ML-DSA-87 ${v.cosign} over the commitment and the ordered member list (${v.members} slots)${v.hidesDebtors ? ", each member's covering its own salted debt-set root" : ""}`
      : "";
    const tw = c.quorum && c.watchtowers ? `; ${c.watchtowers.length} watchtowers with a quorum of ${c.quorum}` : "";
    return `${epochs ?? "Settles epochs"}: lock and claim are refused (NettingNotProven) unless ${v.name} (${verifierFacts(v).join(", ")}) verified the epoch's netting STARK on chain${sigs}${tw}.`;
  }
  const h = HISTORY[c.n] ?? c.note ?? "";
  return epochs ? `${epochs}: ${h}` : h;
}

/** Every court of deployments/qorechain-diana.json, newest first; the live one is `clearingCourt`. */
export const COURTS: CourtInfo[] = DEPLOYED_COURTS.filter((c) => c.block !== undefined).map((c, i, all) => ({
  version: c.name, n: c.n, address: c.address as Address, fromBlock: BigInt(c.block!), live: c.live, summary: courtSummary(c, all[i - 1]),
}));

export const COURT = COURTS.find((c) => c.live)!.address;
/** The members of the courts up to v9 and of epoch 43: member-a/b/c's accounts on the operator's shared seed. */
export const MEMBERS = PERSONAS.flatMap((p) => p.addresses.filter((a) => a !== p.address));

/**
 * The live court's trading members: the scenario's members (deployments/personas.json, config.ts PERSONAS) in opening
 * order, each on its own seed from epoch 44, then any other account of the deployments `members`. The shared-seed
 * accounts of the earlier epochs are read too and shown only while they still hold margin, claims or a withdrawal in
 * the live court.
 */
export const LIVE_MEMBERS: string[] = [...new Set([...PERSONAS.map((p) => p.address), ...Object.values(dep.members as Record<string, string>)])];

/** v2's single-watchtower getter, absent from the v3/v4 ABI. */
const v2Abi = [{ type: "function", name: "watchtower", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" }] as const;

export const evmClient = createPublicClient({
  transport: custom({ request: ({ method, params }) => evmRpc(method, params) }),
});
/** The EVM client answered from the recording shipped with the page only (a recorded pass). */
const evmRecorded = createPublicClient({
  transport: custom({ request: ({ method, params }) => evmRpcFrom("recorded", method, params) }),
});
export const evmClientFor = (source: Source) => (source === "recorded" ? evmRecorded : evmClient);

/** The EVM node answers eth_getLogs over at most 10,000 blocks: long ranges are read in windows of this many blocks. */
export const LOG_WINDOW = 10_000n;

/** [from, to] windows (inclusive) covering from..to, each at most `size` blocks long. */
export function logWindows(from: bigint, to: bigint, size = LOG_WINDOW): [bigint, bigint][] {
  const out: [bigint, bigint][] = [];
  for (let a = from; a <= to; a += size) out.push([a, a + size - 1n < to ? a + size - 1n : to]);
  return out;
}

// One "latest block" per read of the page (per process for the snapshot recorder), so every window is keyed the same
// way when the static build replays the recording.
let latest: { at: number; value: Promise<bigint> } | undefined;
let latestRecorded: Promise<bigint> | undefined;
// When live reads start falling back to the recording, the next windows must be keyed by the recording's latest block.
onFallback(() => (latest = undefined));
export function latestBlock(source: Source = "auto"): Promise<bigint> {
  if (source === "recorded") {
    latestRecorded ??= evmRecorded.getBlockNumber({ cacheTime: 0 });
    latestRecorded.catch(() => (latestRecorded = undefined));
    return latestRecorded;
  }
  const ttl = typeof window === "undefined" ? Infinity : 15_000;
  if (!latest || Date.now() - latest.at > ttl) {
    const value = evmClient.getBlockNumber({ cacheTime: 0 });
    latest = { at: Date.now(), value };
    value.catch(() => (latest = undefined));
  }
  return latest.value;
}

/** Every event of a contract since `fromBlock`, read window by window. */
export async function eventsSince<T>(fromBlock: bigint, read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>, source: Source = "auto"): Promise<T[]> {
  const out: T[] = [];
  for (const [a, b] of logWindows(fromBlock, await latestBlock(source))) out.push(...(await read(a, b)));
  return out;
}

export interface MemberMargin {
  member: string; // qor1
  marginWei: bigint;
  openClaims: bigint;
  pending: { amountWei: bigint; readyAt: number };
  /** v4 and later. */
  keyHash?: string;
  lockedUntil?: number;
  owedWei?: bigint;
  /** v5: margin locked by unpaid payments, one lock per payment. */
  lockedAmountWei?: bigint;
}

export interface CourtState {
  info: CourtInfo;
  operator: string;
  watchtowers: string[];
  quorum: number;
  disputeWindow: number;
  withdrawalDelay: number;
  claimWindow?: number;
  reporterSharePercent?: number;
  operatorKeyHash?: string;
  /** v5: the first epoch this court settles. */
  firstEpoch?: number;
  bondWei: bigint;
  totalMarginWei: bigint;
  totalOwedWei?: bigint;
  members: MemberMargin[];
  claims: ClaimRow[];
  slashes: Slash[];
  logs: CourtLog[];
  readAt: number;
}

const ZERO_HASH = `0x${"0".repeat(64)}`;

/** A court's decoded logs (viem's getContractEvents or parseEventLogs) as the court model reads them. */
export function courtLogs(
  raw: readonly { eventName?: unknown; args?: unknown; transactionHash?: string | null; blockNumber?: bigint | null; logIndex?: number | null; blockTimestamp?: bigint | null }[],
): CourtLog[] {
  return raw.map((l) => ({
    eventName: String(l.eventName), args: (l.args ?? {}) as Record<string, unknown>, transactionHash: l.transactionHash ?? "", blockNumber: l.blockNumber ?? 0n,
    logIndex: l.logIndex ?? undefined, blockTimestamp: l.blockTimestamp != null ? Number(l.blockTimestamp) : undefined,
  }));
}

export async function readCourt(info: CourtInfo = COURTS[0], nowSec = Math.floor(Date.now() / 1000), source: Source = "auto"): Promise<CourtState> {
  const evmClient = evmClientFor(source);
  const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
    evmClient.readContract({ address: info.address, abi: clearingCourtAbi, functionName: functionName as never, args: args as never }) as Promise<T>;
  const v5 = info.n >= 5; // v5 reads exist in every later court
  const v4 = info.n >= 4; // v4 reads exist in every later court
  const [operator, disputeWindow, withdrawalDelay, bondWei, totalMarginWei] = await Promise.all([
    read<string>("operator"), read<bigint>("disputeWindow"), read<bigint>("withdrawalDelay"), read<bigint>("bond"), read<bigint>("totalMargin"),
  ]);
  let watchtowers: string[], quorum = 1;
  if (info.n === 2) {
    watchtowers = [(await evmClient.readContract({ address: info.address, abi: v2Abi, functionName: "watchtower" })) as string];
  } else {
    [watchtowers, quorum] = await Promise.all([read<readonly string[]>("watchtowers").then((w) => [...w]), read<number>("quorum").then(Number)]);
  }
  const extra = v4
    ? await Promise.all([read<bigint>("claimWindow"), read<bigint>("REPORTER_SHARE_PERCENT"), read<bigint>("totalOwed"), read<string>("keyHashOf", [operator])])
    : undefined;
  const firstEpoch = v5 ? Number(await read<bigint>("firstEpoch")) : undefined;
  const readMember = async (m: string): Promise<MemberMargin> => {
    const a = evmAddress(m) as Hex;
    const [marginWei, openClaims, pending] = await Promise.all([
      read<bigint>("marginOf", [a]), read<bigint>("openClaimsOf", [a]), read<readonly [bigint, bigint]>("pendingWithdrawalOf", [a]),
    ]);
    const row: MemberMargin = { member: m, marginWei, openClaims, pending: { amountWei: pending[0], readyAt: Number(pending[1]) } };
    if (v4) {
      const [keyHash, lockedUntil, owedWei] = await Promise.all([read<string>("keyHashOf", [a]), read<bigint>("lockedUntil", [a]), read<bigint>("owed", [a])]);
      Object.assign(row, { keyHash: keyHash === ZERO_HASH ? undefined : keyHash, lockedUntil: Number(lockedUntil), owedWei });
    }
    if (v5) row.lockedAmountWei = await read<bigint>("lockedAmountOf", [a]);
    return row;
  };
  const holds = (r: MemberMargin) => r.marginWei > 0n || r.openClaims > 0n || r.pending.amountWei > 0n || (r.lockedAmountWei ?? 0n) > 0n;
  let members: MemberMargin[];
  if (info.live) {
    // The live court: its trading members (deployments `members`), then any earlier account still holding something.
    const own = await Promise.all(LIVE_MEMBERS.map((m) => readMember(m).catch(() => undefined)));
    const earlier = await Promise.all(MEMBERS.filter((m) => !LIVE_MEMBERS.includes(m)).map((m) => readMember(m).catch(() => undefined)));
    members = [...own.filter((r): r is MemberMargin => !!r && holds(r)), ...earlier.filter((r): r is MemberMargin => !!r && holds(r))];
    if (members.length === 0 && own.every((r) => !r)) throw new Error("no member's margin could be read");
  } else if (info.n >= 10) {
    // A retired court the scenario's members traded in (court v10, epochs 43–54): their margins, as for the live court.
    const all = await Promise.all([...new Set([...LIVE_MEMBERS, ...MEMBERS])].map((m) => readMember(m).catch(() => undefined)));
    members = all.filter((r): r is MemberMargin => !!r && holds(r));
  } else {
    members = await Promise.all(MEMBERS.map(readMember));
  }
  const raw = await eventsSince(info.fromBlock, (fromBlock, toBlock) => evmClient.getContractEvents({ address: info.address, abi: clearingCourtAbi, fromBlock, toBlock }), source);
  const logs = courtLogs(raw);
  return {
    info, operator: qorOf(operator), watchtowers: watchtowers.map(qorOf), quorum, disputeWindow: Number(disputeWindow), withdrawalDelay: Number(withdrawalDelay),
    claimWindow: extra ? Number(extra[0]) : undefined, reporterSharePercent: extra ? Number(extra[1]) : undefined,
    totalOwedWei: extra?.[2], operatorKeyHash: extra && extra[3] !== ZERO_HASH ? extra[3] : undefined, firstEpoch,
    bondWei, totalMarginWei, members, claims: claimsFrom(logs, Number(disputeWindow), nowSec), slashes: slashesFrom(logs), logs, readAt: nowSec,
  };
}

/**
 * The courts of `scope` ("all", the "live" one, or the earlier ones: "history"), newest first; a court that does not
 * answer is reported, not fatal.
 */
export async function readCourts(nowSec = Math.floor(Date.now() / 1000), source: Source = "auto", scope: "all" | "live" | "history" = "all"): Promise<{ info: CourtInfo; state?: CourtState; error?: string }[]> {
  const courts = COURTS.filter((c) => scope === "all" || (scope === "live") === c.live);
  const once = () =>
    Promise.all(
      courts.map(async (info) => {
        try {
          return { info, state: await readCourt(info, nowSec, source) };
        } catch (e) {
          return { info, error: (e as Error).message };
        }
      }),
    );
  const first = await once();
  // A read that fell back to the recording part-way mixes live and recorded windows: read the courts again, now
  // consistently from the recording (for a minute), rather than show an error.
  return source === "auto" && first.some((c) => c.error) && fallbackActive() ? once() : first;
}

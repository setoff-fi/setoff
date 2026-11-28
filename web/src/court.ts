// Reads the ClearingCourt on the EVM lane (chain 9800) through the app's transport (proxy, snapshot or direct).
import { createPublicClient, custom, type Address, type Hex } from "viem";
import { evmAddress } from "@setoff/core";
import { clearingCourtAbi } from "./courtAbi.ts";
import { claimsFrom, qorOf, slashesFrom, type ClaimRow, type CourtLog, type Slash } from "./courtModel.ts";
import { evmRpc } from "./net.ts";

export const COURT: Address = "0xa0d0254976df3a71cd7b169b0719b157826b6366";
/** The block the court was deployed in (tx 0xe4439fc4…): logs are read from here. */
export const COURT_FROM_BLOCK = 10_916_509n;
export const MEMBERS = [
  "qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts",
  "qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue",
  "qor1rega5keerdjfqr7rguvf2e80nenp5k8m6ppp7f",
];

const client = createPublicClient({
  transport: custom({ request: ({ method, params }) => evmRpc(method, params) }),
});

const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
  client.readContract({ address: COURT, abi: clearingCourtAbi, functionName: functionName as never, args: args as never }) as Promise<T>;

export interface MemberMargin {
  member: string; // qor1
  marginWei: bigint;
  openClaims: bigint;
  pending: { amountWei: bigint; readyAt: number };
}

export interface CourtState {
  operator: string;
  watchtower: string;
  disputeWindow: number;
  withdrawalDelay: number;
  bondWei: bigint;
  totalMarginWei: bigint;
  members: MemberMargin[];
  claims: ClaimRow[];
  slashes: Slash[];
  logs: CourtLog[];
  readAt: number;
}

export async function readCourt(nowSec = Math.floor(Date.now() / 1000)): Promise<CourtState> {
  const [operator, watchtower, disputeWindow, withdrawalDelay, bondWei, totalMarginWei] = await Promise.all([
    read<string>("operator"), read<string>("watchtower"), read<bigint>("disputeWindow"), read<bigint>("withdrawalDelay"),
    read<bigint>("bond"), read<bigint>("totalMargin"),
  ]);
  const members = await Promise.all(
    MEMBERS.map(async (m) => {
      const a = evmAddress(m) as Hex;
      const [marginWei, openClaims, pending] = await Promise.all([
        read<bigint>("marginOf", [a]), read<bigint>("openClaimsOf", [a]), read<readonly [bigint, bigint]>("pendingWithdrawalOf", [a]),
      ]);
      return { member: m, marginWei, openClaims, pending: { amountWei: pending[0], readyAt: Number(pending[1]) } };
    }),
  );
  const raw = await client.getContractEvents({ address: COURT, abi: clearingCourtAbi, fromBlock: COURT_FROM_BLOCK, toBlock: "latest" });
  const logs: CourtLog[] = raw.map((l) => ({
    eventName: l.eventName as string, args: (l.args ?? {}) as Record<string, unknown>, transactionHash: l.transactionHash ?? "", blockNumber: l.blockNumber ?? 0n,
  }));
  return {
    operator: qorOf(operator), watchtower: qorOf(watchtower), disputeWindow: Number(disputeWindow), withdrawalDelay: Number(withdrawalDelay),
    bondWei, totalMarginWei, members, claims: claimsFrom(logs, Number(disputeWindow), nowSec), slashes: slashesFrom(logs), logs, readAt: nowSec,
  };
}

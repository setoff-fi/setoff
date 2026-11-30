// Fixed facts about the deployment the app reads (see evidence/setup.md).
import { EARLIER_DEPLOYED_COURTS, LIVE_COURT } from "./deployment.ts";
import dep from "../../deployments/qorechain-diana.json";
import personas from "../../deployments/personas.json";

export const ROLLUP_ID = "setoff-1";
export const CHAIN_ID = "qorechain-diana";

export const REPO = "https://github.com/setoff-fi/setoff";
export const POLL_MS = 20_000;

export const ROLES: Record<string, string> = {
  qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5: "Operator",
  qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv: "Watchtower",
  qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj: "Watchtower 2",
  qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr: "Watchtower 3",
  qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h: "Watchtower 4",
  qor1y7w5khdt75u8cfp5ahhy7aavhxem5u8gqed6wc: "Rogue submitter",
  qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp: "Observer",
  qor17za38vcxmd22vmrz3xjmdsccnpygw5yqtgyegr: "Court relayer",
  qor166qka3q5k49cvmhmk5vvy4yw28zta5f7kaax0a: "Standby submitter",
  // The fourth watchtower seat of courts v10 and v11: the challenger GitHub Actions runs (deployments `watchtowerCi`).
  ...((dep as { watchtowerCi?: { address: string } }).watchtowerCi ? { [(dep as { watchtowerCi: { address: string } }).watchtowerCi.address]: "Watchtower CI" } : {}),
};

export const WATCHTOWER = "qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv";
/** Watchtower 3 has its own seed (not derived from the shared testnet seed); a member of every epoch from cycle 10. */
export const WATCHTOWER_3 = "qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr";
export const WATCHTOWERS = [WATCHTOWER, "qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj", WATCHTOWER_3, "qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h"];
/** The ClearingCourt co-signatures name: the live one (deployments/qorechain-diana.json `clearingCourt`). */
export const COSIGN_COURT = LIVE_COURT.address;
/** Every earlier court (`clearingCourtV<n>`), newest first: their co-signatures are still read, each tagged with its court. */
export const EARLIER_COURTS = EARLIER_DEPLOYED_COURTS.map((c) => c.address);

// The public explorer (explore.qore.network) opens on mainnet unless the visitor has picked Testnet there, and it has no
// EVM transaction view. Links go to the testnet's own REST instead: the raw transaction, or an account's registered PQC key.
export const TESTNET_REST = "https://api-testnet.qore.host";
export const TESTNET_EVM_RPC = "https://evm-testnet.qore.host";
export const isEvmHash = (hash: string) => /^0x[0-9a-fA-F]{64}$/.test(hash);
/** A native transaction as the testnet REST returns it; undefined for an EVM transaction (no public viewer). */
export const explorerTx = (hash: string): string | undefined => (isEvmHash(hash) ? undefined : `${TESTNET_REST}/cosmos/tx/v1beta1/txs/${hash.toUpperCase()}`);
/** The JSON-RPC call that returns an EVM transaction's receipt, to paste in a terminal. */
export const evmReceiptCurl = (hash: string) =>
  `curl -s ${TESTNET_EVM_RPC} -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["${hash}"]}'`;
/** A qor1 account's registered ML-DSA key on the testnet REST; an EVM contract's entry in the deployment record. */
export const explorerAddress = (a: string) =>
  a.startsWith("0x") ? `${REPO}/blob/main/deployments/qorechain-diana.json` : `${TESTNET_REST}/qorechain/pqc/v1/account/${a}`;
export const evidenceUrl = (file: string) => `${REPO}/blob/main/evidence/${file}`;

export interface Persona {
  /** The role in the evidence files and the ops tools (member-a … member-f). */
  member: string;
  /** The member's account now (deployments `members`, its own seed). */
  address: string;
  /** Every account it traded from: member-a/b/c also had one on the operator's shared seed until epoch 43. */
  addresses: string[];
  name: string;
  role: string;
  short: string;
}

/**
 * The demo scenario: six fictional payment providers that settle their daily flows through Setoff, the daemon's
 * trading members in opening order. One list for the app, the daemon and the ops tools: deployments/personas.json.
 * member-a … member-f in the evidence files; in this app they carry their scenario names.
 */
export const PERSONAS: Persona[] = personas.members.map((p) => {
  const address = (dep.members as Record<string, string>)[p.member];
  const earlier = (dep.membersSharedSeed as Record<string, string>)[p.member];
  return { member: p.member, address, addresses: earlier && earlier !== address ? [address, earlier] : [address], name: p.name, role: p.role, short: p.short };
});

/** The persona an account belongs to (either of its accounts). */
export const personaOf = (address: string) => PERSONAS.find((p) => p.addresses.includes(address));

/** "A, B and C": the members' names in a sentence. */
export const personaNames = (list: { name: string }[] = PERSONAS) =>
  list.length < 2 ? list.map((p) => p.name).join("") : `${list.slice(0, -1).map((p) => p.name).join(", ")} and ${list[list.length - 1].name}`;

// Every account of a trading member carries its scenario name; another account of the deployments `members` its role.
for (const p of PERSONAS) for (const a of p.addresses) ROLES[a] = p.name;
for (const [role, address] of Object.entries(dep.members as Record<string, string>)) ROLES[address] ??= role;

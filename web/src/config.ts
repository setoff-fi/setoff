// Fixed facts about the deployment the app reads (see evidence/setup.md).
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
  qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts: "Halden Pay",
  qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue: "Corvid Remit",
  qor1rega5keerdjfqr7rguvf2e80nenp5k8m6ppp7f: "Tessel Wallet",
  qor1y7w5khdt75u8cfp5ahhy7aavhxem5u8gqed6wc: "Rogue submitter",
  qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp: "Observer",
  qor17za38vcxmd22vmrz3xjmdsccnpygw5yqtgyegr: "Court relayer",
  qor166qka3q5k49cvmhmk5vvy4yw28zta5f7kaax0a: "Standby submitter",
};

export const WATCHTOWER = "qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv";
/** Watchtower 3 has its own seed (not derived from the shared testnet seed); a member of every epoch from cycle 10. */
export const WATCHTOWER_3 = "qor1hy8yxz6esnvhkmukjhfkttjy4quc926sqyeldr";
export const WATCHTOWERS = [WATCHTOWER, "qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj", WATCHTOWER_3, "qor1l9mfl5mqtz7auf55lu4t4e0aa9j9r8yszyw86h"];
/** The ClearingCourt co-signatures name (deployments/qorechain-diana.json `clearingCourt`, v7 from epoch 29). */
export const COSIGN_COURT = "0x815ccb6498c58b9ef67ea8bec1a542cd9ded1a37";
/** Earlier courts whose co-signatures are still read (`clearingCourtV5`, `V4`, `V3`, `V2`). */
export const EARLIER_COURTS = [
  "0x0c5cd829c6d65dbcf01bce0a826f085a10928e26",
  "0x9f4ab698bc49af261aec930a070ab687a6d5d535",
  "0xCed7212d62f89582f2C13C8cc0c0C8c0EB19a5Ab",
  "0x1b7aad7641a6417006fb50d74eddaf2978726bc1",
  "0xa0d0254976df3a71cd7b169b0719b157826b6366",
];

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

/**
 * The demo scenario: three fictional payment providers that settle their daily flows through Setoff. Member A, B, C in
 * the evidence files; in this app they carry their scenario names.
 */
export const PERSONAS: { address: string; name: string; role: string; short: string }[] = [
  { address: "qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts", name: "Halden Pay", role: "Card acquirer", short: "HP" },
  { address: "qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue", name: "Corvid Remit", role: "Remittance operator, Europe → West Africa", short: "CR" },
  { address: "qor1rega5keerdjfqr7rguvf2e80nenp5k8m6ppp7f", name: "Tessel Wallet", role: "Consumer wallet", short: "TW" },
];

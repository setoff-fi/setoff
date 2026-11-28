// Fixed facts about the deployment the app reads (see evidence/setup.md).
export const ROLLUP_ID = "setoff-1";
export const CHAIN_ID = "qorechain-diana";

export const REPO = "https://github.com/setoff-fi/setoff";
export const POLL_MS = 20_000;

export const ROLES: Record<string, string> = {
  qor1svla8sel903wmht50367j4m6w8xxuy693ys9k5: "Operator",
  qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv: "Watchtower",
  qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj: "Watchtower 2",
  qor1hzlg85ctzu07v874mwjr0qmgtwtfzqxjz9q4ts: "Halden Pay",
  qor1jud6h285leqqpy282c5l7su96xrcveuuvutpue: "Corvid Remit",
  qor1rega5keerdjfqr7rguvf2e80nenp5k8m6ppp7f: "Tessel Wallet",
  qor1y7w5khdt75u8cfp5ahhy7aavhxem5u8gqed6wc: "Rogue submitter",
  qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp: "Observer",
  qor17za38vcxmd22vmrz3xjmdsccnpygw5yqtgyegr: "Court relayer",
  qor166qka3q5k49cvmhmk5vvy4yw28zta5f7kaax0a: "Standby submitter",
};

export const WATCHTOWER = "qor1mkd5kf4u0lp7enlzm3wm3s77uwn53rgkzwe9lv";
export const WATCHTOWERS = [WATCHTOWER, "qor1m6cfrk2uvqdayyndaqdquzp80wp8vnmlxx0lhj"];
/** The ClearingCourt co-signatures name (deployments/qorechain-diana.json `clearingCourt`). */
export const COSIGN_COURT = "0xCed7212d62f89582f2C13C8cc0c0C8c0EB19a5Ab";

export const explorerTx = (hash: string) => `https://explore.qore.network/tx/${hash}`;
export const explorerAddress = (a: string) => `https://explore.qore.network/address/${a}`;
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

// The judge tour: the fest's six requirements, each with the page and the element that proves it live.

export interface TourStep {
  requirement: string;
  title: string;
  body: string;
  /** What to do on the page, in one line. */
  action: string;
  route: string; // a hash route of App.tsx, may carry a query (e.g. "/demo?at=end")
  target: string; // CSS selector of the element to bring into view
  proof: { label: string; href: string };
  /** Where the panel sits while this step is shown (default right), so it does not hide the proof. */
  side?: "left";
}

const EXPLORER = "https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/";
const REPO = "https://github.com/setoff-fi/setoff/blob/main/";

export const TOUR: TourStep[] = [
  {
    requirement: "ML-KEM data protection",
    title: "Every obligation sealed with ML-KEM-1024",
    body: "Each obligation travels under an epoch key that is sealed to every member's registered ML-KEM-1024 key. In each row: the ciphertext anyone reads, and the same post opened in this browser with the published observer key.",
    action: "Watch a sealed row open on the right, then compare the two columns.",
    route: "/demo",
    target: ".lanes",
    side: "left",
    proof: { label: "An epoch key envelope on chain", href: `${EXPLORER}F4D1CEAF15C4CDBB62B4D54BBF4272947CF0ABD9B1672ACD17D9E1188AB514B9` },
  },
  {
    requirement: "ML-DSA-signed batches",
    title: "Every batch anchored with ML-DSA-87",
    body: "Each setoff-1 batch carries the operator's ML-DSA-87 anchor in its own submission. The AnchorVerifier contract re-checked every anchor on chain with the pqcVerify precompile.",
    action: "Open any batch and press “Verify on chain”, then change one byte.",
    route: "/batches",
    target: ".batches",
    proof: { label: "Batch 0, anchored", href: `${EXPLORER}561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` },
  },
  {
    requirement: "Verified settlement receipt",
    title: "A receipt you check yourself, and a forged one that fails",
    body: "The six checks of the RDK's settlement receipt run here, against the chain. Then pick any of five forgeries: one changed byte and the stamp says refused.",
    action: "Press “Verify the receipt”, then “signature”.",
    route: "/demo?at=end",
    target: "#receipt",
    proof: { label: "Receipts and tampered copies", href: `${REPO}evidence/receipts` },
  },
  {
    requirement: "Watchtower",
    title: "Our watchtower won the race from the mempool",
    body: "Fraud drill 3: our own rogue submitter forged a batch moving Tessel Wallet's 43.5 QOR. The sentinel judged it from the mempool in 591 ms (its log); its fraud proof was upheld in the next block and the rogue lost its 1,000 QOR bond (on chain).",
    action: "Read the race, second by second.",
    route: "/overview",
    target: "#drill",
    proof: { label: "The upheld challenge", href: `${EXPLORER}770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` },
  },
  {
    requirement: "Withdrawal",
    title: "Money leaves only with the member's own key",
    body: "A member's ledger withdrawal was paid on L1 with its Merkle proof after finality. Margin leaves the court only with the member's ML-DSA-87 signature and after a delay; forged and replayed requests were refused on testnet.",
    action: "Look at each member's margin and its withdrawal state.",
    route: "/court",
    target: "#margin",
    proof: { label: "The withdrawal paid on L1", href: `${EXPLORER}4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1` },
  },
  {
    requirement: "Threat model",
    title: "Attacked on testnet, on purpose",
    body: "Forged batches, a false statement, an equivocation, defaults, a lying watchtower, a removed member, a stolen classical key: each drill with what stopped it and its transactions. The threat model and the known limits sit on the same page.",
    action: "Pick any drill and open its transaction.",
    route: "/trust",
    target: "#drills",
    proof: { label: "THREAT_MODEL.md", href: `${REPO}THREAT_MODEL.md` },
  },
];

/** The path part of a hash route ("/demo?at=end" → "/demo"). */
export const routePath = (r: string) => r.split("?")[0] || "/";

/** A query parameter of the current hash route ("#/demo?at=end" → at=end). */
export function routeParam(hash: string, name: string): string | undefined {
  const q = hash.replace(/^#/, "").split("?")[1];
  return q ? new URLSearchParams(q).get(name) ?? undefined : undefined;
}

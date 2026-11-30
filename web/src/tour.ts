// The judge tour: four steps on the four pages after Home, covering the fest's six requirements and the netting STARK,
// each with the element that proves it live.
import { LIVE_HIDES_DEBTORS } from "./deployment.ts";

export interface TourStep {
  /** The step's name in the panel. */
  requirement: string;
  /** The fest's requirements (and the netting STARK) this step shows. */
  covers: string[];
  title: string;
  body: string;
  /** What to do on the page, in one line. */
  action: string;
  route: string; // a hash route of App.tsx, may carry a query (e.g. "/proofs?epoch=44")
  target: string; // CSS selector of the element to bring into view
  proof: { label: string; href: string };
  /** Where the panel sits while this step is shown (default right), so it does not hide the proof. */
  side?: "left";
}

const EXPLORER = "https://api-testnet.qore.host/cosmos/tx/v1beta1/txs/";
const REPO = "https://github.com/setoff-fi/setoff/blob/main/";

/** The fest's six requirements, in its own terms, and the netting STARK. */
export const REQUIREMENTS = [
  "ML-KEM data protection", "ML-DSA-signed batches", "Verified settlement receipt", "Watchtower", "Withdrawal", "Threat model", "Netting STARK",
] as const;

export const TOUR: TourStep[] = [
  {
    requirement: "Netting STARK",
    covers: ["Netting STARK"],
    title: "The latest proof, re-verified in your browser",
    body: `The live verifier checked this epoch's STARK on QoreChain's EVM, with ${LIVE_HIDES_DEBTORS ? "the operator's and every member's ML-DSA-87 signature (each member's over its own debt set)" : "the operator's, every member's and every debtor's ML-DSA-87 signature"}. The page rebuilds the same proof from its staging calldata and runs every check again here.`,
    action: "Watch the checks pass, then flip one byte: the step that catches it turns red.",
    route: "/proofs",
    target: "#verifier",
    side: "left",
    proof: { label: "evidence/stark-onchain.md", href: `${REPO}evidence/stark-onchain.md` },
  },
  {
    requirement: "Withdrawal",
    covers: ["Withdrawal"],
    title: "Money leaves only with the member's own key",
    body: "Each trading member's margin in the live court, read from the chain. Margin leaves only with the member's ML-DSA-87 signature and after a delay; ledger withdrawals are paid on L1 with a Merkle proof after finality.",
    action: "Look at each member's margin and its withdrawal state.",
    route: "/court",
    target: "#margin",
    proof: { label: "A withdrawal paid on L1", href: `${EXPLORER}4D7A9C0536C389DFF6A5BB56C93847813CFA3B8BBE52CAAD5C088DDF7094A4B1` },
  },
  {
    requirement: "Watchtower",
    covers: ["Watchtower"],
    title: "Every fraud challenge on the testnet",
    body: "In a drill against our own rogue submitter, which forged batch 8, our watchtower's fraud proof was upheld in the next block and the rogue lost its 1,000 QOR bond. The table lists every challenge the chain recorded, ours highlighted.",
    action: "Press “Our watchers”, then open a transaction.",
    route: "/network",
    target: "#nw-ledger",
    proof: { label: "The drill's upheld challenge", href: `${EXPLORER}770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95` },
  },
  {
    requirement: "The other four",
    covers: ["ML-KEM data protection", "ML-DSA-signed batches", "Verified settlement receipt", "Threat model"],
    title: "Every requirement, one transaction, one command",
    body: "One row per requirement: what Setoff does, one transaction and how to check it, and the line of `npm run judge` that re-checks it from the chain without a key.",
    action: "Copy the command, or open any row's transaction.",
    route: "/verify",
    target: "#requirements",
    proof: { label: "JUDGES.md", href: `${REPO}JUDGES.md` },
  },
];

/** The path part of a hash route ("/demo?at=end" → "/demo"). */
export const routePath = (r: string) => r.split("?")[0] || "/";

/** A query parameter of the current hash route ("#/demo?at=end" → at=end). */
export function routeParam(hash: string, name: string): string | undefined {
  const q = hash.replace(/^#/, "").split("?")[1];
  return q ? new URLSearchParams(q).get(name) ?? undefined : undefined;
}

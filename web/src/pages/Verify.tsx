// The judge's path: the fest's six requirements and the netting STARK, each with what Setoff does, one transaction and
// how to check it, the line of `npm run judge` that re-checks it from the chain, and the page that shows it live.
// The same table as JUDGES.md.
import { useState } from "react";
import { REPO, TESTNET_EVM_RPC, evidenceUrl, explorerTx, isEvmHash } from "../config.ts";
import { LIVE_COURT, LIVE_HIDES_DEBTORS, LIVE_VERIFIER, debtorsPublicPhrase } from "../deployment.ts";
import { shortHash } from "../format.ts";
import { Section } from "../ui.tsx";
import { LatestProofCheck } from "./Proofs.tsx";
import numbers from "../../../docs/numbers.json";

/**
 * The honest limits the judge checks, in the words `npm run docs:numbers` generated from the chain (JUDGES.md, Honest
 * limits 1 and 4): who posts the obligations, and how every net payment settled.
 */
const chain = numbers.chain as { settlement?: { text?: string }; posting?: { text?: string; since?: number } };
export const LIMIT_LINES: string[] = [
  chain.posting?.since !== undefined
    ? `The operator reads every obligation (it computes the proof); ${chain.posting.text}, and members co-sign only a statement that includes every obligation they sent or received.`
    : "The operator reads every obligation, and nothing on chain shows that it relayed all of them.",
  `A claim pays only what the margin holds, and a posted transfer is not always applied by qledger: ${chain.settlement?.text ?? "see npm run judge"}.`,
];

interface Row {
  req: string;
  what: string;
  tx?: { hash: string; label: string };
  /** A file instead of a transaction (the threat model). */
  doc?: { href: string; label: string };
  /** The line `npm run judge` prints for it. */
  judge: string;
  live: { href: string; label: string };
}

const verifier = LIVE_VERIFIER?.name ?? "the live NettingVerifier";

export const ROWS: Row[] = [
  {
    req: "ML-KEM data protection",
    what: `Every obligation travels under an epoch key sealed to each member's ML-KEM-1024 key (hybrid with X25519): amounts, creditors and memos are ciphertext on chain; the epoch's members, the net plan and ${debtorsPublicPhrase()} are public.`,
    tx: { hash: "F4D1CEAF15C4CDBB62B4D54BBF4272947CF0ABD9B1672ACD17D9E1188AB514B9", label: "an epoch key envelope, sealed to every member" },
    judge: "5. ML-KEM data protection",
    live: { href: "#/inbox", label: "Two views of the inbox" },
  },
  {
    req: "ML-DSA-signed batches",
    what: "Each setoff-1 batch carries the operator's ML-DSA-87 anchor; the AnchorVerifier contract re-checks every anchor with pqcVerify.",
    tx: { hash: "561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6", label: "batch 0, anchored with ML-DSA-87" },
    judge: "1. ML-DSA-signed batches",
    live: { href: "#/batches", label: "Batches and receipts" },
  },
  {
    req: "Verified settlement receipt",
    what: "A batch's settlement receipt passes the RDK's six checks, and its root is the one the AnchorRegistry recorded on chain; a tampered copy fails.",
    tx: { hash: "0x6c8fc7cc5e8597b85761564de34672ec6e8450bb9753247b74ab9b89b019e6b1", label: "batch 0's root recorded in the AnchorRegistry" },
    judge: "3. Verified settlement receipt",
    live: { href: "#/demo?at=end", label: "Verify a receipt in the demo" },
  },
  {
    req: "Watchtower",
    what: "A drill against our own rogue submitter: it forged batch 8, our watchtower's fraud proof was upheld in the next block, and the rogue lost its 1,000 QOR bond.",
    tx: { hash: "770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95", label: "the upheld challenge of the forged batch" },
    judge: "4. Watchtower",
    live: { href: "#/network", label: "Every fraud challenge" },
  },
  {
    req: "Withdrawal",
    what: "Batch 74's withdrawals, each executed by its member with a Merkle path after finality; court margin leaves only with the member's ML-DSA-87 signature.",
    tx: { hash: "8401C1B83EC15A235DEC6983696E7B01B16F05973CFE5CF4900FA1A6E0E3FD34", label: "a withdrawal of batch 74, paid on L1" },
    judge: "2. Withdrawal",
    live: { href: "#/court", label: "Margins in the live court" },
  },
  {
    req: "Threat model",
    what: "THREAT_MODEL.md: each threat with its defence and evidence; the attacks were run on testnet (forged batches, a false plan, an equivocation, a forged signature, a rotated key).",
    tx: { hash: "0x90b6ca90c713c0ba298966e4ce86ca12fc58bc8b1eb1c5685f11e21a1114b8d0", label: "a forged debtor signature refused (BadDebtorSignature, recorded by RevertProbe, status 1)" },
    doc: { href: `${REPO}/blob/main/THREAT_MODEL.md`, label: "THREAT_MODEL.md" },
    judge: "6. Threat model",
    live: { href: "#/trust", label: "Every drill, with its transaction" },
  },
  {
    req: "Netting STARK",
    what: LIVE_HIDES_DEBTORS
      ? `${verifier} checks the STARK that the payments are the netting of the obligations, and the operator's and every member's ML-DSA-87 signature (each member's cosign6 covers its own salted debt-set root; no obligation's debtor is revealed); court ${LIVE_COURT.name} locks nothing before.`
      : `${verifier} checks the STARK that the payments are the netting of the obligations, and every operator, member and debtor ML-DSA-87 signature; court ${LIVE_COURT.name} locks nothing before.`,
    tx: { hash: "0xf8ddb876af6ae80f35182b148f10fdc2c7f5a7278169f145030024b0f7699836", label: "epoch 55, confidential, six members, 16 obligations" },
    judge: "Netting proven on chain, per verifier",
    live: { href: "#/proofs", label: "Re-verify it in your browser" },
  },
];

/** Beyond the six and the STARK, also on chain and printed by `npm run judge`: one line each, with its transaction. */
export const EXTRA_ROWS: Row[] = [
  {
    req: "IBC exit (beyond the six)",
    what: "Withdrawn QOR leaves QoreChain for Osmosis testnet over IBC channel-1 (ICS-20 MsgTransfer); npm run judge lists every such exit from any address of the deployments file.",
    tx: { hash: "FD7E260C798383E21C0453DDF845D2D5F95C5B2DA5DA93D7600E85D709E6A9DE", label: "member-d sends 1 QOR of its withdrawal to Osmosis testnet" },
    judge: "IBC exits of withdrawn QOR",
    live: { href: "#/court", label: "Margins in the live court" },
  },
  {
    req: "Key rotation (beyond the six)",
    what: `member-f rotated its ML-DSA-87 key on QoreChain, and MemberKeys re-pins it for court ${LIVE_COURT.name} from epoch 44, signed by the old key; ${verifier} and the court then refuse the old key.`,
    tx: { hash: "0x34afe44a7300af90622b6c8cd2bacd5c6a252eb7737d4110f765f0d2fb7434f8", label: "MemberKeys re-pins member-f's rotated key from epoch 44" },
    judge: "Key rotation",
    live: { href: "#/proofs", label: "The old key refused, on the Proofs page" },
  },
];

/** In the order `npm run judge` checks them (and JUDGES.md lists them), the STARK last. */
const ORDERED = [...ROWS].sort((a, b) => (Number.parseInt(a.judge) || 99) - (Number.parseInt(b.judge) || 99));

const JUDGE = "git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops && npm run judge";

/** How to read one transaction without a key: the testnet REST for a native one, `cast receipt` for an EVM one. */
function howToCheck(hash: string): string {
  return isEvmHash(hash) ? `cast receipt ${hash} --rpc-url ${TESTNET_EVM_RPC}` : explorerTx(hash)!;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      aria-label={`${label}: ${text}`}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        }).catch(() => setDone(false))
      }
    >
      {done ? "Copied" : label}
    </button>
  );
}

function TxCell({ hash, label }: { hash: string; label: string }) {
  const evm = isEvmHash(hash);
  return (
    <>
      <span className="req-tx-label">{label}</span>
      <span className="req-tx">
        {evm ? (
          <code title={hash}>{shortHash(hash, 8)}</code>
        ) : (
          <a href={explorerTx(hash)} target="_blank" rel="noreferrer" title={hash}>
            <code>{shortHash(hash, 8)}</code>
          </a>
        )}
        <CopyButton text={howToCheck(hash)} label={evm ? "cast receipt" : "REST URL"} />
      </span>
    </>
  );
}

export function Verify() {
  return (
    <>
      <header className="page-head">
        <p className="kicker seal">No key, no wallet, no trust in us</p>
        <h1>Verify it yourself</h1>
        <p className="lede">
          One row per requirement of the brief, and the netting STARK: what Setoff does, one transaction and how to read it,
          and the line of <code>npm run judge</code> that re-checks it from the public chain. The command takes about a
          minute and exits 0 when all six pass.
        </p>
      </header>

      <div className="req-cmd">
        <pre>
          <code>{JUDGE}</code>
        </pre>
        <CopyButton text={JUDGE} label="Copy" />
      </div>

      <Section title="The latest netting proof, verified in this browser" id="in-browser" aside={<a href="#/proofs">Every proof →</a>}>
        <LatestProofCheck />
      </Section>

      <Section title="The six requirements, and the STARK" id="requirements" aside={<a href={`${REPO}/blob/main/JUDGES.md`} target="_blank" rel="noreferrer">The same table in JUDGES.md</a>}>
        <table className="req-table">
          <thead>
            <tr>
              <th scope="col">Requirement</th>
              <th scope="col">What we do</th>
              <th scope="col">One transaction</th>
              <th scope="col">
                <code>npm run judge</code>
              </th>
              <th scope="col">See it live</th>
            </tr>
          </thead>
          <tbody>
            {[...ORDERED, ...EXTRA_ROWS].map((r) => (
              <tr key={r.req}>
                <th scope="row" data-label="Requirement">{r.req}</th>
                <td data-label="What we do">{r.what}</td>
                <td data-label="One transaction">
                  {r.tx && <TxCell hash={r.tx.hash} label={r.tx.label} />}
                  {r.doc && (
                    <a className="req-doc" href={r.doc.href} target="_blank" rel="noreferrer">
                      {r.doc.label}
                    </a>
                  )}
                </td>
                <td data-label="npm run judge">
                  <code className="req-judge">{/^\d/.test(r.judge) ? `PASS  ${r.judge}` : r.judge}</code>
                </td>
                <td data-label="See it live">
                  <a href={r.live.href}>{r.live.label} →</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted req-foot">
          EVM transactions open in no public explorer: paste the <code>cast receipt</code> line (Foundry). Native ones open on
          the testnet REST. A second, separate STARK verifier in Python: <code>python3 tools/stark_verify.py --all</code> (
          <a href={`${REPO}/blob/main/tools/stark_verify.py`} target="_blank" rel="noreferrer">
            tools/stark_verify.py
          </a>
          ). Every claim with its transaction:{" "}
          <a href={`${REPO}/blob/main/PROOF.md`} target="_blank" rel="noreferrer">
            PROOF.md
          </a>
          ; the limits:{" "}
          <a href={`${REPO}/blob/main/LIMITS.md`} target="_blank" rel="noreferrer">
            LIMITS.md
          </a>
          ; the watchtower drill:{" "}
          <a href={evidenceUrl("fraud-drill-3.md")} target="_blank" rel="noreferrer">
            evidence/fraud-drill-3.md
          </a>
          .
        </p>
        <p className="muted req-foot">
          Limits, as <code>npm run judge</code> reads them from the chain:
        </p>
        <ul className="muted req-foot req-limits">
          {LIMIT_LINES.map((l) => (
            <li key={l.slice(0, 24)}>{l}</li>
          ))}
        </ul>
      </Section>
    </>
  );
}

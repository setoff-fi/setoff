import { REPO, evidenceUrl } from "../config.ts";
import { Section } from "../ui.tsx";

const PUBLIC_PRIVATE: [string, string][] = [
  ["That the operator posted sealed posts, with their sizes and times", "Who owes whom, the amounts and the memos"],
  ["Who the members of each epoch are, and their margin", "Which members dealt with each other"],
  ["The net payment plan and the settlement transfers", "Gross volume and the number of obligations per member"],
  ["Statements, co-signatures and watchtower attestations", ""],
];

const THREATS: { who: string; tries: string; stopped: string }[] = [
  {
    who: "Anyone reading the chain",
    tries: "Learn who dealt with whom, and for how much",
    stopped: "Obligations are sealed with ML-KEM-1024 to the epoch's members and relayed by the operator, so the poster is always the same account.",
  },
  {
    who: "A future quantum computer",
    tries: "Open old ciphertext, or forge a signature",
    stopped: "Encryption is ML-KEM-1024; obligations, statements, co-signatures and anchors are ML-DSA-87; ledger transfers are ML-DSA-44. No classical key protects anything.",
  },
  {
    who: "The operator",
    tries: "Publish a net plan that does not match the obligations",
    stopped: "Every member recomputes the statement from the sealed obligations before co-signing, and refuses otherwise. A wrong plan cannot be settled.",
  },
  {
    who: "The operator",
    tries: "Sign two different statements for one epoch",
    stopped: "The two signed statements are enough evidence: the ClearingCourt checks both with pqcVerify and gives the operator's bond to whoever reports it.",
  },
  {
    who: "A submitter",
    tries: "Post a batch with a wrong state root",
    stopped: "During the one-hour challenge window anyone can send a fraud proof; QoreChain re-executes the batch, rejects it and slashes the bond.",
  },
  {
    who: "A member",
    tries: "Co-sign and then not pay",
    stopped: "The creditor claims the debtor's margin in the ClearingCourt with the co-signed statement; the claim is cancelled only by the watchtower's signed payment attestation.",
  },
  {
    who: "A removed member",
    tries: "Keep reading after leaving",
    stopped: "Every membership change starts a new epoch with a fresh key that is only sealed to the current members.",
  },
];

const LIMITS = [
  "One operator orders and relays sealed posts. It can delay obligations, but it cannot forge them or change them unseen.",
  "Payment attestations come from one bonded watchtower; the court trusts its signature.",
  "Net payments and their amounts are public by design: only the gross activity is private.",
  "The chain re-executes the ledger, not the netting: the netting is checked by every member before it co-signs.",
];

export function Trust() {
  return (
    <>
      <header className="page-head">
        <h1>What is protected, and by whom</h1>
        <p className="lede">
          Setoff keeps the gross activity of a clearing group private and moves only net money, with every step signed
          by a post-quantum key. Here is what each party can and cannot see or do.
        </p>
      </header>

      <Section title="Public and private">
        <table className="split-table">
          <thead>
            <tr>
              <th scope="col">Anyone can see</th>
              <th scope="col">Only the epoch's members can see</th>
            </tr>
          </thead>
          <tbody>
            {PUBLIC_PRIVATE.map(([pub, priv]) => (
              <tr key={pub}>
                <td>{pub}</td>
                <td className="private">{priv}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Threats and what stops them">
        <ul className="threats">
          {THREATS.map((t) => (
            <li key={t.tries}>
              <p className="threat-who">{t.who}</p>
              <p className="threat-tries">{t.tries}</p>
              <p>{t.stopped}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Known limits">
        <ul className="limits">
          {LIMITS.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </Section>

      <Section title="Evidence on the testnet">
        <ul className="plain evidence">
          <li>
            <a href={evidenceUrl("setup.md")} target="_blank" rel="noreferrer">
              Setup of setoff-1
            </a>
            : keys registered, rollup created with a 10,000 QOR stake, submitters bonded.
          </li>
          <li>
            <a href={evidenceUrl("epoch-1.md")} target="_blank" rel="noreferrer">
              Epoch 1
            </a>
            : six sealed obligations netted to two payments, co-signed, settled in an anchored batch.
          </li>
          <li>
            <a href={`${REPO}/blob/main/docs/PROTOCOL.md`} target="_blank" rel="noreferrer">
              Protocol specification
            </a>
            : every byte the app, the scripts and the contract agree on.
          </li>
          <li>
            <a href={REPO} target="_blank" rel="noreferrer">
              Source code
            </a>
            , MIT licensed.
          </li>
        </ul>
      </Section>
    </>
  );
}

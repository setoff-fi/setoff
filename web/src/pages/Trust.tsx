import { REPO, evidenceUrl } from "../config.ts";
import { Section, TxLink } from "../ui.tsx";
import numbers from "../../../docs/numbers.json";
import { LIVE_HIDES_DEBTORS } from "../deployment.ts";

/** The first epoch whose proven obligations were all posted by their own debtors (docs:numbers, from the chain). */
const POSTED_SINCE = (numbers.chain as { posting?: { since?: number } }).posting?.since;

const PUBLIC_PRIVATE: [string, string][] = [
  [POSTED_SINCE !== undefined ? `Who posted each sealed obligation, its size and time (since epoch ${POSTED_SINCE} its own debtor; before, the operator)` : "That the operator posted sealed posts, with their sizes and times", "Who owes whom, the amounts and the memos"],
  ["Who the members of each epoch are, and their margin", "Which members dealt with each other"],
  ["The net payment plan and the settlement transfers", "Gross volume and the number of obligations per member"],
  ["Statements, co-signatures and watchtower attestations", ""],
];

const THREATS: { who: string; tries: string; stopped: string }[] = [
  {
    who: "Anyone reading the chain",
    tries: "Learn who dealt with whom, and for how much",
    stopped: POSTED_SINCE !== undefined
      ? `Obligations are sealed with ML-KEM-1024 to the epoch's members. Since epoch ${POSTED_SINCE} each debtor posts its own, so a post shows only that its poster owes in the epoch (${LIVE_HIDES_DEBTORS ? "the live netting proof's public inputs name no debtor" : "as the netting proof's public inputs do"}), never to whom or how much.`
      : "Obligations are sealed with ML-KEM-1024 to the epoch's members and relayed by the operator, so the poster is always the same account.",
  },
  {
    who: "A future quantum computer",
    tries: "Open old ciphertext, or forge a signature",
    stopped: "Encryption is ML-KEM-1024; obligations, statements, co-signatures and anchors are ML-DSA-87; ledger transfers are ML-DSA-44. Native transactions are hybrid (secp256k1 + ML-DSA); the one classical-only key is the EVM relayer's (secp256k1): it carries transactions and holds QOR in transit (margin top-ups, watcher bonds between the native transfer and the bond call), but cannot take margin or bond out of the court.",
  },
  {
    who: "The operator",
    tries: "Publish a net plan that does not match the obligations",
    stopped: "Every member recomputes the statement from the sealed obligations before co-signing, and refuses otherwise. A wrong plan cannot be settled.",
  },
  {
    who: "The operator",
    tries: "Sign two different statements for one epoch",
    stopped: "The two signed statements are enough evidence: the ClearingCourt checks both with pqcVerify and slashes the operator's bond: 10% to whoever reports it, 90% burned.",
  },
  {
    who: "A submitter",
    tries: "Post a batch with a wrong state root",
    stopped: "During the one-hour challenge window anyone can send a fraud proof; QoreChain re-executes the batch, rejects it and slashes the bond.",
  },
  {
    who: "A member",
    tries: "Co-sign and then not pay",
    stopped: "The creditor claims the debtor's margin in the ClearingCourt with the co-signed statement; the claim is cancelled only by signed payment attestations from a quorum of watchtowers.",
  },
  {
    who: "A removed member",
    tries: "Keep reading after leaving",
    stopped: "Every membership change starts a new epoch with a fresh key that is only sealed to the current members.",
  },
];

interface Drill {
  title: string;
  tried: string;
  stoppedBy: string;
  cost: string;
  tx?: string;
  evidence: string;
  pending?: string;
}

/** Attacks run on qorechain-diana, from evidence/*.md. */
const DRILLS: Drill[] = [
  {
    title: "Forged batch, drill 3",
    tried: "Our own rogue account, a second bonded submitter we run only for drills, posted batch 8 with a state root that moved Tessel Wallet's 43.5 QOR to itself, without Tessel Wallet's signature.",
    stoppedBy: "Our watchtower judged the batch from the mempool in 591 ms (from our sentinel's log) and its fraud proof was upheld in the next block (on chain): QoreChain re-executed the batch and rejected it.",
    cost: "1,000 QOR bond slashed: 500 burned, 500 paid to our watchtower.",
    tx: "770E3EC1695F8AEEFC41D0009EDA193CFC3DFC491F80E561EDF926A1FFE79D95",
    evidence: "fraud-drill-3.md",
  },
  {
    title: "Forged batches, drills 1 and 2",
    tried: "The same theft against batches 1 and 6 (25.5 and 36 QOR).",
    stoppedBy: "Fraud proofs upheld in the next block by other watchers on the network; our sentinel reached the same verdict within a second.",
    cost: "1,000 QOR bond slashed each time.",
    tx: "0207397CCA0CBB662E9875CC0856D9ECD4D78F0096C23DCCE602C4E45843C50D",
    evidence: "fraud-drill-1.md",
  },
  {
    title: "False statement",
    tried: "The operator published a net plan in which Corvid Remit owed Tessel Wallet 10 QOR instead of 5.",
    stoppedBy: "All three members recomputed the plan from the sealed obligations and refused to co-sign; the watchtower posted a signed alert.",
    cost: "Nothing settles on a plan nobody co-signed.",
    tx: "356B0918D2F68D0A333D1F5F979E56F09ED63D3C0FF79BEBC6D0C3F811041D39",
    evidence: "statement-drill.md",
  },
  {
    title: "Two statements for one epoch",
    tried: "The operator then signed the correct plan too, so two different statements exist for epoch 2.",
    stoppedBy: "The ClearingCourt checked both ML-DSA-87 signatures with pqcVerify and slashed the operator's bond.",
    cost: "The whole 300 QOR bond (court v2; v4 burns 90% and pays the reporter 10%).",
    tx: "0x276fc5cd3d9ee62858d519d14043f3c94bdc6b5e62c46363b59b5d82051ad1e3",
    evidence: "statement-drill.md",
  },
  {
    title: "A member that does not pay",
    tried: "Corvid Remit co-signed epoch 2's plan and never paid its 5 QOR.",
    stoppedBy: "Tessel Wallet claimed with the operator's statement and Corvid Remit's co-signature; after the dispute window the court paid it from Corvid Remit's margin.",
    cost: "5 QOR of Corvid Remit's margin.",
    tx: "0xb1af371d267605c4c7e7e0cff942c8486e126f1f59317615efd2cfeb0aeb2cf6",
    evidence: "court.md",
  },
  {
    title: "A claim on a debt that was paid",
    tried: "A claim against Halden Pay for a payment it had made.",
    stoppedBy: "The watchtower's ML-DSA-87 attestation that the transfer executed in a finalized batch cancelled the claim.",
    cost: "The claimant's gas; Halden Pay's margin untouched.",
    tx: "0x71c20380da0325eaa33ccba75e24e7ea012cf8357c6dc4a923713f3c9f346b29",
    evidence: "court.md",
  },
  {
    title: "A lying watchtower",
    tried: "One watchtower alone signs that Tessel Wallet paid epoch 5, which it did not.",
    stoppedBy: "Court v3 needs attestations from two distinct watchtowers: one signature cannot cancel the claim.",
    cost: "Nothing: the claim stands and is paid from Tessel Wallet's margin.",
    evidence: "court.md",
    pending: "Running on testnet now (epoch 5): the transactions are added when the dispute window closes.",
  },
  {
    title: "Forged and replayed margin withdrawals",
    tried: "A withdrawal of Halden Pay's margin signed with Tessel Wallet's ML-DSA-87 key, and Halden Pay's own request replayed.",
    stoppedBy: "The court checks the member's pinned key with pqcVerify and a nonce: BadMemberSignature and BadNonce.",
    cost: "Nothing moves; the relayer cannot move margin on its own.",
    evidence: "court.md",
  },
];

const LIMITS = [
  POSTED_SINCE !== undefined
    ? `One operator orders the inbox and reads every obligation (it computes the proof). Since epoch ${POSTED_SINCE} each debtor posts its own obligation and members co-sign only a statement that includes every obligation they sent or received: the operator can delay an epoch, not drop, forge or change an obligation unseen.`
    : "One operator orders and relays sealed posts. It can delay obligations, but it cannot forge them or change them unseen.",
  "Payment attestations need a quorum of two watchtowers in the court; two colluding watchtowers could still cancel a valid claim.",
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

      <Section title="Drills on the testnet" id="drills" aside={<span className="muted">Every attack we ran against Setoff on qorechain-diana, and what stopped it</span>}>
        <ul className="drills">
          {DRILLS.map((d) => (
            <li key={d.title} className="drill">
              <h3>{d.title}</h3>
              <dl>
                <dt>Tried</dt>
                <dd>{d.tried}</dd>
                <dt>Stopped by</dt>
                <dd>{d.stoppedBy}</dd>
                <dt>Cost to the attacker</dt>
                <dd>{d.cost}</dd>
                <dt>Transaction</dt>
                <dd>
                  {d.tx ? <TxLink hash={d.tx} /> : d.pending ? <span className="pending">In progress</span> : <span className="muted">Simulated with eth_call (no transaction)</span>}{" "}
                  <a href={evidenceUrl(d.evidence)} target="_blank" rel="noreferrer">
                    evidence
                  </a>
                </dd>
              </dl>
              {d.pending && <p className="pending">{d.pending}</p>}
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

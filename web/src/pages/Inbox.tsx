import { useState, type FormEvent } from "react";
import { decodeQledgerTx } from "@qorechain/rdk";
import { equalBytes, type EpochView, type SeenObligation } from "@setoff/core";
import { DEMO_READER } from "../demo-reader.ts";
import { seedBytes, useChain, type Reader } from "../data.tsx";
import { bytesLabel, relative, shortAddr } from "../format.ts";
import { entryKind } from "../model.ts";
import { Amount, Check, ErrorNote, Loading, SealedStrip, Section, TxLink, Who } from "../ui.tsx";
import type { ChainEntry } from "../chain.ts";

const ALERT_NAMES: Record<number, string> = {
  1: "the statement does not match the obligations",
  2: "two different statements for one epoch",
  3: "an epoch key was not delivered",
  4: "a wrong batch was challenged",
};

const STATUS_TEXT: Record<SeenObligation["status"], string> = {
  valid: "Signed by the debtor (ML-DSA-87)",
  "bad-signature": "Signature does not verify: ignored",
  "wrong-scope": "Wrong epoch or rollup: ignored",
  "not-members": "Not between members: ignored",
  "duplicate-seq": "Replayed obligation: ignored",
  self: "Debtor and creditor are the same: ignored",
  overflow: "Amount above the protocol cap: ignored",
};

function ReaderPicker() {
  const { reader, setReader } = useChain();
  const [address, setAddress] = useState("");
  const [seed, setSeed] = useState("");
  const [problem, setProblem] = useState<string>();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    try {
      seedBytes(seed);
      if (!/^qor1[0-9a-z]{38}$/.test(address.trim())) throw new Error("Enter the member's qor1 address (42 characters).");
      setProblem(undefined);
      setReader({ address: address.trim(), sealSeedHex: seed.trim(), label: shortAddr(address.trim()) });
      setSeed("");
    } catch (err) {
      setProblem((err as Error).message);
    }
  };

  if (reader) {
    return (
      <div className="reader on">
        <p>
          Reading as <Who address={reader.address} />. The seed stays in this tab's memory and is never sent anywhere.
        </p>
        <button type="button" onClick={() => setReader(undefined)}>
          Forget the key
        </button>
      </div>
    );
  }
  const demo = DEMO_READER;
  return (
    <div className="reader">
      {demo ? (
        <button type="button" className="button" onClick={() => setReader({ address: demo.address, sealSeedHex: demo.sealSeedHex, label: "Demo reader" })}>
          Read as the demo member
        </button>
      ) : (
        <p className="muted">The demo reader joins from epoch 2. Until then, open the member view with a member's own key.</p>
      )}
      <form onSubmit={submit} className="seed-form">
        <label>
          Member address
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="qor1…" autoComplete="off" spellCheck={false} />
        </label>
        <label>
          QoreSeal seed (32 bytes, hex)
          <input value={seed} onChange={(e) => setSeed(e.target.value)} type="password" autoComplete="off" spellCheck={false} />
        </label>
        <button type="submit">Open the member view</button>
        {problem && (
          <p className="field-error" role="alert">
            {problem}
          </p>
        )}
      </form>
    </div>
  );
}

function memberCell(e: ChainEntry, epochs: Map<bigint, EpochView> | undefined, readerAddress: string | undefined) {
  const kind = entryKind(e);
  if (!epochs) return <span className="muted">{kind === "sealed obligation" ? "Opens only with a member key" : "Public: nothing more to see"}</span>;
  for (const v of epochs.values()) {
    const o = v.obligations.find((x) => x.seq === e.seq);
    if (o) {
      const ob = o.obligation;
      return (
        <div className={`opened ${o.status === "valid" ? "" : "void"}`}>
          <p>
            <Who address={ob.debtor} /> owes <Who address={ob.creditor} /> <Amount uqor={ob.amount} />
          </p>
          {ob.memo && <p className="memo">“{ob.memo}”</p>}
          <Check ok={o.status === "valid"} yes={STATUS_TEXT.valid} no={STATUS_TEXT[o.status]} />
        </div>
      );
    }
    const s = v.statements.find((x) => x.seq === e.seq);
    if (s && v.expected) {
      const same = equalBytes(s.hash, v.expected.hash);
      return (
        <div className="opened">
          <p>Recomputed from {v.expected.statement.count} obligations I can read.</p>
          <Check ok={same} yes="Matches the operator's statement" no="Does not match: do not co-sign" />
        </div>
      );
    }
  }
  if (kind === "epoch key") return <span className="muted">An epoch key for one member; {readerAddress ? "this reader opens its own" : "only its addressee can open it"}</span>;
  if (kind === "sealed obligation") return <span className="muted">Not readable with this key (another epoch)</span>;
  return <span className="muted">Same as the public view</span>;
}

function chainCell(e: ChainEntry, epochs: Map<bigint, EpochView>) {
  const kind = entryKind(e);
  if (kind === "sealed obligation") {
    return (
      <div className="sealed">
        <SealedStrip size={e.size} />
        <span className="muted">Sealed obligation, {bytesLabel(e.size)}</span>
      </div>
    );
  }
  if (kind === "statement") {
    for (const v of epochs.values()) {
      const s = v.statements.find((x) => x.seq === e.seq);
      if (s) {
        return (
          <div>
            <p>
              Statement for epoch {String(s.statement.epoch)}: {s.statement.count} obligations, {s.statement.payments.length} payments
            </p>
            <ul className="plan">
              {s.statement.payments.map((p, i) => (
                <li key={i}>
                  <Who address={p.debtor} /> pays <Who address={p.creditor} /> <Amount uqor={p.amount} />
                </li>
              ))}
            </ul>
          </div>
        );
      }
    }
  }
  if (kind === "ledger transfer") {
    const tx = decodeQledgerTx(e.payload);
    return <p>Ledger transfer of {tx ? <Amount uqor={tx.amount} /> : "?"} between two qledger accounts</p>;
  }
  if (kind === "deposit") return <p>Deposit into a qledger account</p>;
  if (kind === "co-signature") return <p>Co-signature of the statement</p>;
  if (kind === "opening") return <p>Epoch opening, signed by the operator</p>;
  if (kind === "ledger withdrawal") return <p>Withdrawal from the ledger to an L1 address</p>;
  if (kind === "payment attestation") return <p>Watchtower attests a payment</p>;
  if (kind === "alert") {
    for (const v of epochs.values()) {
      const a = v.alerts.find((x) => x.seq === e.seq);
      if (a) return <p className="alert-line">Watchtower alert for epoch {String(a.alert.epoch)}: {ALERT_NAMES[a.alert.code] ?? `code ${a.alert.code}`}</p>;
    }
    return <p className="alert-line">Watchtower alert</p>;
  }
  if (kind === "epoch key") return <p className="muted">Epoch key envelope, ML-KEM-1024, {bytesLabel(e.size)}</p>;
  return <p className="muted">{kind}</p>;
}

/** The inbox range of the newest epoch this reader can open: from its opening to the next epoch's opening. */
export function latestReadableRange(member: { epochs: Map<bigint, EpochView> } | undefined): { epoch: bigint; from: bigint; to?: bigint } | undefined {
  if (!member) return undefined;
  const opened = [...member.epochs.values()].filter((v) => v.openingSeq !== undefined).sort((a, b) => (a.epoch < b.epoch ? -1 : 1));
  const readable = opened.filter((v) => v.readable);
  const last = readable[readable.length - 1];
  if (!last) return undefined;
  const next = opened.find((v) => v.epoch > last.epoch);
  return { epoch: last.epoch, from: last.openingSeq!, to: next?.openingSeq };
}

export function Inbox() {
  const { entries, outsider, member, memberError, reader, error, loading, refresh } = useChain();
  const [all, setAll] = useState(false);
  if (loading && !entries) return <Loading what="the inbox" />;
  if (!entries || !outsider) return <ErrorNote message={error ?? "Nothing to show yet."} onRetry={refresh} />;
  const readable = member && [...member.epochs.values()].some((v) => v.readable);
  // With a member key, open on the newest epoch that key reads (older epochs it was not a member of are noise).
  const range = reader && !all ? latestReadableRange(member) : undefined;
  const shown = range ? entries.filter((e) => e.seq >= range.from && (range.to === undefined || e.seq < range.to)) : entries;

  return (
    <>
      <header className="page-head">
        <h1>Two views of the same inbox</h1>
        <p className="lede">
          Every row is one entry of the setoff-1 inbox, read from the chain and checked against its accumulator. On the
          left, what anyone sees. On the right, the same bytes opened with a member's key.
        </p>
      </header>
      <ReaderPicker />
      {memberError && <ErrorNote message={`The member view could not be built: ${memberError}`} />}
      {reader && member && !readable && (
        <p className="note">This key does not open any epoch yet: it was not a member of the epochs on chain so far.</p>
      )}
      <Section
        title={range ? `Epoch ${String(range.epoch)}: ${shown.length} of ${entries.length} entries` : `${entries.length} entries`}
        aside={
          reader && member ? (
            <button type="button" className="ghost" onClick={() => setAll((a) => !a)}>
              {range ? "Show every entry" : "Only the newest epoch this key opens"}
            </button>
          ) : undefined
        }
      >
        <div className="views" role="table" aria-label="Inbox entries, public view and member view">
          <div className="views-head" role="row">
            <span role="columnheader">#</span>
            <span role="columnheader">What the chain sees</span>
            <span role="columnheader">What a member sees</span>
          </div>
          {shown.map((e) => (
            <div className="views-row" role="row" key={String(e.seq)}>
              <span className="seq" role="cell">{String(e.seq)}</span>
              <div role="cell" className="view-chain">
                {chainCell(e, outsider.epochs)}
                <p className="row-meta">
                  <Who address={e.poster} />, {relative(e.time)}, <TxLink hash={e.txHash} />
                </p>
              </div>
              <div role="cell" className="view-member">
                {memberCell(e, member?.epochs, reader?.address)}
              </div>
            </div>
          ))}
        </div>
      </Section>
    </>
  );
}

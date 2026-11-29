import { useState } from "react";
import { evidenceUrl } from "../config.ts";
import { useChain } from "../data.tsx";
import { pqcKey } from "../chain.ts";
import { PROVED_EPOCHS, fetchBundle, verifyInBrowser, type BrowserStarkVerdict } from "../stark.ts";
import { Check, ErrorNote, Hash, Loading, Section, TxLink } from "../ui.tsx";

type Row = { busy?: boolean; error?: string; verdict?: BrowserStarkVerdict; bytes?: number; cycles?: number; commitTx?: string };

function EpochProof({ epoch }: { epoch: number }) {
  const { outsider } = useChain();
  const [row, setRow] = useState<Row>({});
  const run = async () => {
    if (!outsider) return;
    setRow({ busy: true });
    try {
      const b = await fetchBundle(epoch);
      const verdict = await verifyInBrowser(b, outsider.epochs, pqcKey);
      setRow({ verdict, bytes: b.stats.receiptBytes, cycles: b.stats.totalCycles, commitTx: b.commitment?.tx });
    } catch (e) {
      setRow({ error: (e as Error).message });
    }
  };
  const v = row.verdict;
  return (
    <li className="batch">
      <div className="batch-row">
        <span className="batch-num">Epoch {epoch}</span>
        <span>Confidential: no published reader key</span>
        <button type="button" onClick={() => void run()} disabled={row.busy || !outsider}>
          {row.busy ? "Verifying…" : "Verify the STARK here"}
        </button>
      </div>
      {row.error && <span className="check bad">{row.error}</span>}
      {v && (
        <div className="onchain">
          <Check ok={v.stark} yes={`STARK valid in this browser (RISC Zero succinct receipt, WASM, ${v.verifyMs.toFixed(0)} ms)`} no={`STARK refused: ${v.starkError ?? ""}`} />
          {Object.entries(v.journal.checks).map(([k, ok]) => (
            <Check key={k} ok={ok} yes={k} no={`${k}: no`} />
          ))}
          <span className="muted">
            {v.commitment && (
              <>
                Binds the on-chain netting STARK's commitment <Hash value={v.commitment} /> to these obligations ·{" "}
              </>
            )}
            Guest image <Hash value={v.imageId} /> · receipt {row.bytes?.toLocaleString()} bytes · {row.cycles?.toLocaleString()} cycles
            {v.committed && row.commitTx && (
              <>
                {" "}· committed on chain by the operator (post kind 9) <TxLink hash={row.commitTx} />
              </>
            )}
          </span>
          <Check ok={v.valid} yes="This epoch's net plan is the netting of its obligations, each signed by its debtor" no="Not proven" />
        </div>
      )}
    </li>
  );
}

export function Proofs() {
  const { outsider, loading, error, refresh } = useChain();
  if (loading && !outsider) return <Loading what="the epochs" />;
  if (!outsider) return <ErrorNote message={error ?? "Nothing to show yet."} onRetry={refresh} />;
  return (
    <>
      <header className="page-head">
        <h1>Netting proofs</h1>
        <p className="lede">
          A confidential epoch's obligations are sealed to its members. A STARK, a hash-based proof that stays sound
          against quantum computers, shows anyone that the published net plan is exactly the netting of the epoch's
          obligations, each well formed and signed with ML-DSA-87 by its debtor, without revealing one of them. The
          verifier runs in this tab (RISC Zero, compiled to WebAssembly); the journal is then checked against the
          operator's signed statement and opening on chain and the parties' registered keys.
        </p>
        <p className="muted">
          Verified off chain: neither QoreChain nor the EVM lane checks the STARK; the chain holds the operator's signed
          commitment to the receipt. The proof does not show that the operator relayed every obligation it was given.{" "}
          <a href={evidenceUrl("stark-netting.md")} target="_blank" rel="noreferrer">
            Evidence and limits
          </a>
        </p>
      </header>
      <Section title={`${PROVED_EPOCHS.length} proved epochs`}>
        <ol className="batches">
          {PROVED_EPOCHS.map((e) => (
            <EpochProof key={e} epoch={e} />
          ))}
        </ol>
      </Section>
    </>
  );
}

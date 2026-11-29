// Everything before the live deployment, in one place: the earlier ClearingCourts (their claims, slashes and margins)
// and the earlier NettingVerifiers (their proofs, epoch 19's composition, the probes' refusals). The judge-facing pages
// show only the live court and its verifier (deployments `clearingCourt`); docs/HISTORY.md tells the same story in prose.
import { REPO } from "../config.ts";
import { EARLIER_DEPLOYED_COURTS, LIVE_COURT, LIVE_VERIFIER } from "../deployment.ts";
import { CourtHistory } from "./Court.tsx";
import { Proofs } from "./Proofs.tsx";

export function HistoryPage() {
  const oldest = EARLIER_DEPLOYED_COURTS.at(-1);
  return (
    <>
      <header className="page-head">
        <p className="kicker">History</p>
        <h1>The earlier courts and verifiers</h1>
        <p className="lede">
          Live today: court {LIVE_COURT.name} and {LIVE_VERIFIER?.name ?? "its verifier"} (the rest of the app shows only
          these). Before them, {EARLIER_DEPLOYED_COURTS.length} courts{oldest ? ` back to ${oldest.name}` : ""} and the
          verifiers they read settled the first epochs; each still answers on chain, and everything they hold is read back
          here. Why each one was replaced:{" "}
          <a href={`${REPO}/blob/main/docs/HISTORY.md`} target="_blank" rel="noreferrer">
            docs/HISTORY.md
          </a>
          .
        </p>
      </header>
      <Proofs scope="history" />
      <header className="page-head">
        <h2>The earlier ClearingCourts</h2>
      </header>
      <CourtHistory />
    </>
  );
}

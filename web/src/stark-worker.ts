// The netting STARK's checks off the page's thread: receives a ProofCase, posts each CheckEvent, then the outcome.
import { runChecks, type CheckEvent, type Outcome, type ProofCase } from "./stark-verify.ts";

export type WorkerMessage = { type: "event"; event: CheckEvent } | { type: "done"; outcome: Outcome } | { type: "error"; message: string };

self.onmessage = (e: MessageEvent<ProofCase>) => {
  const post = (m: WorkerMessage) => (self as unknown as Worker).postMessage(m);
  try {
    const outcome = runChecks(e.data, (event) => post({ type: "event", event }));
    post({ type: "done", outcome });
  } catch (err) {
    post({ type: "error", message: (err as Error).message });
  }
};

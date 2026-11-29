// The inbox replay off the page's thread: checking every ML-DSA-87 signature of the inbox takes seconds of CPU, which
// would freeze the page (and hold back every other page's first render). Keys are asked from the page, which reads them
// through the replay's own transport (recorded or live).
import type { InboxEntry } from "@setoff/core";
import { replayWith, type ReaderKey } from "./replayCtx.ts";

export type ToWorker =
  | { type: "replay"; id: number; entries: InboxEntry[]; operator: string; reader?: ReaderKey }
  | { type: "key"; req: number; key?: Uint8Array };
export type FromWorker =
  | { type: "key"; req: number; id: number; address: string }
  | { type: "done"; id: number; replay: unknown }
  | { type: "error"; id: number; message: string };

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
let nextReq = 0;
const waiting = new Map<number, (k: Uint8Array | undefined) => void>();

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === "key") {
    waiting.get(m.req)?.(m.key);
    waiting.delete(m.req);
    return;
  }
  const keys = new Map<string, Promise<Uint8Array | undefined>>();
  const pqcKey = (address: string) => {
    if (!keys.has(address)) {
      keys.set(address, new Promise((resolve) => {
        const req = ++nextReq;
        waiting.set(req, resolve);
        post({ type: "key", req, id: m.id, address });
      }));
    }
    return keys.get(address)!;
  };
  replayWith(m.entries, m.operator, m.reader, pqcKey)
    .then((replay) => post({ type: "done", id: m.id, replay }))
    .catch((err: unknown) => post({ type: "error", id: m.id, message: (err as Error).message }));
};

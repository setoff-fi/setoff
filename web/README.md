# Setoff web app

A static React app that reads the `setoff-1` rollup on `qorechain-diana` and runs the same replay code as the
members (`@setoff/core`), in the browser.

The masthead has five pages, the judge's path; the four-step judge tour runs on the last four. The live court and its
verifier (`deployments/qorechain-diana.json`, `clearingCourt`) are the only ones these pages show.

| Page | What it shows |
|---|---|
| Home | what Setoff is, the latest proof read from the chain, the one command |
| Proofs | the live verifier's proofs, re-verified in the browser step by step (one flipped byte caught), and its refusals |
| Court | the live ClearingCourt: bond, each trading member's margin, ML-DSA-87-signed withdrawals, claims, slashes |
| Network | every rollup on the testnet, its anchors re-checked, every fraud challenge |
| Verify it yourself | the six requirements and the STARK, one transaction and one `npm run judge` line each (the JUDGES.md table) |

Under "More" in the footer (old links keep working):

| Page | What it shows |
|---|---|
| Demo | one clearing cycle, replayed from the chain |
| The rollup right now | the latest epoch as anyone sees it, the rollup's state, and the epoch's path from opening to finality |
| Two views | every inbox entry side by side: what the chain shows, and what a member reads with its QoreSeal key |
| Epochs | openings, netting (obligations → payments), statements, co-signatures, watchtower attestations and alerts |
| Batches and receipts | batches and ML-DSA-87 anchors; verify a settlement receipt in the browser, then flip one byte and watch it fail |
| Threats, drills and limits | public vs. private, threats and what stops them, every drill, known limits |
| History | the earlier courts and verifiers: their proofs, epoch 19's composition, the probes' refusals, claims and margins |

## Data

The inbox is read from the chain's transaction index and checked against the rollup's inbox accumulator before
anything is shown. The public testnet REST sends no CORS headers, so every read goes through `src/net.ts`:

- `npm run dev` / `npm run preview`: Vite forwards `/rest` to `https://api-testnet.qore.host` (live, polled every
  20 seconds while the tab is visible).
- `VITE_REST=https://your-cors-proxy npm run build`: a live static build through any CORS-enabled proxy.
- `npm run build` without `VITE_REST`: a static build that reads `public/snapshot.json`, recorded from the chain by
  `npm run snapshot`. Receipt verification replays the recorded chain answers.

**One stamp, loaded lazily.** `npm run snapshot` records the proofs (`public/stark/chain/`), then the network
(`public/network.json`), then `public/snapshot.json`, then the outsider's replay (`public/replay.json`), and last writes
`public/summary.json` (`scripts/snapshot-summary.ts`, a few kB, no network): the stamp (snapshot.json's time and the
latest block it read), setoff-1's inbox, batch and anchor counts, the home page's proof strip, the AnchorRegistry's
view, and every setoff-1 batch re-executed from the recorded inbox with its state root compared with the chain's.
The masthead, the home page and the network page read only the summary, and every page shows the same "recorded at
<UTC>, block N"; `public/snapshot.json` (≈ 65 MB) is fetched only when a page reads a response from it. Before writing it, `npm run snapshot`
drops from every recorded transaction search the parts no page reads (the raw `txs` bytes, `logs`, `auth_info` and
`signatures`), which keeps it under GitHub's 100 MiB file limit.

**Recorded and live at once.** In a live build (dev, preview, a proxy), every page reads the recordings shipped with
it (`public/snapshot.json`, `public/stark/chain/index.json`, `public/network.json`) and the chain at the same time; a
recorded figure is shown only until the live one lands, and always labelled with its age: "Recorded 12 min ago,
reading live…", then "Live". The headline numbers (setoff-1's rollup, inbox, batches and anchors, the latest block)
are read first. Every live read goes through one queue in `src/net.ts`: at most two requests in any second, headline
reads first; a 429 pauses the queue (Retry-After, else an exponential back-off) and the request is sent again. The source is passed down each read (`Source` in `src/net.ts`), so a recorded pass never
mixes with a live one; a read the recording lacks just waits for the live pass.

The Court page reads the EVM JSON-RPC (`https://evm-testnet.qore.host`, no CORS either) the same way: dev and preview
forward `/evm`, `VITE_EVM` points a live build at a CORS-enabled proxy, and the snapshot records each call by method
and params.

The Network page watches the whole testnet: every rollup the RDK module lists (any VM), its latest batch, its anchors
(the newest three of each checked by an `eth_call` of `AnchorProbe`'s creation code against the real `pqcVerify`
precompile, at most two calls a second with back-off, verdicts cached), every fraud challenge ever sent (upheld from
`rdk_fraud_upheld` events, refused from the failed transactions of every known challenger) and the fleet watcher's
verdicts from `evidence/fleet-audit.md` and `evidence/fleet-races.md` when present. `npm run snapshot:network` records
it into `public/network.json`: the static build shows that recording, and a live read starts from it (its refused
challenges kept, only later blocks scanned, its anchor verdicts reused).

## Member view

The member view needs a member's address and QoreSeal seed (32 bytes, hex). The seed stays in the tab's memory.
`src/demo-reader.ts` can publish one testnet member on purpose so anyone can open the member view.

## Commands

```bash
npm run dev        # http://localhost:5199
npm test           # vitest
npm run snapshot   # refresh the proofs, network.json, snapshot.json, replay.json, then summary.json
npm run build      # web/dist (set SETOFF_BASE=/sub/path/ for a sub-path)
```

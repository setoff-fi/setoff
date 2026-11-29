# Run your own Setoff watchtower

A watchtower re-executes the `setoff-1` rollup from the public chain and says, for each batch, whether the operator
told the truth. Yours signs that verdict with your own post-quantum key (ML-DSA-87) and puts it on chain with a bond.
If a batch is wrong, it challenges it with a fraud proof. The key is made on your machine and never leaves it. The
Setoff team never sees it and does not need it.

This is QoreChain **testnet** (`qorechain-diana`). Test QOR has no value.

You need macOS or Linux, Node.js 22 and git. No Docker, no account with us.

## Ten steps

1. **Get the code.**
   ```bash
   git clone https://github.com/setoff-fi/setoff && cd setoff && npm ci && cd ops
   ```
2. **Create your key.** Pick a short name for your watchtower (lowercase, e.g. `alice`):
   ```bash
   npm run join -- --name alice
   ```
   It prints 24 words **once**. Write them down. They are saved only in `~/.config/setoff-watch/alice.mnemonic`
   (readable by you only). Never send them to anyone, including us.
3. **Note your address.** The same command prints `qor1…` (and its `0x…` form, the same account). It now has
   0 QOR, so the command stops and tells you how to get some.
4. **Get about 60 test QOR** for that `qor1…` address: from the QoreChain testnet faucet,
   <https://dashboard.qorechain.io/faucet> (you sign in; guide: <https://docs.qorechain.io/dashboard/faucet>), or
   ask the Setoff team for 60 test QOR and send them **the address only**. 13 QOR is the minimum (10 bond + fees).
5. **Start it.** Run the same command again:
   ```bash
   npm run join -- --name alice
   ```
   It registers your ML-DSA-87 key on QoreChain (with a proof that you hold it), opens your own EVM window limited to
   the WatchtowerBond contract, bonds 10 QOR from your balance (`--bond 20` for more), then keeps watching.
6. **Leave it running.** Each round (every 5 minutes) it re-executes the rollup from the chain and attests the newest
   batches. Every new block is checked too: a wrong batch is challenged with your key at once. To keep it running
   after you close the terminal:
   ```bash
   nohup npm run join -- --name alice > ~/setoff-watch-alice.log 2>&1 &
   ```
   Add `--fleet` to also watch every other qledger-v1 rollup on the chain.
7. **Check what it did.**
   ```bash
   npm run join -- --name alice --status
   ```
   It shows your bond, every attestation (and that you sent it yourself), your challenges, and whether your
   address is in our deployments file (it should not be).
8. **See every watchtower.** `npm run join -- --list` shows every bonded watcher and which ones the team declares
   as its own.
9. **Tell us, if you like.** Send the team your `0x…` address (never the words). We will add it to the README as
   an outside watchtower after checking it on chain, in the way step 7 shows.
10. **Stop.** Ctrl-C, or `kill` the background job. Your bond stays on chain; to watch again, run step 5 again.

## What can go wrong

- **Your bond can be slashed** if your key signs two different verdicts for the same batch. The tool never does
  this; it keeps the verdicts it signed in `~/.config/setoff-watch/alice.journal.jsonl`. Do not run the same name
  on two machines at once, and do not delete the journal while it runs.
- **Saying "wrong" can be slashed** if the rollup creator (our operator) signed an anchor for a wrong root
  ([LIMITS §19 (b)](LIMITS.md)). We list this as a limit of the contract.
- **Getting the bond back** (unbonding, then a 3-day wait) is not in this tool yet; it is tested in the contract's
  test suite only ([LIMITS §19 (d)](LIMITS.md)).
- **Another watcher may challenge first.** Others on the network watch the mempool and are often faster. Yours
  judges each batch the moment its block arrives and logs it as wrong. If another challenge has already won, it
  sends nothing, because the chain would refuse a late challenge and still charge the fee. That is fine: the wrong
  batch was still caught.

## What it sends, all signed by your keys

| What | Where | Signed by |
|---|---|---|
| ML-DSA-87 key registration, proof of possession | QoreChain (native) | your secp256k1 key |
| EVM window, limited to WatchtowerBond | QoreChain (native) | your secp256k1 + ML-DSA-87 keys |
| `bond(you)` with your QOR | WatchtowerBond (EVM) | you (the sender is your address) |
| `attest(...)` per batch | WatchtowerBond (EVM) | your ML-DSA-87 key (checked on chain), sent by you |
| `MsgChallengeBatch` with a fraud proof | QoreChain RDK (native) | your secp256k1 + ML-DSA-87 keys |

Why an EVM window: on QoreChain an EVM transaction is accepted only from an account that has a registered ML-DSA key
and has opened a window with it (a limited number of blocks, transactions and QOR). Yours is opened by your key and
reaches one contract only. The team relayer is never involved. Code: [`ops/src/join.ts`](ops/src/join.ts).

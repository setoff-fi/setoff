# History (appendix)

What came before the current deployment. Nothing here is needed to judge Setoff today: the active contracts are
ClearingCourt v6 and `NettingVerifier` ([README](../README.md), [JUDGES](../JUDGES.md)). Every record stays on chain and
is linked from its evidence file; `npm run proof:check` still re-reads the claims that cite it ([PROOF.md](../PROOF.md)).

## Courts v2 to v5

Each court is a separate contract; a newer one never migrated state from an older one. Details and every transaction:
[`evidence/court.md`](../evidence/court.md).

| Court | Address | Epochs | What it added, or why it was replaced |
|---|---|---|---|
| v1 (never funded) | `0x00aeb54b291ff49d92b920b798f7513521a8d847` | — | 600 s dispute window, shorter than the rollup's challenge window; retired |
| v2 | `0xa0d02549…6366` | 1–2 | margins, claims, member-signed withdrawals, the first equivocation slash (claim C23); one watchtower trusted |
| v3 | `0x1b7aad76…6bc1` | 3–12 (v3, v4) | two watchtowers, quorum 2; epoch 5: a transfer that never executed is not a payment |
| v4 | `0xCed7212d…a5Ab` | 3–12 (v3, v4) | after the red-team round: keys pinned with `pqcKeyStatus`, co-signatures name the court, claim deadline, slash burns 90%; the [red team](../evidence/redteam.md)'s 25 attacks were replayed against it |
| v5 | `0x9f4ab698…d535` | 13–24 | `firstEpoch` (old statements refused, `EpochBeforeCourt`), one slash per epoch (`AlreadySlashed`), per-payment locks, three watchtowers with quorum 2 (`watchtower`, `watchtower-2`, [`watchtower-3`](../evidence/watchtower-3.md)); epoch 17's equivocation slashed (claim C54, `0xb56ccb2e…efa6`) |
| v6 (active) | `0x0c5cd829…8e26` | from 25 | `lock`/`claim` require `NettingVerifier.proven` |

## NettingGate (in front of court v5, retired)

Before court v6 read the proof itself, `NettingGate` (`0x546c46b64acec2e8f7b3b4f29ed5e4109f8d0a3b`) sat in front of
court v5 and locked margin only for a netting-proven statement (claim C61,
[`evidence/stark-onchain.md`](../evidence/stark-onchain.md)):

| Step | Transaction | Result |
|---|---|---|
| `NettingGate.lock`, proven epoch 19 | `0x1275d57fc4632ebe2e4e8f1db8f91633adb32b893f4c8e86392bbf84b1eada2e` | court v5 margin locked |
| `NettingGate.lock`, unproven epoch 18 | `0x5e049813b2b6cc86266be50e759681f380c10894b4961307c38298928484cac3` | reverted `NettingNotProven` |

The first tamper run on epoch 19 (`0x140d3051…3de1`) was sent after the honest proof and stopped at `AlreadyProven`, so
it shows nothing about the STARK; the tamper evidence is the later `ProofProbe` run on epoch 24 (`0x66e9ddf6…1b4a`,
claim C65). See the note in [`evidence/stark-onchain.md`](../evidence/stark-onchain.md).

## Earlier drills

| Drill | What happened | Evidence |
|---|---|---|
| Fraud drill 1 | a forged batch rejected in the next block, bond slashed; an outside watcher challenged first | [`fraud-drill-1.md`](../evidence/fraud-drill-1.md) |
| Fraud drill 2 | forged batch 6 (36 QOR) rejected; our sentinel's verdict in 614 ms, an outside watcher challenged first | [`fraud-drill-2.md`](../evidence/fraud-drill-2.md) |
| Fraud drill 3 (current) | our watchtower's challenge upheld, 500 QOR reward | [`fraud-drill-3.md`](../evidence/fraud-drill-3.md) |
| Statement drill | a false statement refused by every member, signed alerts; epoch 2's equivocation slashed on v2 | [`statement-drill.md`](../evidence/statement-drill.md) |
| First epochs | epoch 1 end to end, epoch 4 in one command | [`epoch-1.md`](../evidence/epoch-1.md), [`epoch-4-demo.md`](../evidence/epoch-4-demo.md) |
| PQC precompile probe | `pqcVerify` / `pqcKeyStatus` probed before the court was written | [`pqc-precompile-probe.md`](../evidence/pqc-precompile-probe.md) |

## Protocol changes along the way

- Epoch 12: a manual test run of the live demo; the daemon has run every 30 minutes since 28 Nov 20:20 UTC.
- Epoch 14: sealed posts padded to one size ([confidential epochs](../evidence/confidential-epoch.md)).
- Epoch 19: epoch keys sealed in hybrid ML-KEM-1024 + X25519.
- 28 Nov 19:50 UTC: every daemon cycle makes two withdrawals per batch, each executed by its member
  ([withdrawal](../evidence/withdrawal.md)).

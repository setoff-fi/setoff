# Failover drill: the rollup keeps moving without its operator (28 Nov 2026)

`setoff-1` is a based `qledger-v1` rollup: anyone may post to the inbox, and any account holding a submitter bond may
submit batches. `npm run failover` shows that batch submission (and so withdrawals and transfers already posted) does not depend on the
operator's liveness. Clearing a new epoch does: only the operator opens it, holds its key, signs its statement and
proves its netting ([`LIMITS.md`](../LIMITS.md) §9).

| Step | Transaction |
|---|---|
| A standby submitter `qor166qka3q5k49cvmhmk5vvy4yw28zta5f7kaax0a` is funded (1,150 QOR) | `4448D6208907A2B54D05A44098582E2705B37F992504ACB5117B332C41F21788` |
| It registers its own ML-DSA-87 key and bonds 1,000 QOR on `setoff-1` | `6602B425B0CC2720D6E2F9A40A9CC05B0B79E4E7FC80203B52A03A03E6B1DC45` |
| *The operator is down from here.* member-b (Corvid Remit) posts a 1.5 QOR withdrawal to L1 | `1C6702E5185656107E10C161B9DC396E08C29D46AB7442DEF1E437F46C8CFF80` |
| **The standby submits batch 15** (6 pending entries, including the withdrawal) | `5302DF0865055FF3E8A35EE4307561735506634A4CD8142EC6C226F4ECF8464B` |
| The withdrawal is paid on L1 after the challenge window | recorded by the operations daemon in [`operations.jsonl`](operations.jsonl) |

The standby's batch is settled and fraud-provable like any other: both watchtowers re-execute it. It is **not anchored**:
the RDK accepts an anchor only with the rollup creator's ML-DSA-87 signature, which a standby, by design, does not hold.
Its settlement receipt therefore does not exist until the operator's next anchored batch covers a later state. We
record this in [`LIMITS.md`](../LIMITS.md) and propose an anchor-delegation option to the RDK.

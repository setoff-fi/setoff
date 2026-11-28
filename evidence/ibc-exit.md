# The cross-border leg: out of QoreChain over IBC

Corvid Remit (member-b, the remittance operator in the demo) sends QOR it withdrew from `setoff-1` to its own address on
Osmosis testnet (same key, `osmo` prefix) over ICS-20, through QoreChain's `channel-1` (counterparty `channel-11870` on
`osmo-test-5`) and the testnet relayer. `ops/src/ibc-exit.ts` checks the channel and client first (open on both sides,
client not frozen), sends, then reads the balance on Osmosis until it is credited.

| Step | Evidence |
|---|---|
| `MsgTransfer` of 1 QOR by member-b (`qor1jud6h285…utpue`), hybrid-signed | `BDEBCF251DAAC169A3CDCB32547C96D500B0EC7398DD6225C8BC63C01D2F0D2F` |
| Credited on `osmo-test-5` to `osmo1jud6h285leqqpy282c5l7su96xrcveuusv0jlf` as `ibc/70F00E86…953F`, about 15 s later | Osmosis LCD `/cosmos/bank/v1beta1/balances/osmo1jud6h285…/by_denom` |

```
19:52:13 channel-1 → osmo-test-5 channel-11870: STATE_OPEN here, STATE_OPEN there
19:52:17 member-b sent 1 QOR over channel-1 to osmo1jud6h285leqqpy282c5l7su96xrcveuusv0jlf: BDEBCF25…0D2F
19:52:32 credited on osmo-test-5: osmo1jud6h285leqqpy282c5l7su96xrcveuusv0jlf holds 1 ibc/70F00E86… (+1)
```

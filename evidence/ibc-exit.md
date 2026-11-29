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

## A second exit: member-d, with QOR it withdrew from batch 74 (29 Nov 2026)

member-d (its own seed) withdrew 2.75 QOR from `setoff-1` in batch 74 ([withdrawal.md](withdrawal.md)) and sent 1 QOR of it
out the same way, through `channel-1`, to `osmo13w7z56ch37yple7qjmvxvcllapeu9xz568zpj3`:

| Step | Evidence |
|---|---|
| `MsgTransfer` of 1 QOR by member-d (`qor13w7z56ch…xhxj3p`), height 10,982,808, `send_packet` on `channel-1` → `channel-11870` | `FD7E260C798383E21C0453DDF845D2D5F95C5B2DA5DA93D7600E85D709E6A9DE` |
| Credited on `osmo-test-5`: the receiver holds 1,000,000 `ibc/70F00E86F81739A7D73DD38FB62C3654CDC27A4B4236EB4772A3845A13CE953F` | Osmosis LCD `/cosmos/bank/v1beta1/balances/osmo13w7z56ch37yple7qjmvxvcllapeu9xz568zpj3` |

```
18:04:34 channel-1 → osmo-test-5 channel-11870: STATE_OPEN here, STATE_OPEN there
18:04:38 member-d sent 1 QOR over channel-1 to osmo13w7z56ch37yple7qjmvxvcllapeu9xz568zpj3: FD7E260C…A9DE
18:04:53 credited on osmo-test-5: osmo13w7z56ch37yple7qjmvxvcllapeu9xz568zpj3 holds 1 ibc/70F00E86… (+1)
```

QoreChain's REST `/ibc/core/channel/v1/channels` lists ten `transfer` channels, all `STATE_OPEN` (`channel-0` to
`channel-9`); `channel-1` is the one whose counterparty, `channel-11870` on `osmo-test-5`, the script checks open on
Osmosis's own LCD, with a client that is not frozen. `npm run judge` lists every IBC exit from any address of
`deployments/qorechain-diana.json` (members, their earlier shared-seed addresses, watchtowers and the other roles; each
searched by `ibc_transfer.sender`): <!-- n:ibc.exits -->two so far (`BDEBCF25…` from membersSharedSeed.member-b, `FD7E260C…` from members.member-d)<!-- /n -->.

# Epoch 1 on setoff-1 (qorechain-diana, 28 Nov 2026)

Driven with `npm run epoch -- <command>` in `ops/`.

## Opening and epoch keys

| Step | Transaction |
|---|---|
| `EPOCH_OPEN 1` (ML-DSA-87 signed by the operator; members a, b, c and the watchtower) | `AE0574A622ABF41C22BFE6F56A0E9984EEE2C5ED8E86B3C51FE9978946DAA160` |
| `EPOCH_KEY 1` → member-a (ML-KEM-1024 envelope, 1,766 B) | `F4D1CEAF15C4CDBB62B4D54BBF4272947CF0ABD9B1672ACD17D9E1188AB514B9` |
| `EPOCH_KEY 1` → member-b | `76118E5BFBB2FE9CC85C7E97671D7EA87BE01B4FA1E283344D5D6E46979572FF` |
| `EPOCH_KEY 1` → member-c | `639AB8310EFBD8319BDF3C53C0A19900E61BBDC4B3186BE9D6E5F8B29C2CF994` |
| `EPOCH_KEY 1` → watchtower | `93309832AD325D572C6801C4291B749877D17CD6D7D5904388BD55BA741F7281` |

## Six sealed obligations, relayed by the operator

The chain shows six posts of ~4.8 KB from the operator. Only the epoch's members can read them.

| Inbox | What a member reads | Transaction |
|---|---|---|
| 6 | a owes b 12.5 QOR, "FX swap EUR/QOR" | `3EEB1806A79CAC972644AB194E956D083BB980BBB43235A62D27BCEF1DABB5C3` |
| 7 | b owes c 8 QOR, "Repo interest" | `7EBE99C80C7E0E05F5F59217BF673560889EAE80BCC55AF171B9364957810BE3` |
| 8 | c owes a 5 QOR, "Margin call" | `CAFF4B896F09C6B06D7F2C0E3DA1B26A0BA46EFA1A3D1A81787E670250E5B3E1` |
| 9 | a owes c 3.25 QOR, "Invoice 1187" | `4AF4BBE2A84DF070FC19DBD8143A084F094C17092FC771ABC22DC9811AB24F72` |
| 10 | b owes a 4 QOR, "Fee rebate" | `3416172F46D41215B6B5677FE60A59751E1639E2C71735891AD1F77DD18455DA` |
| 11 | c owes b 6.75 QOR, "Bond coupon" | `62F5835DDFA7C2572EAF7827567BFAB53F600DEDAB4EED167145EF8A356A9EA1` |

`npm run epoch -- status member-b` decrypts and verifies all six (each signed ML-DSA-87 by its debtor);
`npm run epoch -- status` (no key) sees six sealed posts it cannot open: their number, sizes and times, not their
contents.

## Deposits, statement, co-signatures

| Step | Transaction |
|---|---|
| member-a deposits 25 QOR to its qledger account | `E969605C780C59C7DEDFF1483BE358DAD4FBF739131EBD17BB8B13A8F7377677` |
| member-b deposits 25 QOR | `661BE01F9B73EC1B3FC6DA6D0C3F296B4A06C26A77B6588D8ADB977030B4916C` |
| member-c deposits 25 QOR | `F31D2EFCDA02EED3AB55EEC61B049F30BD4A43305E0F9AC2DFB83C73AEA9BF7C` |
| `STATEMENT 1`: 6 obligations (39.5 QOR gross) → 2 payments (7.25 QOR): c→b 0.5, a→b 6.75 | `15E2364E47ADB619A903C9AB565D4DABEF687EB0D7E4BA8E73DCEFC4B83F73D2` |
| member-a co-signs after recomputing the statement | `CE13E2AE790EA7DCEA290E712EF55736D87F8E11A88044DE5224364BE91DF96D` |
| member-b co-signs | `8EA34F60A7489D43C4D8ABA4356FA6464990D3A3560E8C79C18E4FC947ABBC34` |
| member-c co-signs | `FB1F7902C00F3D84ECB5FFD70411625D0ABF3A2229D0F187FBF3569AB16A1123` |

## Settlement on the ledger

| Step | Transaction |
|---|---|
| member-a: qledger transfer 6.75 QOR to member-b (ML-DSA-44) | `D38CED72FD423212AA517F0BD6D67C13886CA83478BD553EEBD2B822D8E48680` |
| member-c: qledger transfer 0.5 QOR to member-b | `E7AC7FC4FABCF195F107A258B61C883D1CC6EE58F30D646686C314638563C2CA` |
| Batch 0 (20 entries), anchored with the operator's ML-DSA-87 key | `561B7C12B59A944966231F5F7ADA6E7BD0A8F50A7913430F49290345AFEF51C6` |

Ledger after batch 0: a 18.25, b 32.25, c 24.5 QOR.

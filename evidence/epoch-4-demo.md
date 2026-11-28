# Epoch 4: `npm run demo` (28 Nov 2026)

One command, about 90 seconds on testnet: open, epoch keys, five sealed obligations, statement, three co-signatures, net transfers, anchored batch.

```
15:53:38 ── operator opens the epoch and seals its key to each member (ML-KEM-1024)
15:53:43 operator posted EPOCH_OPEN 4 (4948 B) 8CB4A8EC62040610E5FAAA05AA187A32109DCE38B328AFB9CE8F183A22EFA846
15:53:47 operator posted EPOCH_KEY 4 → member-a (1766 B) 6A4F5292F0F74EB934BE4DF2EE674055795CE9BF7D9FCB8A0F53FA92C36F037F
15:53:50 operator posted EPOCH_KEY 4 → member-b (1766 B) 544907B4D1DD343F3A7862D6D73E5B687EC5E70CDE55C32978C944FEB33823D4
15:53:53 operator posted EPOCH_KEY 4 → member-c (1766 B) 6EE1FED2980309FCE8890A4B8DCFC9011628F0B23A908B41537A1161E22ACC75
15:53:56 operator posted EPOCH_KEY 4 → watchtower (1766 B) DDB0CE0FBF782DEE7BF8B07ACF5974D6A4EB60F2B3475ADD87B5E7B0D83A9E63
15:53:59 operator posted EPOCH_KEY 4 → observer (1766 B) B6C7CE1637A1F84E9A0A5EECC7B974ECE455D975F405C8B2F1F27A439668EA57
15:53:59 ── member-a signs an obligation to member-b (ML-DSA-87); the operator relays it sealed
15:54:05 operator posted SEALED obligation (member-a owes member-b) (4850 B) 49D9D1C7F6EFD7DCD579EC515CBCB31A002EA4D63AE320EA6CD0D6D943127E1E
15:54:05 ── member-b signs an obligation to member-c (ML-DSA-87); the operator relays it sealed
15:54:11 operator posted SEALED obligation (member-b owes member-c) (4848 B) 1DDDFF831183017100F47C04DEE95A9E03C431FE853117AB576D4471AF9FB9F7
15:54:11 ── member-c signs an obligation to member-a (ML-DSA-87); the operator relays it sealed
15:54:17 operator posted SEALED obligation (member-c owes member-a) (4849 B) 335881ADAAC43BE239AF4C1CFE77B798F7A01136E01FA6479DB6D817826D4B02
15:54:17 ── member-b signs an obligation to member-a (ML-DSA-87); the operator relays it sealed
15:54:23 operator posted SEALED obligation (member-b owes member-a) (4841 B) AA34812D2A3105A98E594BE5C6B869DC1B2368001522725E83B712A02AFE629F
15:54:23 ── member-a signs an obligation to member-c (ML-DSA-87); the operator relays it sealed
15:54:29 operator posted SEALED obligation (member-a owes member-c) (4847 B) 3CD71CD48E20A3C752DD323C28670A1F64AAD381ABC67068953FA8818E94AECF
15:54:29 ── operator publishes the net payment plan
15:54:34 operator posted STATEMENT 4 (4820 B) 5C347A905DF9901898AD892BCFA779027D4A490286FC3079F6BFA1C8DB4718CC
15:54:34 epoch 4: 5 obligations → 2 payments [ 'qor1hzlg85→qor1rega5k 6.5', 'qor1hzlg85→qor1jud6h2 0.25' ]
15:54:34 ── member-a recomputes the plan from the sealed obligations and co-signs
15:54:40 member-a posted COSIGN 4 (7e54f78ebac8…) (4684 B) BA9B60F306FAC95591D9930FD2A3BB812074F97BABDAADC1057027CC913395CF
15:54:40 ── member-b recomputes the plan from the sealed obligations and co-signs
15:54:45 member-b posted COSIGN 4 (7e54f78ebac8…) (4684 B) BBB2A6E156923017EEAEEF162A99E7790E23043691679A183BC635D5572C20B2
15:54:45 ── member-c recomputes the plan from the sealed obligations and co-signs
15:54:51 member-c posted COSIGN 4 (7e54f78ebac8…) (4684 B) 342164F7B6BBE0A0602E1B8A87C492957310070CF7423513799166D1E9667B45
15:54:52 ── member-a pays its net on the ledger (qledger-v1 transfer, ML-DSA-44)
15:54:58 member-a posted qledger transfer #0: 6.5 QOR to qor1rega5kee… (3783 B) E1E244610DAE94E1E3C037AA2331229258485E1E273CCC829D27EB1DDEBF53EF
15:55:01 member-a posted qledger transfer #1: 0.25 QOR to qor1jud6h285… (3783 B) 0178839CA7BF0CB6F6E5AFC32BA2F9B7D84C20BB5BEE32947AF943B80A4E5D89
15:55:01 ── operator submits the batch, anchored with ML-DSA-87
15:55:07 batch 7 submitted (17 entries, withdrawals 0) FA87DA1F170C172C32A3B5D991208AEE1C226BBF32629ED5724F5224AF31413E
15:55:07 epoch 4: 5 obligations, 48.75 QOR gross → 2 payments, 6.75 QOR on the ledger
15:55:08 an outsider replaying the same inbox sees 5 sealed posts and 0 readable obligations
```

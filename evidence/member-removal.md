# Epoch 3: a member is removed (28 Nov 2026)

`MEMBERS=member-a,member-b npm run epoch -- open 3600` opens epoch 3 without member-c. A fresh random epoch key is
sealed (ML-KEM-1024) to member-a, member-b, the watchtower and the observer only.

| Step | Transaction |
|---|---|
| `EPOCH_OPEN 3` (a, b; watchtower and observer) | `D38DDDE81EBDB78BC170D16DCA9AA4278FD805908CAD8A8E0769E2D50F519CB6` |
| Epoch key → member-a | `811A89C7F17D588F374CBB3D9CF312DC8369F87E249AD0C5B7BE436F50C4B5C8` |
| Epoch key → member-b | `2E7F3239AF9FADF0560DE6A2C6E2C7763FBEE8259CD9816A3D3F8B59ACDC23BC` |
| Epoch key → watchtower | `7CCA08F724886633339AF8485C936635A9645DA76907D492764EE9E1DECCE00C` |
| Epoch key → observer | `7BD696D8A82D533E66CFC8216B28421987DEC33247FC529862349AA9B813AA4A` |
| Sealed: b owes a 3 QOR "Treasury sweep" | `D25187F4E105DCA1693F3B4693859800DFBAC41E80EB3D3E97B57D0905FFBF97` |
| Sealed: a owes b 1.2 QOR "Custody fee" | `416BCDC64EFA7D8A53192B4BEDDDA2E275566B07A4689F23D50E238DF39BADDF` |
| member-a co-signs the statement (b → a 1.8 QOR) | `2B2EC51798C9E06A2DB9F126E280A44BE202F22C8CE3F7877CBC4939E5F77A23` |
| member-b co-signs | `B11554C0AC5532B416DEB980DF4572717476DCD510E280676BA84E2816D2E358` |
| member-b pays 1.8 QOR (qledger transfer) | `93CEFAF21F2445539747A734608128D30DBF9D6DAD7578CB4AD501DC227E0243` |
| Batch 4 (11 entries) | `18AA70F016CB9A71CFB71339AEDB856F43A10E2186DC549B8995CFDD3100603D` |

What each one sees, replaying the same public inbox:

```
$ npm run epoch -- status member-c          # removed
epoch 1: members 4, readable true, sealed 6
epoch 2: members 5, readable true, sealed 4
epoch 3: members 4, readable false, sealed 2

$ npm run epoch -- status member-a
epoch 3: members 4, readable true, sealed 2
  #46 valid qor1jud6h285 → qor1hzlg85ct 3 "Treasury sweep"
  #47 valid qor1hzlg85ct → qor1jud6h285 1.2 "Custody fee"
```

member-c keeps the epochs it belonged to and cannot open the one it was removed from.

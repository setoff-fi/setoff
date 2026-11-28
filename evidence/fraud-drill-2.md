# Fraud drill 2: the sentinel against the network's watchers (28 Nov 2026)

The Setoff sentinel (`npm run sentinel`) subscribes to `MsgSubmitBatch` over the consensus websocket, keeps the
inbox in memory, re-executes a new batch as soon as its block commits and, if it is wrong, sends the fraud proof with a
fixed fee (no simulation round-trip).

| Step | Height | Transaction |
|---|---|---|
| Honest batch 5 (a 2 QOR deposit): the sentinel re-executes it and finds it honest **549 ms** after the event | 10,917,485 | `E49743C813E56BF758EFEE309D5067F421E03D6ECF37A0230DA95A2A16A19E31` |
| member-a posts a 1 QOR transfer to member-c | | `B7BBA7A480A93224075C3567F5DE66E4246AF6F0E2439CEC02EB6A67517522C4` |
| The rogue (re-bonded 1,000 QOR) submits batch 6 with a forged root that moves member-c's 36 QOR to itself | 10,917,502 | `8BAD2C2E1B6215129B1EF7FA855596D2B0FBDA57A8EEAB4A29D81F407C622E5E` |
| The sentinel finds batch 6 wrong and sends its challenge **614 ms** after the event | | refused: the batch was already rejected |
| Upheld challenge by `qor1v5npuskzymj2xsjk7hc5ft3w5c7mtwhyzv8fwp`, another network watcher, in the next block: rogue bond slashed | 10,917,503 | `863D4B4083260CBB…` |

Two drills, two forged batches, both rejected in the very next block by watchers we do not run, and our own
sentinel reaching the same verdict within a second. The money layer of `setoff-1` is watched by the whole network.

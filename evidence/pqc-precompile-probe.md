# pqcVerify accepts the signatures Setoff produces (28 Nov 2026)

Before relying on the EVM precompiles, an ML-DSA-87 signature made by the operator with `@qorechain/sdk`'s
`pqcSign` (the same call `@setoff/core` uses) over a Setoff co-signature message was checked with `eth_call` on
`https://evm-testnet.qore.host`:

| Call | Result |
|---|---|
| `0x…0a01 pqcVerify(operatorKey, sig, message)` | `true` |
| `0x…0a01 pqcVerify(operatorKey, sig, message with its last byte changed)` | `false` |
| `0x…0a02 pqcKeyStatus(0x83 3f d3 c3 … operator's 20 bytes)` | `registered = true`, `algorithmId = 1`, 2,592-byte key, `possessionProven = true` |

So a member's `qor1…` account (coin type 118) is addressable by its 20 bytes in Solidity: the court reads its
registered ML-DSA-87 key and checks its signatures, even though the account itself never sends an EVM transaction.

## EVM relayer

| Step | Transaction |
|---|---|
| Fund the relayer `qor17za38vcxmd22vmrz3xjmdsccnpygw5yqtgyegr` / `0xf0bB13b306Db54a66c6289a5B6C3189848875080` (1,500 QOR) | `10F61E468AF4A46229DB2B522DDC73DE191407A665498E533A2049FB38193A40` |
| Register its ML-DSA-87 key (`MsgRegisterPQCKeyV2` with proof of possession, eth_secp256k1 account) | `7EF377C75372C950A3E90CADF0686ABF197C40EC25A6B4E30243E6D7EF14F807` |
| Open an EVM window (hybrid-signed `MsgOpenEVMWindow`, unscoped for the deployment) | see `npm run relayer -- window` output |

## Observer

The observer `qor14ug5kgf6xqzcslw5ttywkwxe0k80uhl4zhvhpp` is a non-trading member of every epoch from epoch 2. Its
QoreSeal key is published in the web app on purpose so that anyone can open the demo epochs.

| Step | Transaction |
|---|---|
| Fund the observer (20 QOR) | `FBEB34DA1DEE27AF637E693FF125A1C18356311E08BBC78C47D19F33E4C17EE0` |
| Register its ML-KEM-1024 key | `2EA1BB8D260A690C66CDF8C65FEE998E7D807110D747A0A4D25D2B6689E1D097` |
| Rogue re-bonded for later drills (1,000 QOR) | `618820F4FAEE64377BE08D25CAB7AEAB1F70176A9506592A9D3931705A38DFB3` |

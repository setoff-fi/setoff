// Generated from contracts/out/NettingGate.sol/NettingGate.json (forge build).
export const nettingGateAbi = [
 {
  "type": "constructor",
  "inputs": [
   {
    "name": "court_",
    "type": "address",
    "internalType": "contract IClearingCourt"
   },
   {
    "name": "nettingVerifier_",
    "type": "address",
    "internalType": "contract INettingVerifier"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "claim",
  "inputs": [
   {
    "name": "statement",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "operatorSig",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "debtorCosig",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "index",
    "type": "uint8",
    "internalType": "uint8"
   }
  ],
  "outputs": [
   {
    "name": "claimId",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "court",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "contract IClearingCourt"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "lock",
  "inputs": [
   {
    "name": "statement",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "operatorSig",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "debtorCosig",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "index",
    "type": "uint8",
    "internalType": "uint8"
   }
  ],
  "outputs": [
   {
    "name": "until",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "nettingVerifier",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "contract INettingVerifier"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "event",
  "name": "GatedClaim",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   },
   {
    "name": "index",
    "type": "uint8",
    "indexed": false,
    "internalType": "uint8"
   },
   {
    "name": "commitment",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "claimId",
    "type": "bytes32",
    "indexed": false,
    "internalType": "bytes32"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "GatedLock",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   },
   {
    "name": "index",
    "type": "uint8",
    "indexed": false,
    "internalType": "uint8"
   },
   {
    "name": "commitment",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "until",
    "type": "uint64",
    "indexed": false,
    "internalType": "uint64"
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "NettingNotProven",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ]
 }
] as const;

// Generated from contracts/out/DebtorSignatures.sol/DebtorSignatures.json (forge build).
export const debtorSignaturesAbi = [
 {
  "type": "constructor",
  "inputs": [
   {
    "name": "chainId_",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "rollupId_",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "court_",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "memberKeys_",
    "type": "address",
    "internalType": "contract IMemberKeysWrite"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "attestLeaves",
  "inputs": [
   {
    "name": "epoch",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "debtors",
    "type": "address[]",
    "internalType": "address[]"
   },
   {
    "name": "leaves",
    "type": "uint256[]",
    "internalType": "uint256[]"
   },
   {
    "name": "sigs",
    "type": "bytes[]",
    "internalType": "bytes[]"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "attestation",
  "inputs": [
   {
    "name": "epoch",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "debtor",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "leaf",
    "type": "uint256",
    "internalType": "uint256"
   }
  ],
  "outputs": [
   {
    "name": "attested",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "current",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "attestationId",
  "inputs": [
   {
    "name": "epoch",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "debtor",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "leaf",
    "type": "uint256",
    "internalType": "uint256"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "pure"
 },
 {
  "type": "function",
  "name": "attestedKeyHash",
  "inputs": [
   {
    "name": "",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "chainId",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "string",
    "internalType": "string"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "court",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "address"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "keyHashFor",
  "inputs": [
   {
    "name": "account",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "epoch",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "outputs": [
   {
    "name": "h",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "keyOfHash",
  "inputs": [
   {
    "name": "h",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [
   {
    "name": "key",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "keyStore",
  "inputs": [
   {
    "name": "",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "address"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "leafMessage",
  "inputs": [
   {
    "name": "epoch",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "leaf",
    "type": "uint256",
    "internalType": "uint256"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "memberKeys",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "contract IMemberKeysWrite"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "rememberKey",
  "inputs": [
   {
    "name": "key",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [
   {
    "name": "h",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "rollupId",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "string",
    "internalType": "string"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "verifyAt",
  "inputs": [
   {
    "name": "account",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "epoch",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "sig",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "message",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [
   {
    "name": "ok",
    "type": "bool",
    "internalType": "bool"
   },
   {
    "name": "h",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "event",
  "name": "KeyRemembered",
  "inputs": [
   {
    "name": "keyHash",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "LeafAttested",
  "inputs": [
   {
    "name": "epoch",
    "type": "uint64",
    "indexed": true,
    "internalType": "uint64"
   },
   {
    "name": "debtor",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "leaf",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "keyHash",
    "type": "bytes32",
    "indexed": false,
    "internalType": "bytes32"
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "BadDebtorSignature",
  "inputs": [
   {
    "name": "debtor",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "leaf",
    "type": "uint256",
    "internalType": "uint256"
   }
  ]
 },
 {
  "type": "error",
  "name": "BadKey",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CreateFailed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "KeyNotRegistered",
  "inputs": [
   {
    "name": "account",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "KeyNotUsable",
  "inputs": [
   {
    "name": "account",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "KeyUnknown",
  "inputs": [
   {
    "name": "account",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "keyHash",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ]
 },
 {
  "type": "error",
  "name": "LengthMismatch",
  "inputs": []
 },
 {
  "type": "error",
  "name": "PrecompileUnavailable",
  "inputs": []
 }
] as const;

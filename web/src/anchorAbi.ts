// AnchorVerifier ABI (forge build: contracts/out/AnchorVerifier.sol/AnchorVerifier.json).
export const anchorVerifierAbi = [
 {
  "type": "constructor",
  "inputs": [
   {
    "name": "chainId_",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "layerId_",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator_",
    "type": "address",
    "internalType": "address"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "anchorAt",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "tuple",
    "internalType": "struct AnchorVerifier.Anchor",
    "components": [
     {
      "name": "stateRoot",
      "type": "bytes",
      "internalType": "bytes"
     },
     {
      "name": "transactionCount",
      "type": "uint64",
      "internalType": "uint64"
     },
     {
      "name": "recordedAt",
      "type": "uint64",
      "internalType": "uint64"
     }
    ]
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
  "name": "creator",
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
  "name": "layerId",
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
  "name": "recordAnchor",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "validatorSetHash",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "transactionCount",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "compressedStateProof",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "signature",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "recordedCount",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "signBytes",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "validatorSetHash",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "transactionCount",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "compressedStateProof",
    "type": "bytes",
    "internalType": "bytes"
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
  "name": "stateRootAt",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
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
  "name": "verifyAnchor",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "validatorSetHash",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "transactionCount",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "compressedStateProof",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "signature",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "bool",
    "internalType": "bool"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "event",
  "name": "AnchorRecorded",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "indexed": true,
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
    "type": "bytes",
    "indexed": false,
    "internalType": "bytes"
   },
   {
    "name": "transactionCount",
    "type": "uint64",
    "indexed": false,
    "internalType": "uint64"
   },
   {
    "name": "recorder",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "AlreadyRecorded",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   }
  ]
 },
 {
  "type": "error",
  "name": "BadAnchorSignature",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   }
  ]
 },
 {
  "type": "error",
  "name": "BadSignatureLength",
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
  "name": "NotRecorded",
  "inputs": [
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   }
  ]
 },
 {
  "type": "error",
  "name": "PrecompileUnavailable",
  "inputs": []
 }
] as const;

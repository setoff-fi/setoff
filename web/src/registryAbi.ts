// From contracts/out/AnchorRegistry.sol (forge build); the views and events the Network page reads.
export const anchorRegistryAbi = [
 {
  "type": "constructor",
  "inputs": [
   {
    "name": "chainId_",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "watchtowers_",
    "type": "address[]",
    "internalType": "address[]"
   },
   {
    "name": "quorum_",
    "type": "uint8",
    "internalType": "uint8"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "MAX_WATCHTOWERS",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "uint256",
    "internalType": "uint256"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "anchorOf",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "outputs": [
   {
    "name": "stateRoot",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "recordedAt",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "isFinal_",
    "type": "bool",
    "internalType": "bool"
   },
   {
    "name": "conflicted",
    "type": "bool",
    "internalType": "bool"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "anchorSignBytes",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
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
  "name": "attestFinal",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "internalType": "address"
   },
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
    "name": "signers",
    "type": "address[]",
    "internalType": "address[]"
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
  "name": "conflictCount",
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
  "name": "conflictingRootOf",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "internalType": "address"
   },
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
  "name": "finalCount",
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
  "name": "finalMessage",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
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
  "name": "isFinal",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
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
  "type": "function",
  "name": "isWatchtower",
  "inputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "address"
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
  "type": "function",
  "name": "keyOf",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "layerHeight",
    "type": "uint64",
    "internalType": "uint64"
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
  "name": "quorum",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "uint8",
    "internalType": "uint8"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "recordAnchor",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "internalType": "address"
   },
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
  "name": "watchtowers",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "address[]",
    "internalType": "address[]"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "event",
  "name": "AnchorConflict",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "indexed": false,
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "layerHeight",
    "type": "uint64",
    "indexed": true,
    "internalType": "uint64"
   },
   {
    "name": "firstRoot",
    "type": "bytes",
    "indexed": false,
    "internalType": "bytes"
   },
   {
    "name": "otherRoot",
    "type": "bytes",
    "indexed": false,
    "internalType": "bytes"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "AnchorFinal",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "indexed": false,
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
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
    "name": "signers",
    "type": "address[]",
    "indexed": false,
    "internalType": "address[]"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "AnchorRecorded",
  "inputs": [
   {
    "name": "layerId",
    "type": "string",
    "indexed": false,
    "internalType": "string"
   },
   {
    "name": "creator",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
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
    "name": "recorder",
    "type": "address",
    "indexed": false,
    "internalType": "address"
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "AlreadyFinal",
  "inputs": []
 },
 {
  "type": "error",
  "name": "AlreadyRecorded",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BadAnchorSignature",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BadAttestation",
  "inputs": [
   {
    "name": "signer",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "BadQuorum",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BadSignatureLength",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BadWatchtowerSet",
  "inputs": []
 },
 {
  "type": "error",
  "name": "Conflicted",
  "inputs": []
 },
 {
  "type": "error",
  "name": "DuplicateSigner",
  "inputs": [
   {
    "name": "signer",
    "type": "address",
    "internalType": "address"
   }
  ]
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
  "name": "LengthMismatch",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NotRecorded",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NotWatchtower",
  "inputs": [
   {
    "name": "signer",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "PrecompileUnavailable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "QuorumNotMet",
  "inputs": [
   {
    "name": "valid",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "quorum",
    "type": "uint8",
    "internalType": "uint8"
   }
  ]
 },
 {
  "type": "error",
  "name": "RootMismatch",
  "inputs": []
 },
 {
  "type": "error",
  "name": "StringTooLong",
  "inputs": []
 }
] as const;

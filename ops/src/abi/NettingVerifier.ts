// Generated from contracts/out/NettingVerifier.sol/NettingVerifier.json (forge build).
export const nettingVerifierAbi = [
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
    "name": "operator_",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "imageId_",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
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
  "name": "imageId",
  "inputs": [],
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
  "name": "netproofMessage",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "commitment",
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
  "name": "operator",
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
  "name": "operatorKeyHash",
  "inputs": [],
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
  "name": "prove",
  "inputs": [
   {
    "name": "statement",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "members",
    "type": "address[4]",
    "internalType": "address[4]"
   },
   {
    "name": "nets",
    "type": "int256[4]",
    "internalType": "int256[4]"
   },
   {
    "name": "commitment",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "operatorSignature",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "proof",
    "type": "uint256[]",
    "internalType": "uint256[]"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "proveStaged",
  "inputs": [
   {
    "name": "statement",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "members",
    "type": "address[4]",
    "internalType": "address[4]"
   },
   {
    "name": "nets",
    "type": "int256[4]",
    "internalType": "int256[4]"
   },
   {
    "name": "commitment",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "operatorSignature",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "id",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "proven",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "bool",
    "internalType": "bool"
   },
   {
    "name": "commitment",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "epoch",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "count",
    "type": "uint32",
    "internalType": "uint32"
   },
   {
    "name": "provenAt",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "provenCount",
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
  "name": "stage",
  "inputs": [
   {
    "name": "id",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "words",
    "type": "uint256[]",
    "internalType": "uint256[]"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "stagedLength",
  "inputs": [
   {
    "name": "uploader",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "id",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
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
  "name": "stagedProof",
  "inputs": [
   {
    "name": "uploader",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "id",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "uint256[]",
    "internalType": "uint256[]"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "verifyStark",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "commitment",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "count",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "nets",
    "type": "int256[4]",
    "internalType": "int256[4]"
   },
   {
    "name": "members",
    "type": "address[4]",
    "internalType": "address[4]"
   },
   {
    "name": "proof",
    "type": "uint256[]",
    "internalType": "uint256[]"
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
  "name": "NettingProven",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   },
   {
    "name": "epoch",
    "type": "uint64",
    "indexed": true,
    "internalType": "uint64"
   },
   {
    "name": "commitment",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "count",
    "type": "uint32",
    "indexed": false,
    "internalType": "uint32"
   },
   {
    "name": "submitter",
    "type": "address",
    "indexed": false,
    "internalType": "address"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "ProofArchived",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   },
   {
    "name": "uploader",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "id",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "ProofStaged",
  "inputs": [
   {
    "name": "uploader",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "id",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   },
   {
    "name": "length",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "AlreadyProven",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ]
 },
 {
  "type": "error",
  "name": "BadMembers",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BadOperatorSignature",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BadProof",
  "inputs": [
   {
    "name": "code",
    "type": "uint256",
    "internalType": "uint256"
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
  "name": "InvalidProof",
  "inputs": []
 },
 {
  "type": "error",
  "name": "KeyChanged",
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
  "name": "Malformed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "PlanMismatch",
  "inputs": []
 },
 {
  "type": "error",
  "name": "PrecompileUnavailable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "StagedFull",
  "inputs": []
 },
 {
  "type": "error",
  "name": "WrongScope",
  "inputs": []
 }
] as const;

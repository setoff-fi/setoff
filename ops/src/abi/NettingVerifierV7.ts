// Generated from contracts/out-v7/NettingVerifierV7.sol/NettingVerifierV7.json (FOUNDRY_PROFILE=v7 forge build).
export const nettingVerifierV7Abi = [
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
   },
   {
    "name": "court_",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "signatures_",
    "type": "address",
    "internalType": "contract DebtorSignatures"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "MEMBERS",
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
  "name": "QUERIES",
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
  "name": "SLOTS",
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
  "name": "VERSION",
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
  "name": "WORDS_PER_CHUNK",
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
  "name": "abandon",
  "inputs": [
   {
    "name": "id",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "begin",
  "inputs": [
   {
    "name": "statement",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "members",
    "type": "address[8]",
    "internalType": "address[8]"
   },
   {
    "name": "nets",
    "type": "int256[8]",
    "internalType": "int256[8]"
   },
   {
    "name": "commitment",
    "type": "uint256[2]",
    "internalType": "uint256[2]"
   },
   {
    "name": "operatorSignature",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "memberSigs",
    "type": "bytes[8]",
    "internalType": "bytes[8]"
   },
   {
    "name": "roots",
    "type": "uint256[16]",
    "internalType": "uint256[16]"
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
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "beginFrom",
  "inputs": [
   {
    "name": "uploader",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "statement",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "members",
    "type": "address[8]",
    "internalType": "address[8]"
   },
   {
    "name": "nets",
    "type": "int256[8]",
    "internalType": "int256[8]"
   },
   {
    "name": "commitment",
    "type": "uint256[2]",
    "internalType": "uint256[2]"
   },
   {
    "name": "operatorSignature",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "memberSigs",
    "type": "bytes[8]",
    "internalType": "bytes[8]"
   },
   {
    "name": "roots",
    "type": "uint256[16]",
    "internalType": "uint256[16]"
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
  "name": "commitmentOf",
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
    "type": "uint256",
    "internalType": "uint256"
   },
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
  "name": "cosignMessage",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "c",
    "type": "uint256[2]",
    "internalType": "uint256[2]"
   },
   {
    "name": "members",
    "type": "address[8]",
    "internalType": "address[8]"
   },
   {
    "name": "roots",
    "type": "uint256[16]",
    "internalType": "uint256[16]"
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
  "name": "cosignMessageOf",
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
    "type": "bytes",
    "internalType": "bytes"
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
  "name": "provenDetail",
  "inputs": [
   {
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [
   {
    "name": "members",
    "type": "address[8]",
    "internalType": "address[8]"
   },
   {
    "name": "membersNetsHash",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "uploader",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "stagedId",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "queries",
  "inputs": [
   {
    "name": "id",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "from",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "to",
    "type": "uint256",
    "internalType": "uint256"
   }
  ],
  "outputs": [
   {
    "name": "done",
    "type": "bool",
    "internalType": "bool"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "queriesFrom",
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
   },
   {
    "name": "from",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "to",
    "type": "uint256",
    "internalType": "uint256"
   }
  ],
  "outputs": [
   {
    "name": "done",
    "type": "bool",
    "internalType": "bool"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "queryIndices",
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
    "name": "out",
    "type": "uint256[120]",
    "internalType": "uint256[120]"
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
  "name": "rootsOf",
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
    "type": "uint256[16]",
    "internalType": "uint256[16]"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "sessionOf",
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
    "name": "statementHash",
    "type": "bytes32",
    "internalType": "bytes32"
   },
   {
    "name": "next",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "open",
    "type": "bool",
    "internalType": "bool"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "signatures",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "contract DebtorSignatures"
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
    "name": "",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "",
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
    "name": "proof",
    "type": "uint256[]",
    "internalType": "uint256[]"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "unstage",
  "inputs": [
   {
    "name": "id",
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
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
    "name": "commitment1",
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
  "type": "event",
  "name": "ProofUnstaged",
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
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "QueriesVerified",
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
   },
   {
    "name": "from",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "to",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "VerificationAbandoned",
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
  "name": "VerificationBegun",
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
  "name": "BadMemberSignature",
  "inputs": [
   {
    "name": "member",
    "type": "address",
    "internalType": "address"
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
  "name": "CreateFailed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidProof",
  "inputs": []
 },
 {
  "type": "error",
  "name": "Malformed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "MissingMemberSignature",
  "inputs": [
   {
    "name": "member",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "NoSession",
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
  ]
 },
 {
  "type": "error",
  "name": "NotFullyStaged",
  "inputs": [
   {
    "name": "length",
    "type": "uint256",
    "internalType": "uint256"
   }
  ]
 },
 {
  "type": "error",
  "name": "NotProven",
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
  "name": "PlanMismatch",
  "inputs": []
 },
 {
  "type": "error",
  "name": "QueryOutOfOrder",
  "inputs": [
   {
    "name": "next",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "from",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "to",
    "type": "uint256",
    "internalType": "uint256"
   }
  ]
 },
 {
  "type": "error",
  "name": "SessionOpen",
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
  ]
 },
 {
  "type": "error",
  "name": "StagedFull",
  "inputs": []
 },
 {
  "type": "error",
  "name": "StagedUnaligned",
  "inputs": []
 },
 {
  "type": "error",
  "name": "UnexpectedSignature",
  "inputs": [
   {
    "name": "slot",
    "type": "uint256",
    "internalType": "uint256"
   }
  ]
 },
 {
  "type": "error",
  "name": "WrongScope",
  "inputs": []
 }
] as const;

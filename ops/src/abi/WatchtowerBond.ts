// Generated from contracts/out/WatchtowerBond.sol/WatchtowerBond.json (forge build).
export const watchtowerBondAbi = [
 {
  "type": "constructor",
  "inputs": [
   {
    "name": "chainId_",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "unbondingDelay_",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "minBond_",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "rollups_",
    "type": "tuple[]",
    "internalType": "struct WatchtowerBond.RollupAnchors[]",
    "components": [
     {
      "name": "rollupId",
      "type": "string",
      "internalType": "string"
     },
     {
      "name": "anchorVerifier",
      "type": "address",
      "internalType": "address"
     },
     {
      "name": "registry",
      "type": "address",
      "internalType": "address"
     },
     {
      "name": "creator",
      "type": "address",
      "internalType": "address"
     }
    ]
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "BURN",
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
  "name": "HONEST",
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
  "name": "MAX_ROLLUPS",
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
  "name": "REPORTER_SHARE_PERCENT",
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
  "name": "WRONG",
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
  "name": "anchoredRoot",
  "inputs": [
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "outputs": [
   {
    "name": "root",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "attest",
  "inputs": [
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "verdict",
    "type": "uint8",
    "internalType": "uint8"
   },
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "sig",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "attestMessage",
  "inputs": [
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "verdict",
    "type": "uint8",
    "internalType": "uint8"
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
  "name": "attestationKey",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "batchIndex",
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
  "name": "attestationOf",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "tuple",
    "internalType": "struct WatchtowerBond.Attestation",
    "components": [
     {
      "name": "stateRoot",
      "type": "bytes",
      "internalType": "bytes"
     },
     {
      "name": "verdict",
      "type": "uint8",
      "internalType": "uint8"
     },
     {
      "name": "at",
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
  "name": "bond",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   }
  ],
  "outputs": [],
  "stateMutability": "payable"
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
  "name": "minBond",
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
  "name": "requestUnbond",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "amountWei",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "nonce",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "sig",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "rollups",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "tuple[]",
    "internalType": "struct WatchtowerBond.RollupAnchors[]",
    "components": [
     {
      "name": "rollupId",
      "type": "string",
      "internalType": "string"
     },
     {
      "name": "anchorVerifier",
      "type": "address",
      "internalType": "address"
     },
     {
      "name": "registry",
      "type": "address",
      "internalType": "address"
     },
     {
      "name": "creator",
      "type": "address",
      "internalType": "address"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "slashAnchorConflict",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "stateRoot",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "verdict",
    "type": "uint8",
    "internalType": "uint8"
   },
   {
    "name": "sig",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "pubkey",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "slashCount",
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
  "name": "slashEquivocation",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "rootA",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "verdictA",
    "type": "uint8",
    "internalType": "uint8"
   },
   {
    "name": "sigA",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "rootB",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "verdictB",
    "type": "uint8",
    "internalType": "uint8"
   },
   {
    "name": "sigB",
    "type": "bytes",
    "internalType": "bytes"
   },
   {
    "name": "pubkey",
    "type": "bytes",
    "internalType": "bytes"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "totalBonded",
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
  "name": "totalSlashed",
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
  "name": "unbondMessage",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "amountWei",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "nonce",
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
  "name": "unbondingDelay",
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
  "name": "watcherAccounts",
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
  "type": "function",
  "name": "watcherOf",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   }
  ],
  "outputs": [
   {
    "name": "",
    "type": "tuple",
    "internalType": "struct WatchtowerBond.Watcher",
    "components": [
     {
      "name": "keyHash",
      "type": "bytes32",
      "internalType": "bytes32"
     },
     {
      "name": "bonded",
      "type": "uint256",
      "internalType": "uint256"
     },
     {
      "name": "unbonding",
      "type": "uint256",
      "internalType": "uint256"
     },
     {
      "name": "unbondReadyAt",
      "type": "uint64",
      "internalType": "uint64"
     },
     {
      "name": "unbondNonce",
      "type": "uint64",
      "internalType": "uint64"
     },
     {
      "name": "attestations",
      "type": "uint64",
      "internalType": "uint64"
     },
     {
      "name": "slashed",
      "type": "bool",
      "internalType": "bool"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "withdraw",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   }
  ],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "event",
  "name": "Attested",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "rollupId",
    "type": "string",
    "indexed": false,
    "internalType": "string"
   },
   {
    "name": "batchIndex",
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
    "name": "verdict",
    "type": "uint8",
    "indexed": false,
    "internalType": "uint8"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "Bonded",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "from",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "amount",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "bonded",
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
  "type": "event",
  "name": "Slashed",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "reporter",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "rule",
    "type": "uint8",
    "indexed": true,
    "internalType": "uint8"
   },
   {
    "name": "rollupId",
    "type": "string",
    "indexed": false,
    "internalType": "string"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "indexed": false,
    "internalType": "uint64"
   },
   {
    "name": "amount",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "reward",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "UnbondRequested",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "amount",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   },
   {
    "name": "readyAt",
    "type": "uint64",
    "indexed": false,
    "internalType": "uint64"
   },
   {
    "name": "nonce",
    "type": "uint64",
    "indexed": false,
    "internalType": "uint64"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "Withdrawn",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "indexed": true,
    "internalType": "address"
   },
   {
    "name": "amount",
    "type": "uint256",
    "indexed": false,
    "internalType": "uint256"
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "AlreadyAttested",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   },
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   }
  ]
 },
 {
  "type": "error",
  "name": "AnchorConflicted",
  "inputs": [
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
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
  "name": "BadNonce",
  "inputs": [
   {
    "name": "expected",
    "type": "uint64",
    "internalType": "uint64"
   },
   {
    "name": "given",
    "type": "uint64",
    "internalType": "uint64"
   }
  ]
 },
 {
  "type": "error",
  "name": "BadRollupSet",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BadSignature",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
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
  "name": "BadVerdict",
  "inputs": [
   {
    "name": "verdict",
    "type": "uint8",
    "internalType": "uint8"
   }
  ]
 },
 {
  "type": "error",
  "name": "BelowMinBond",
  "inputs": [
   {
    "name": "bonded",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "minimum",
    "type": "uint256",
    "internalType": "uint256"
   }
  ]
 },
 {
  "type": "error",
  "name": "ConsistentWithAnchor",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InsufficientBond",
  "inputs": [
   {
    "name": "bonded",
    "type": "uint256",
    "internalType": "uint256"
   },
   {
    "name": "amount",
    "type": "uint256",
    "internalType": "uint256"
   }
  ]
 },
 {
  "type": "error",
  "name": "KeyChanged",
  "inputs": [
   {
    "name": "watcher",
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
  "name": "NoAnchor",
  "inputs": [
   {
    "name": "batchIndex",
    "type": "uint64",
    "internalType": "uint64"
   }
  ]
 },
 {
  "type": "error",
  "name": "NotBonded",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "NotEquivocation",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NotReady",
  "inputs": [
   {
    "name": "readyAt",
    "type": "uint64",
    "internalType": "uint64"
   }
  ]
 },
 {
  "type": "error",
  "name": "NothingToSlash",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "NothingUnbonding",
  "inputs": []
 },
 {
  "type": "error",
  "name": "PrecompileUnavailable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "Reentrancy",
  "inputs": []
 },
 {
  "type": "error",
  "name": "StringTooLong",
  "inputs": []
 },
 {
  "type": "error",
  "name": "TransferFailed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "UnknownRollup",
  "inputs": [
   {
    "name": "rollupId",
    "type": "string",
    "internalType": "string"
   }
  ]
 },
 {
  "type": "error",
  "name": "WatcherSlashed",
  "inputs": [
   {
    "name": "watcher",
    "type": "address",
    "internalType": "address"
   }
  ]
 },
 {
  "type": "error",
  "name": "ZeroValue",
  "inputs": []
 }
] as const;

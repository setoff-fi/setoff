// Generated from contracts/out/ProofProbe.sol/ProofProbe.json (forge build).
export const proofProbeAbi = [
 {
  "type": "constructor",
  "inputs": [
   {
    "name": "verifier_",
    "type": "address",
    "internalType": "contract IStagedNettingVerifier"
   }
  ],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "probe",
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
    "name": "accepted",
    "type": "bool",
    "internalType": "bool"
   },
   {
    "name": "selector",
    "type": "bytes4",
    "internalType": "bytes4"
   }
  ],
  "stateMutability": "nonpayable"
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
    "name": "caller",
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
  "name": "stagingKey",
  "inputs": [
   {
    "name": "caller",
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
    "type": "bytes32",
    "internalType": "bytes32"
   }
  ],
  "stateMutability": "pure"
 },
 {
  "type": "function",
  "name": "verifier",
  "inputs": [],
  "outputs": [
   {
    "name": "",
    "type": "address",
    "internalType": "contract IStagedNettingVerifier"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "event",
  "name": "ProveAccepted",
  "inputs": [
   {
    "name": "id",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   },
   {
    "name": "statementHash",
    "type": "bytes32",
    "indexed": false,
    "internalType": "bytes32"
   }
  ],
  "anonymous": false
 },
 {
  "type": "event",
  "name": "ProveRefused",
  "inputs": [
   {
    "name": "id",
    "type": "bytes32",
    "indexed": true,
    "internalType": "bytes32"
   },
   {
    "name": "selector",
    "type": "bytes4",
    "indexed": true,
    "internalType": "bytes4"
   },
   {
    "name": "revertData",
    "type": "bytes",
    "indexed": false,
    "internalType": "bytes"
   }
  ],
  "anonymous": false
 }
] as const;

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AnchorVerifier} from "../src/AnchorVerifier.sol";

/// @notice Never deployed. `eth_call` its creation code against a QoreChain node: the constructor deploys an
///         AnchorVerifier inside the call, verifies one anchor with the node's real `pqcKeyStatus` and `pqcVerify`
///         precompiles, and returns the result as one 32-byte word (1 = valid). Used by ops/src/anchor-check.ts.
contract AnchorProbe {
    constructor(
        string memory chainId,
        string memory layerId,
        address creator,
        uint64 layerHeight,
        bytes memory stateRoot,
        bytes memory validatorSetHash,
        uint64 transactionCount,
        bytes memory compressedStateProof,
        bytes memory signature
    ) {
        AnchorVerifier v = new AnchorVerifier(chainId, layerId, creator);
        bool ok = v.verifyAnchor(layerHeight, stateRoot, validatorSetHash, transactionCount, compressedStateProof, signature);
        assembly {
            mstore(0, ok)
            return(0, 32)
        }
    }
}

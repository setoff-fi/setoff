// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The view of NettingVerifier (docs/PROTOCOL.md §3.13) that ClearingCourt v6 and NettingGate read: whether a
///         statement's netting STARK was verified on chain, keyed by sha256 of the statement bytes.
interface INettingVerifier {
    function proven(bytes32 statementHash)
        external
        view
        returns (bool ok, uint256 commitment, uint64 epoch, uint32 count, uint64 provenAt);
}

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

/// @notice What ClearingCourt v7 also reads from NettingVerifierV2: its configuration (checked by the court's
///         constructor: same operator, chain, rollup, and naming this court) and the cosign2 message of a proven
///         statement, against which the court checks the debtor's co-signature.
interface INettingVerifierV2 is INettingVerifier {
    function imageId() external view returns (bytes32);

    function court() external view returns (address);

    function operator() external view returns (address);

    function chainId() external view returns (string memory);

    function rollupId() external view returns (string memory);

    function cosignMessageOf(bytes32 statementHash) external view returns (bytes memory);
}

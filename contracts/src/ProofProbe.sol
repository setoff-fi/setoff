// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IStagedNettingVerifier {
    function stage(bytes32 id, uint256[] calldata words) external;

    function stagedLength(address uploader, bytes32 id) external view returns (uint256);

    function proveStaged(
        bytes calldata statement,
        address[4] calldata members,
        int256[4] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes32 id
    ) external returns (bytes32 statementHash);
}

/// @title ProofProbe
/// @notice Records on chain WHY NettingVerifier refused a proof. A reverted transaction keeps no revert data in its
///         receipt, and the public RPC caps eth_call at 5M gas, below what `proveStaged` needs (≈18M), so a refusal
///         cannot be decoded after the fact. The probe stages a proof under its own address, calls `proveStaged` in a
///         try/catch and emits the revert selector and data in a successful transaction (`ProveRefused`), or
///         `ProveAccepted` if the verifier accepted it. Used for the tampered-proof evidence (docs/PROTOCOL.md §3.13).
/// @dev Staged words are keyed by (caller, id), so no one can stage into another caller's probe.
contract ProofProbe {
    IStagedNettingVerifier public immutable verifier;

    event ProveRefused(bytes32 indexed id, bytes4 indexed selector, bytes revertData);
    event ProveAccepted(bytes32 indexed id, bytes32 statementHash);

    constructor(IStagedNettingVerifier verifier_) {
        verifier = verifier_;
    }

    function stagingKey(address caller, bytes32 id) public pure returns (bytes32) {
        return keccak256(abi.encode(caller, id));
    }

    /// @notice Stages `words` in NettingVerifier under this probe, for the caller's `id`.
    function stage(bytes32 id, uint256[] calldata words) external {
        verifier.stage(stagingKey(msg.sender, id), words);
    }

    function stagedLength(address caller, bytes32 id) external view returns (uint256) {
        return verifier.stagedLength(address(this), stagingKey(caller, id));
    }

    /// @notice NettingVerifier.proveStaged on the caller's staged `id`; never reverts on the verifier's refusal.
    function probe(
        bytes calldata statement,
        address[4] calldata members,
        int256[4] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes32 id
    ) external returns (bool accepted, bytes4 selector) {
        try verifier.proveStaged(statement, members, nets, commitment, operatorSignature, stagingKey(msg.sender, id)) returns (
            bytes32 statementHash
        ) {
            emit ProveAccepted(id, statementHash);
            return (true, bytes4(0));
        } catch (bytes memory data) {
            if (data.length >= 4) selector = bytes4(data);
            emit ProveRefused(id, selector, data);
            return (false, selector);
        }
    }
}

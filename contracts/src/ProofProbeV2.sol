// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IStagedNettingVerifierV2 {
    function stage(bytes32 id, uint256[] calldata words) external;

    function stagedLength(address uploader, bytes32 id) external view returns (uint256);

    function proveStaged(
        bytes calldata statement,
        address[4] calldata members,
        int256[4] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes[4] calldata memberSigs,
        bytes32 id
    ) external returns (bytes32 statementHash);
}

/// @title ProofProbeV2
/// @notice ProofProbe for NettingVerifierV2 (whose proveStaged also takes the members' cosign2 signatures): records on
///         chain WHY the verifier refused a proof. A reverted transaction keeps no revert data and the public RPC caps
///         eth_call at 5M gas, below what proveStaged needs, so the probe stages a proof under its own address, calls
///         proveStaged in a try/catch and emits the revert selector in a successful transaction (`ProveRefused`), or
///         `ProveAccepted`. Used for the malicious-prover and tampered-proof evidence (docs/PROTOCOL.md §3.13).
///         A probe of a valid proof is NOT a dry run: proveStaged then records the statement as proven (submitter =
///         the probe). Out-of-gas inside the verifier would also land in the catch, so the probe refuses to run with
///         less than MIN_GAS and records the gas it passed on (audit L-3); the evidence accepts only InvalidProof, which
///         the verifier raises only when the STARK check returns false.
/// @dev Staged words are keyed by (caller, id), so no one can stage into another caller's probe.
contract ProofProbeV2 {
    IStagedNettingVerifierV2 public immutable verifier;

    /// @notice Gas the probe requires before calling the verifier (proveStaged of a v2 proof needs about 15M).
    uint256 public constant MIN_GAS = 20_000_000;

    event ProveRefused(bytes32 indexed id, bytes4 indexed selector, bytes revertData, uint256 gasBefore);
    event ProveAccepted(bytes32 indexed id, bytes32 statementHash);

    error NotEnoughGas(uint256 left, uint256 needed);

    constructor(IStagedNettingVerifierV2 verifier_) {
        verifier = verifier_;
    }

    function stagingKey(address caller, bytes32 id) public pure returns (bytes32) {
        return keccak256(abi.encode(caller, id));
    }

    function stage(bytes32 id, uint256[] calldata words) external {
        verifier.stage(stagingKey(msg.sender, id), words);
    }

    function stagedLength(address caller, bytes32 id) external view returns (uint256) {
        return verifier.stagedLength(address(this), stagingKey(caller, id));
    }

    /// @notice NettingVerifierV2.proveStaged on the caller's staged `id`; never reverts on the verifier's refusal.
    function probe(
        bytes calldata statement,
        address[4] calldata members,
        int256[4] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes[4] calldata memberSigs,
        bytes32 id
    ) external returns (bool accepted, bytes4 selector) {
        uint256 before = gasleft();
        if (before < MIN_GAS) revert NotEnoughGas(before, MIN_GAS);
        try verifier.proveStaged(statement, members, nets, commitment, operatorSignature, memberSigs, stagingKey(msg.sender, id)) returns (
            bytes32 statementHash
        ) {
            emit ProveAccepted(id, statementHash);
            return (true, bytes4(0));
        } catch (bytes memory data) {
            if (data.length >= 4) selector = bytes4(data);
            emit ProveRefused(id, selector, data, before);
            return (false, selector);
        }
    }
}

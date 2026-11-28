// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface INettingVerifier {
    function proven(bytes32 statementHash)
        external
        view
        returns (bool ok, uint256 commitment, uint64 epoch, uint32 count, uint64 provenAt);
}

interface IClearingCourt {
    function lock(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        external
        returns (uint64 until);

    function claim(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        external
        returns (bytes32 claimId);
}

/// @title NettingGate
/// @notice The court consuming the netting proof (docs/PROTOCOL.md §3.13): it forwards `lock` and `claim` to a
///         ClearingCourt only for a statement that NettingVerifier marked netting-proven, so the margin a creditor
///         locks or claims rests on a plan whose arithmetic was verified on chain by the STARK. Everything the court
///         checks (operator signature, the debtor's court-bound co-signature, windows) it still checks itself.
/// @dev The deployed ClearingCourt v5 accepts `lock` and `claim` from anyone, so the gate is the path that requires
///      the proof, not a restriction of the court; a court version that reads `proven` itself would make it binding.
contract NettingGate {
    IClearingCourt public immutable court;
    INettingVerifier public immutable nettingVerifier;

    event GatedLock(bytes32 indexed statementHash, uint8 index, uint256 commitment, uint64 until);
    event GatedClaim(bytes32 indexed statementHash, uint8 index, uint256 commitment, bytes32 claimId);

    error NettingNotProven(bytes32 statementHash);

    constructor(IClearingCourt court_, INettingVerifier nettingVerifier_) {
        court = court_;
        nettingVerifier = nettingVerifier_;
    }

    function _proven(bytes calldata statement) internal view returns (bytes32 h, uint256 commitment) {
        h = sha256(statement);
        bool ok;
        (ok, commitment,,,) = nettingVerifier.proven(h);
        if (!ok) revert NettingNotProven(h);
    }

    /// @notice ClearingCourt.lock, for a netting-proven statement only.
    function lock(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        external
        returns (uint64 until)
    {
        (bytes32 h, uint256 c) = _proven(statement);
        until = court.lock(statement, operatorSig, debtorCosig, index);
        emit GatedLock(h, index, c, until);
    }

    /// @notice ClearingCourt.claim, for a netting-proven statement only.
    function claim(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        external
        returns (bytes32 claimId)
    {
        (bytes32 h, uint256 c) = _proven(statement);
        claimId = court.claim(statement, operatorSig, debtorCosig, index);
        emit GatedClaim(h, index, c, claimId);
    }
}

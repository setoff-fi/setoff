// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pqc} from "./Pqc.sol";

/// @title AnchorRegistry
/// @notice An owner-less, public notary of the post-quantum settlement anchors of every rollup on one QoreChain
///         network. Anyone records an anchor after the contract has rebuilt the v2 anchor message and checked the
///         creator's ML-DSA-87 signature with `pqcVerify` against the key `pqcKeyStatus` returns. A creator that signed
///         two different state roots for one (layer, height) is latched as conflicted for good. A quorum of
///         watchtowers then attests, with ML-DSA-87, that the batch at that height finalized on the RDK with that root,
///         so consumers can tell "signed" from "final".
/// @dev Entries are keyed by (layerId, creator, height): a forger can only record under its own address. The EVM cannot
///      read which account created a rollup, so a consumer must check the binding layerId → creator off chain
///      (REST `/qorechain/rdk/v1/rollup/<id>`) before trusting an entry. For an RDK rollup, layer height = batch index.
///      The v2 anchor message is
///      "qorechain-multilayer-anchor-v2" ‖ BE64(len chain_id) ‖ chain_id ‖ BE64(len layer_id) ‖ layer_id
///      ‖ BE64(layer_height) ‖ BE64(len state_root) ‖ state_root ‖ BE64(len validator_set_hash) ‖ validator_set_hash
///      ‖ BE64(transaction_count) ‖ BE64(len compressed_state_proof) ‖ compressed_state_proof.
///      The finality attestation each watchtower signs is
///      "SETOFF/v1/final" ‖ u8 len ‖ chain_id ‖ u8 len ‖ layer_id ‖ creator (20) ‖ BE64(height) ‖ u8 len ‖ state_root.
contract AnchorRegistry {
    bytes internal constant ANCHOR_DOMAIN = "qorechain-multilayer-anchor-v2";
    bytes internal constant FINAL_PREFIX = "SETOFF/v1/final";
    uint256 public constant MAX_WATCHTOWERS = 8;

    struct Entry {
        bytes stateRoot;
        uint64 transactionCount;
        uint64 recordedAt;
        bool final_;
        bool conflicted;
        bytes conflictingRoot;
    }

    string public chainId;
    uint8 public immutable quorum;
    address[] internal watchtowerSet;
    mapping(address => bool) public isWatchtower;

    mapping(bytes32 => Entry) internal entries;
    uint64 public recordedCount;
    uint64 public finalCount;
    uint64 public conflictCount;

    event AnchorRecorded(string layerId, address indexed creator, uint64 indexed layerHeight, bytes stateRoot, address recorder);
    event AnchorConflict(string layerId, address indexed creator, uint64 indexed layerHeight, bytes firstRoot, bytes otherRoot);
    event AnchorFinal(string layerId, address indexed creator, uint64 indexed layerHeight, bytes stateRoot, address[] signers);

    error BadWatchtowerSet();
    error BadQuorum();
    error StringTooLong();
    error AlreadyRecorded();
    error BadAnchorSignature();
    error NotRecorded();
    error Conflicted();
    error RootMismatch();
    error AlreadyFinal();
    error LengthMismatch();
    error NotWatchtower(address signer);
    error DuplicateSigner(address signer);
    error BadAttestation(address signer);
    error QuorumNotMet(uint256 valid, uint8 quorum);

    constructor(string memory chainId_, address[] memory watchtowers_, uint8 quorum_) {
        if (bytes(chainId_).length > 255) revert StringTooLong();
        uint256 n = watchtowers_.length;
        if (n == 0 || n > MAX_WATCHTOWERS) revert BadWatchtowerSet();
        for (uint256 i = 0; i < n; i++) {
            address w = watchtowers_[i];
            if (w == address(0) || isWatchtower[w]) revert BadWatchtowerSet();
            isWatchtower[w] = true;
        }
        if (quorum_ == 0 || quorum_ > n) revert BadQuorum();
        chainId = chainId_;
        watchtowerSet = watchtowers_;
        quorum = quorum_;
    }

    function watchtowers() external view returns (address[] memory) {
        return watchtowerSet;
    }

    function keyOf(string memory layerId, address creator, uint64 layerHeight) public pure returns (bytes32) {
        return keccak256(abi.encode(layerId, creator, layerHeight));
    }

    /// @notice The exact bytes a layer's creator signs for an anchor on this network.
    function anchorSignBytes(
        string memory layerId,
        uint64 layerHeight,
        bytes memory stateRoot,
        bytes memory validatorSetHash,
        uint64 transactionCount,
        bytes memory compressedStateProof
    ) public view returns (bytes memory) {
        bytes memory c = bytes(chainId);
        bytes memory l = bytes(layerId);
        return abi.encodePacked(
            ANCHOR_DOMAIN,
            uint64(c.length), c,
            uint64(l.length), l,
            layerHeight,
            uint64(stateRoot.length), stateRoot,
            uint64(validatorSetHash.length), validatorSetHash,
            transactionCount,
            uint64(compressedStateProof.length), compressedStateProof
        );
    }

    /// @notice The exact bytes each watchtower signs to attest that the batch at `layerHeight` is final with `stateRoot`.
    function finalMessage(string memory layerId, address creator, uint64 layerHeight, bytes memory stateRoot)
        public
        view
        returns (bytes memory)
    {
        bytes memory c = bytes(chainId);
        bytes memory l = bytes(layerId);
        if (l.length > 255 || stateRoot.length > 255) revert StringTooLong();
        return abi.encodePacked(
            FINAL_PREFIX, uint8(c.length), c, uint8(l.length), l, creator, layerHeight, uint8(stateRoot.length), stateRoot
        );
    }

    /// @notice Verify a creator's anchor and record it. Anyone may call. Presenting a second, validly signed anchor with a
    ///         different state root for an already recorded (layer, creator, height) latches the entry as conflicted.
    function recordAnchor(
        string calldata layerId,
        address creator,
        uint64 layerHeight,
        bytes calldata stateRoot,
        bytes calldata validatorSetHash,
        uint64 transactionCount,
        bytes calldata compressedStateProof,
        bytes calldata signature
    ) external {
        bytes memory message =
            anchorSignBytes(layerId, layerHeight, stateRoot, validatorSetHash, transactionCount, compressedStateProof);
        if (!Pqc.verifyBy(creator, signature, message)) revert BadAnchorSignature();

        Entry storage e = entries[keyOf(layerId, creator, layerHeight)];
        if (e.recordedAt == 0) {
            e.stateRoot = stateRoot;
            e.transactionCount = transactionCount;
            e.recordedAt = uint64(block.timestamp);
            recordedCount++;
            emit AnchorRecorded(layerId, creator, layerHeight, stateRoot, msg.sender);
            return;
        }
        if (keccak256(e.stateRoot) == keccak256(stateRoot) || e.conflicted) revert AlreadyRecorded();
        // Two roots for one height, both signed by the creator: proof of equivocation, kept forever.
        e.conflicted = true;
        e.conflictingRoot = stateRoot;
        conflictCount++;
        if (e.final_) {
            e.final_ = false;
            finalCount--;
        }
        emit AnchorConflict(layerId, creator, layerHeight, e.stateRoot, stateRoot);
    }

    /// @notice Mark a recorded anchor final with ML-DSA-87 attestations from `quorum` distinct watchtowers that the RDK
    ///         batch at `layerHeight` finalized with `stateRoot`. Any invalid signature reverts the whole call.
    function attestFinal(
        string calldata layerId,
        address creator,
        uint64 layerHeight,
        bytes calldata stateRoot,
        address[] calldata signers,
        bytes[] calldata sigs
    ) external {
        Entry storage e = entries[keyOf(layerId, creator, layerHeight)];
        if (e.recordedAt == 0) revert NotRecorded();
        if (e.conflicted) revert Conflicted();
        if (e.final_) revert AlreadyFinal();
        if (keccak256(e.stateRoot) != keccak256(stateRoot)) revert RootMismatch();
        if (signers.length != sigs.length) revert LengthMismatch();

        bytes memory message = finalMessage(layerId, creator, layerHeight, stateRoot);
        for (uint256 i = 0; i < signers.length; i++) {
            address s = signers[i];
            if (!isWatchtower[s]) revert NotWatchtower(s);
            for (uint256 j = 0; j < i; j++) {
                if (signers[j] == s) revert DuplicateSigner(s);
            }
            if (!Pqc.verifyBy(s, sigs[i], message)) revert BadAttestation(s);
        }
        if (signers.length < quorum) revert QuorumNotMet(signers.length, quorum);

        e.final_ = true;
        finalCount++;
        emit AnchorFinal(layerId, creator, layerHeight, stateRoot, signers);
    }

    /// @notice The registry's view of one anchor.
    function anchorOf(string calldata layerId, address creator, uint64 layerHeight)
        external
        view
        returns (bytes memory stateRoot, uint64 recordedAt, bool isFinal_, bool conflicted)
    {
        Entry storage e = entries[keyOf(layerId, creator, layerHeight)];
        return (e.stateRoot, e.recordedAt, e.final_, e.conflicted);
    }

    /// @notice True only for a recorded, non-conflicted anchor a watchtower quorum attested final.
    function isFinal(string calldata layerId, address creator, uint64 layerHeight) external view returns (bool) {
        Entry storage e = entries[keyOf(layerId, creator, layerHeight)];
        return e.final_ && !e.conflicted;
    }

    /// @notice The second root a conflicted creator signed for this height (empty when not conflicted).
    function conflictingRootOf(string calldata layerId, address creator, uint64 layerHeight)
        external
        view
        returns (bytes memory)
    {
        return entries[keyOf(layerId, creator, layerHeight)].conflictingRoot;
    }
}

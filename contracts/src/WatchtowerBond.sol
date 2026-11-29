// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pqc} from "./Pqc.sol";

/// @notice The anchor views WatchtowerBond reads: AnchorVerifier (one rollup, creator key pinned) and AnchorRegistry.
interface IAnchorVerifierView {
    struct Anchor {
        bytes stateRoot;
        uint64 transactionCount;
        uint64 recordedAt;
        bool conflicted;
        bytes conflictingRoot;
    }

    function layerId() external view returns (string memory);

    function anchorAt(uint64 layerHeight) external view returns (Anchor memory);
}

interface IAnchorRegistryView {
    function anchorOf(string calldata layerId, address creator, uint64 layerHeight)
        external
        view
        returns (bytes memory stateRoot, uint64 recordedAt, bool isFinal_, bool conflicted);
}

/// @title WatchtowerBond
/// @notice Slashable, open bonds for rollup watchers. Any account with a registered ML-DSA-87 key (QoreChain's PQC
///         registry, possession proven) bonds QOR here and posts signed verdicts on rollup batches:
///           "SETOFF/v1/attest" ‖ u8 len ‖ chain_id ‖ u8 len ‖ rollup_id ‖ BE64(batch_index) ‖ u8 len ‖ state_root ‖ u8 verdict
///         with verdict 1 = honest (the batch's state root is right) or 2 = wrong. Anyone slashes a bond with evidence the
///         contract checks itself:
///           (a) equivocation: two attestations signed by the watcher for one (rollup, batch) that differ in root or
///               verdict, both verified with `pqcVerify` (0x0a01);
///           (b) anchor conflict: an attestation "honest" for a root other than the rollup creator's ML-DSA-87 anchor
///               recorded for that batch (AnchorVerifier / AnchorRegistry, not conflicted), or "wrong" for that root.
///         The reporter receives 10% of the whole stake (bonded and unbonding) and 90% goes to the burn address, so a
///         watcher gains nothing by reporting itself. A slashed watcher can never bond again here.
/// @dev The watcher's key is read once, at its first bond, from `pqcKeyStatus` (0x0a02: registered, ML-DSA-87,
///      possession proven) and pinned by hash. Attestations are checked against the registry key, which must still be
///      the pinned one. Slashing takes the key in calldata and checks it hashes to the pin, so rotating the key on
///      QoreChain after signing does not escape a slash. A bond leaves only after `unbondingDelay`, on the watcher's
///      own ML-DSA-87 signature of
///        "SETOFF/v1/unbond" ‖ u8 len ‖ chain_id ‖ this (20) ‖ watcher (20) ‖ u256 amount ‖ BE64(nonce)
///      and is paid to the watcher's address; it stays slashable until it is paid. Watchers are QoreChain accounts that
///      may have no EVM transactions: bonds can be funded by anyone, and every watcher action is a signature any
///      account may relay. Owner-less: the rollups whose anchors rule (b) reads are fixed at deployment.
contract WatchtowerBond {
    bytes internal constant ATTEST_PREFIX = "SETOFF/v1/attest";
    bytes internal constant UNBOND_PREFIX = "SETOFF/v1/unbond";
    uint8 public constant HONEST = 1;
    uint8 public constant WRONG = 2;
    address public constant BURN = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant REPORTER_SHARE_PERCENT = 10;
    uint256 public constant MAX_ROLLUPS = 8;

    struct Watcher {
        bytes32 keyHash; // pinned at the first bond
        uint256 bonded; // slashable, not unbonding
        uint256 unbonding; // slashable until withdrawn
        uint64 unbondReadyAt;
        uint64 unbondNonce;
        uint64 attestations;
        bool slashed;
    }

    struct Attestation {
        bytes stateRoot;
        uint8 verdict;
        uint64 at;
    }

    /// @notice A rollup whose creator anchors rule (b) reads: an AnchorVerifier for it and/or (registry, creator).
    struct RollupAnchors {
        string rollupId;
        address anchorVerifier;
        address registry;
        address creator;
    }

    string public chainId;
    uint64 public immutable unbondingDelay;
    uint256 public immutable minBond;

    RollupAnchors[] internal rollupSet;
    mapping(bytes32 => uint256) internal rollupIndex; // keccak(rollupId) -> index + 1

    mapping(address => Watcher) internal watchers;
    mapping(bytes32 => Attestation) internal attestations; // keccak(watcher, rollupId, batchIndex)
    address[] internal watcherList;

    uint256 public totalBonded; // bonded + unbonding, over all watchers
    uint256 public totalSlashed;
    uint64 public slashCount;
    uint256 private locked = 1;

    event Bonded(address indexed watcher, address indexed from, uint256 amount, uint256 bonded, bytes32 keyHash);
    event Attested(address indexed watcher, string rollupId, uint64 indexed batchIndex, bytes stateRoot, uint8 verdict);
    event UnbondRequested(address indexed watcher, uint256 amount, uint64 readyAt, uint64 nonce);
    event Withdrawn(address indexed watcher, uint256 amount);
    event Slashed(
        address indexed watcher,
        address indexed reporter,
        uint8 indexed rule, // 1 = equivocation, 2 = anchor conflict
        string rollupId,
        uint64 batchIndex,
        uint256 amount,
        uint256 reward
    );

    error Reentrancy();
    error StringTooLong();
    error BadRollupSet();
    error ZeroValue();
    error BelowMinBond(uint256 bonded, uint256 minimum);
    error WatcherSlashed(address watcher);
    error KeyChanged(address watcher);
    error NotBonded(address watcher);
    error BadVerdict(uint8 verdict);
    error BadSignature(address watcher);
    error AlreadyAttested(address watcher, uint64 batchIndex);
    error BadNonce(uint64 expected, uint64 given);
    error InsufficientBond(uint256 bonded, uint256 amount);
    error NothingUnbonding();
    error NotReady(uint64 readyAt);
    error BadKey();
    error NotEquivocation();
    error UnknownRollup(string rollupId);
    error NoAnchor(uint64 batchIndex);
    error AnchorConflicted(uint64 batchIndex);
    error ConsistentWithAnchor();
    error NothingToSlash(address watcher);
    error TransferFailed();

    modifier nonReentrant() {
        if (locked != 1) revert Reentrancy();
        locked = 2;
        _;
        locked = 1;
    }

    constructor(string memory chainId_, uint64 unbondingDelay_, uint256 minBond_, RollupAnchors[] memory rollups_) {
        if (bytes(chainId_).length > 255) revert StringTooLong();
        if (rollups_.length > MAX_ROLLUPS) revert BadRollupSet();
        for (uint256 i = 0; i < rollups_.length; i++) {
            RollupAnchors memory r = rollups_[i];
            bytes32 k = keccak256(bytes(r.rollupId));
            if (bytes(r.rollupId).length == 0 || bytes(r.rollupId).length > 255 || rollupIndex[k] != 0) revert BadRollupSet();
            if (r.anchorVerifier == address(0) && (r.registry == address(0) || r.creator == address(0))) revert BadRollupSet();
            if (r.registry != address(0) && r.creator == address(0)) revert BadRollupSet();
            rollupSet.push(r);
            rollupIndex[k] = i + 1;
        }
        chainId = chainId_;
        unbondingDelay = unbondingDelay_;
        minBond = minBond_;
    }

    // ---------------------------------------------------------------- messages

    /// @notice The exact bytes a watcher signs to attest `verdict` on `stateRoot` for batch `batchIndex` of `rollupId`.
    function attestMessage(string memory rollupId, uint64 batchIndex, bytes memory stateRoot, uint8 verdict)
        public
        view
        returns (bytes memory)
    {
        bytes memory c = bytes(chainId);
        bytes memory r = bytes(rollupId);
        if (r.length > 255 || stateRoot.length > 255) revert StringTooLong();
        return abi.encodePacked(
            ATTEST_PREFIX, uint8(c.length), c, uint8(r.length), r, batchIndex, uint8(stateRoot.length), stateRoot, verdict
        );
    }

    /// @notice The exact bytes a watcher signs to start unbonding `amountWei` with `nonce`.
    function unbondMessage(address watcher, uint256 amountWei, uint64 nonce) public view returns (bytes memory) {
        bytes memory c = bytes(chainId);
        return abi.encodePacked(UNBOND_PREFIX, uint8(c.length), c, address(this), watcher, amountWei, nonce);
    }

    // ---------------------------------------------------------------- bonds

    /// @notice Adds `msg.value` to `watcher`'s bond. Anyone may fund it; only the watcher's key can take it out. The
    ///         first bond pins the watcher's registry key (registered, ML-DSA-87, possession proven).
    function bond(address watcher) external payable {
        if (msg.value == 0) revert ZeroValue();
        Watcher storage w = watchers[watcher];
        if (w.slashed) revert WatcherSlashed(watcher);
        bytes32 h = keccak256(Pqc.keyOf(watcher));
        if (w.keyHash == bytes32(0)) {
            w.keyHash = h;
            watcherList.push(watcher);
        } else if (w.keyHash != h) {
            revert KeyChanged(watcher);
        }
        w.bonded += msg.value;
        if (w.bonded < minBond) revert BelowMinBond(w.bonded, minBond);
        totalBonded += msg.value;
        emit Bonded(watcher, msg.sender, msg.value, w.bonded, h);
    }

    /// @notice Starts the delay after which `amountWei` of `watcher`'s bond can be paid back to it. What is left bonded
    ///         must be 0 or at least `minBond`. Replaces nothing: one unbonding at a time, amounts add up.
    function requestUnbond(address watcher, uint256 amountWei, uint64 nonce, bytes calldata sig) external {
        Watcher storage w = watchers[watcher];
        if (w.slashed) revert WatcherSlashed(watcher);
        if (w.keyHash == bytes32(0)) revert NotBonded(watcher);
        if (nonce != w.unbondNonce) revert BadNonce(w.unbondNonce, nonce);
        if (amountWei == 0 || amountWei > w.bonded) revert InsufficientBond(w.bonded, amountWei);
        uint256 left = w.bonded - amountWei;
        if (left != 0 && left < minBond) revert BelowMinBond(left, minBond);
        if (!Pqc.verify(_registryKey(watcher, w), sig, unbondMessage(watcher, amountWei, nonce))) revert BadSignature(watcher);
        w.unbondNonce = nonce + 1;
        w.bonded = left;
        w.unbonding += amountWei;
        w.unbondReadyAt = uint64(block.timestamp) + unbondingDelay;
        emit UnbondRequested(watcher, amountWei, w.unbondReadyAt, nonce);
    }

    /// @notice Pays `watcher` what finished unbonding. Anyone may trigger it.
    function withdraw(address watcher) external nonReentrant {
        Watcher storage w = watchers[watcher];
        uint256 amount = w.unbonding;
        if (amount == 0) revert NothingUnbonding();
        if (block.timestamp < w.unbondReadyAt) revert NotReady(w.unbondReadyAt);
        w.unbonding = 0;
        totalBonded -= amount;
        emit Withdrawn(watcher, amount);
        _send(watcher, amount);
    }

    // ---------------------------------------------------------------- attestations

    /// @notice Records `watcher`'s signed verdict on a batch. The watcher must be bonded (at least `minBond`, not
    ///         slashed). One attestation per (watcher, rollup, batch): a second, different one is not recorded, it is
    ///         evidence for `slashEquivocation`.
    function attest(string calldata rollupId, uint64 batchIndex, bytes calldata stateRoot, uint8 verdict, address watcher, bytes calldata sig)
        external
    {
        if (verdict != HONEST && verdict != WRONG) revert BadVerdict(verdict);
        Watcher storage w = watchers[watcher];
        if (w.slashed) revert WatcherSlashed(watcher);
        if (w.bonded < minBond || w.bonded == 0) revert NotBonded(watcher);
        bytes32 k = attestationKey(watcher, rollupId, batchIndex);
        Attestation storage a = attestations[k];
        if (a.at != 0) revert AlreadyAttested(watcher, batchIndex);
        if (!Pqc.verify(_registryKey(watcher, w), sig, attestMessage(rollupId, batchIndex, stateRoot, verdict))) {
            revert BadSignature(watcher);
        }
        a.stateRoot = stateRoot;
        a.verdict = verdict;
        a.at = uint64(block.timestamp);
        w.attestations++;
        emit Attested(watcher, rollupId, batchIndex, stateRoot, verdict);
    }

    // ---------------------------------------------------------------- slashing

    /// @notice Rule (a): two attestations by `watcher` for one (rollup, batch) that differ in root or verdict.
    /// @param pubkey the watcher's ML-DSA-87 key (2,592 bytes; must hash to its pin), or empty to read the registry
    function slashEquivocation(
        address watcher,
        string calldata rollupId,
        uint64 batchIndex,
        bytes calldata rootA,
        uint8 verdictA,
        bytes calldata sigA,
        bytes calldata rootB,
        uint8 verdictB,
        bytes calldata sigB,
        bytes calldata pubkey
    ) external nonReentrant {
        if (verdictA != HONEST && verdictA != WRONG) revert BadVerdict(verdictA);
        if (verdictB != HONEST && verdictB != WRONG) revert BadVerdict(verdictB);
        if (verdictA == verdictB && keccak256(rootA) == keccak256(rootB)) revert NotEquivocation();
        bytes memory key = _pinnedKey(watcher, pubkey);
        if (!Pqc.verify(key, sigA, attestMessage(rollupId, batchIndex, rootA, verdictA))) revert BadSignature(watcher);
        if (!Pqc.verify(key, sigB, attestMessage(rollupId, batchIndex, rootB, verdictB))) revert BadSignature(watcher);
        _slash(watcher, 1, rollupId, batchIndex);
    }

    /// @notice Rule (b): `watcher` attested "honest" to a root that is not the creator's anchored root for the batch,
    ///         or "wrong" to the anchored root. The anchor must be recorded and not conflicted in every source the
    ///         rollup has (AnchorVerifier and/or AnchorRegistry), and the sources must agree.
    function slashAnchorConflict(
        address watcher,
        string calldata rollupId,
        uint64 batchIndex,
        bytes calldata stateRoot,
        uint8 verdict,
        bytes calldata sig,
        bytes calldata pubkey
    ) external nonReentrant {
        if (verdict != HONEST && verdict != WRONG) revert BadVerdict(verdict);
        bytes memory anchored = anchoredRoot(rollupId, batchIndex);
        bool matches = keccak256(anchored) == keccak256(stateRoot);
        if ((verdict == HONEST) == matches) revert ConsistentWithAnchor();
        if (!Pqc.verify(_pinnedKey(watcher, pubkey), sig, attestMessage(rollupId, batchIndex, stateRoot, verdict))) {
            revert BadSignature(watcher);
        }
        _slash(watcher, 2, rollupId, batchIndex);
    }

    // ---------------------------------------------------------------- views

    function attestationKey(address watcher, string memory rollupId, uint64 batchIndex) public pure returns (bytes32) {
        return keccak256(abi.encode(watcher, rollupId, batchIndex));
    }

    function attestationOf(address watcher, string calldata rollupId, uint64 batchIndex)
        external
        view
        returns (Attestation memory)
    {
        return attestations[attestationKey(watcher, rollupId, batchIndex)];
    }

    function watcherOf(address watcher) external view returns (Watcher memory) {
        return watchers[watcher];
    }

    /// @notice Every account that ever bonded here, in order of first bond.
    function watcherAccounts() external view returns (address[] memory) {
        return watcherList;
    }

    function rollups() external view returns (RollupAnchors[] memory) {
        return rollupSet;
    }

    /// @notice The creator's anchored state root for `batchIndex` of `rollupId`, as rule (b) reads it. Reverts when the
    ///         rollup is not configured, no source holds an anchor, a source latched a conflict, or the sources differ.
    function anchoredRoot(string calldata rollupId, uint64 batchIndex) public view returns (bytes memory root) {
        uint256 i = rollupIndex[keccak256(bytes(rollupId))];
        if (i == 0) revert UnknownRollup(rollupId);
        RollupAnchors storage r = rollupSet[i - 1];
        bool have;
        if (r.anchorVerifier != address(0)) {
            IAnchorVerifierView.Anchor memory a = IAnchorVerifierView(r.anchorVerifier).anchorAt(batchIndex);
            if (a.recordedAt != 0) {
                if (a.conflicted) revert AnchorConflicted(batchIndex);
                root = a.stateRoot;
                have = true;
            }
        }
        if (r.registry != address(0)) {
            (bytes memory s, uint64 at,, bool conflicted) = IAnchorRegistryView(r.registry).anchorOf(rollupId, r.creator, batchIndex);
            if (at != 0) {
                if (conflicted) revert AnchorConflicted(batchIndex);
                if (have && keccak256(s) != keccak256(root)) revert AnchorConflicted(batchIndex);
                root = s;
                have = true;
            }
        }
        if (!have) revert NoAnchor(batchIndex);
    }

    // ---------------------------------------------------------------- internal

    function _slash(address watcher, uint8 rule, string calldata rollupId, uint64 batchIndex) private {
        Watcher storage w = watchers[watcher];
        uint256 amount = w.bonded + w.unbonding;
        if (amount == 0) revert NothingToSlash(watcher);
        w.bonded = 0;
        w.unbonding = 0;
        w.slashed = true;
        totalBonded -= amount;
        totalSlashed += amount;
        slashCount++;
        uint256 reward = (amount * REPORTER_SHARE_PERCENT) / 100;
        emit Slashed(watcher, msg.sender, rule, rollupId, batchIndex, amount, reward);
        _send(msg.sender, reward);
        _send(BURN, amount - reward);
    }

    /// @dev The registry key of a bonded watcher, which must still be the one pinned at its first bond.
    function _registryKey(address watcher, Watcher storage w) private view returns (bytes memory key) {
        key = Pqc.keyOf(watcher);
        if (keccak256(key) != w.keyHash) revert KeyChanged(watcher);
    }

    /// @dev The key a slash is checked against: `pubkey` if given, else the registry's; either must hash to the pin.
    function _pinnedKey(address watcher, bytes calldata pubkey) private view returns (bytes memory key) {
        bytes32 pin = watchers[watcher].keyHash;
        if (pin == bytes32(0)) revert NotBonded(watcher);
        if (pubkey.length == 0) {
            key = Pqc.keyOf(watcher);
        } else {
            if (pubkey.length != Pqc.PUBLIC_KEY_LENGTH) revert BadKey();
            key = pubkey;
        }
        if (keccak256(key) != pin) revert KeyChanged(watcher);
    }

    function _send(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

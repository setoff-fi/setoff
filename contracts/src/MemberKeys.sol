// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pqc} from "./Pqc.sol";
import {INettingVerifier} from "./INettingVerifier.sol";

/// @notice What MemberKeys reads from a court: its pinned key hashes and its netting verifier (court v6+).
interface ICourtKeyPins {
    function keyHashOf(address account) external view returns (bytes32);

    function nettingVerifier() external view returns (address);
}

/// @notice The view a future court or verifier would read to learn which ML-DSA-87 key an account signs with for an
///         epoch. No deployed court or verifier (courts up to v9, NettingVerifiers up to V4) reads it yet.
interface IMemberKeys {
    /// @notice keccak256 of the key `account` signs with in `court` for `epoch`, for a statement proven at
    ///         `provenAt` (unix seconds; 0 = not proven yet, i.e. judged now). bytes32(0) if the account is unknown.
    function keyHashFor(address court, address account, uint64 epoch, uint64 provenAt) external view returns (bytes32);

    /// @notice Whether `pubkey` is that key and `sig` is its ML-DSA-87 signature of `message` (pqcVerify 0x0a01).
    function verifyAt(
        address court,
        address account,
        uint64 epoch,
        uint64 provenAt,
        bytes calldata pubkey,
        bytes calldata sig,
        bytes calldata message
    ) external view returns (bool);
}

/// @title MemberKeys
/// @notice Post-quantum key re-pinning for Setoff courts: a member, a watchtower or the operator that rotated its
///         ML-DSA-87 key on QoreChain (MsgRotatePQCKey) re-pins it here, per court, from an epoch on.
/// @dev Courts up to v9 (and NettingVerifiers up to V4) pin each account's key on first use and refuse any other key forever (`KeyChanged`), so a
///      rotated QoreChain key bricks the account in that court. This owner-less registry keeps, per (court, account),
///      the key pinned first (the court's own pin, or the registry key at enrolment) and an append-only list of
///      rotations. A rotation needs both:
///        1. the account's NEW key in QoreChain's PQC registry (`pqcKeyStatus` 0x0a02: registered, ML-DSA-87,
///           possession proven), which only the account can put there (hybrid-signed MsgRotatePQCKey);
///        2. the OLD key's ML-DSA-87 signature (`pqcVerify` 0x0a01) over
///           "SETOFF/v1/rotate" | court (20) | account (20) | oldKeyHash (32) | newKeyHash (32) | effectiveEpoch u64
///           (128 bytes), so the holder of the pinned key consents to the hand-over and to the epoch it starts at.
///      The old key's 2,592 bytes come in calldata (the chain no longer returns it) and must hash to the current pin.
///      A rotation cannot void what the old key already signed: its effective epoch must be above every epoch noted
///      proven for the court (`noteEpoch`) and above the previous rotation's, and a statement proven before the
///      rotation was recorded keeps being judged against the old key (`keyHashFor`'s `provenAt`). A key used before
///      for the same (court, account) is refused, so an old rotation message cannot be replayed (A->B->A).
///      Anyone may submit: members are native accounts without EVM transactions, and nothing depends on msg.sender.
contract MemberKeys is IMemberKeys {
    bytes internal constant ROTATE_PREFIX = "SETOFF/v1/rotate";
    /// @notice Length of a rotation message: tag 16 + court 20 + account 20 + two key hashes 64 + epoch 8.
    uint256 public constant ROTATE_MESSAGE_LENGTH = 128;
    /// @notice Most rotations kept per (court, account), which bounds every lookup.
    uint256 public constant MAX_ROTATIONS = 32;

    struct Rotation {
        uint64 effectiveEpoch;
        uint64 at;
        bytes32 keyHash;
    }

    /// @notice The key pinned first for (court, account): the court's own pin, or the registry key at enrolment.
    mapping(address => mapping(address => bytes32)) public baseKeyHashOf;
    mapping(address => mapping(address => Rotation[])) internal rotations;
    /// @notice Every key hash ever pinned for (court, account), which may not be pinned again.
    mapping(address => mapping(address => mapping(bytes32 => bool))) public keyUsed;
    /// @notice The highest epoch noted proven for a court: a rotation must take effect after it.
    mapping(address => uint64) public epochFloor;

    event Enrolled(address indexed court, address indexed account, bytes32 keyHash, bool fromCourtPin);
    event KeyRotated(
        address indexed court,
        address indexed account,
        bytes32 oldKeyHash,
        bytes32 newKeyHash,
        uint64 effectiveEpoch,
        uint256 index
    );
    event EpochNoted(address indexed court, uint64 epoch, bytes32 statementHash);

    error NotEnrolled(address court, address account);
    error BadOldKey();
    error OldKeyMismatch(bytes32 pinned, bytes32 given);
    error NotRotatedOnChain();
    error KeyReused(bytes32 keyHash);
    error EffectiveEpochTooEarly(uint64 effectiveEpoch, uint64 minimum);
    error BadOldKeySignature();
    error TooManyRotations();
    error NotProven(bytes32 statementHash);

    // ---------------------------------------------------------------- writes

    /// @notice Pins (court, account)'s first key here: the court's pin if it has one, else the account's current
    ///         registry key (pin on first use, as the court itself does). Idempotent; anyone may call.
    function enroll(address court, address account) public returns (bytes32 h) {
        h = baseKeyHashOf[court][account];
        if (h != bytes32(0)) return h;
        h = _courtPin(court, account);
        bool fromCourt = h != bytes32(0);
        if (!fromCourt) h = keccak256(Pqc.keyOf(account));
        baseKeyHashOf[court][account] = h;
        keyUsed[court][account][h] = true;
        emit Enrolled(court, account, h, fromCourt);
    }

    /// @notice Re-pins `account`'s key for `court` from `effectiveEpoch` on, to its current QoreChain registry key.
    /// @param oldKey the currently pinned ML-DSA-87 public key (2,592 bytes)
    /// @param oldSig its signature of `rotateMessage(court, account, keccak256(oldKey), newKeyHash, effectiveEpoch)`
    function rotate(address court, address account, bytes calldata oldKey, uint64 effectiveEpoch, bytes calldata oldSig)
        external
        returns (bytes32 newKeyHash)
    {
        if (baseKeyHashOf[court][account] == bytes32(0)) {
            // A court pin is the only base a rotation may start from implicitly; an unpinned account enrolls first.
            if (_courtPin(court, account) == bytes32(0)) revert NotEnrolled(court, account);
            enroll(court, account);
        }
        if (oldKey.length != Pqc.PUBLIC_KEY_LENGTH) revert BadOldKey();
        bytes32 cur = currentKeyHash(court, account);
        bytes32 oldKeyHash = keccak256(oldKey);
        if (oldKeyHash != cur) revert OldKeyMismatch(cur, oldKeyHash);

        // Proof of possession of the new key: QoreChain's registry holds it for this account.
        newKeyHash = keccak256(Pqc.keyOf(account));
        if (newKeyHash == cur) revert NotRotatedOnChain();
        if (keyUsed[court][account][newKeyHash]) revert KeyReused(newKeyHash);

        Rotation[] storage rs = rotations[court][account];
        uint256 n = rs.length;
        if (n >= MAX_ROTATIONS) revert TooManyRotations();
        uint64 minimum = epochFloor[court] + 1;
        if (n > 0 && rs[n - 1].effectiveEpoch + 1 > minimum) minimum = rs[n - 1].effectiveEpoch + 1;
        if (effectiveEpoch < minimum) revert EffectiveEpochTooEarly(effectiveEpoch, minimum);

        if (!Pqc.verify(oldKey, oldSig, rotateMessage(court, account, oldKeyHash, newKeyHash, effectiveEpoch))) {
            revert BadOldKeySignature();
        }
        rs.push(Rotation(effectiveEpoch, uint64(block.timestamp), newKeyHash));
        keyUsed[court][account][newKeyHash] = true;
        emit KeyRotated(court, account, oldKeyHash, newKeyHash, effectiveEpoch, n);
    }

    /// @notice Raises `court`'s epoch floor to the epoch of a statement its netting verifier proved. Anyone may call
    ///         (a creditor, a watchtower, the daemon): it only ever makes rotations take effect later.
    function noteEpoch(address court, bytes32 statementHash) external {
        (bool ok,, uint64 epoch,,) = INettingVerifier(ICourtKeyPins(court).nettingVerifier()).proven(statementHash);
        if (!ok) revert NotProven(statementHash);
        if (epoch > epochFloor[court]) {
            epochFloor[court] = epoch;
            emit EpochNoted(court, epoch, statementHash);
        }
    }

    // ---------------------------------------------------------------- views

    /// @notice "SETOFF/v1/rotate" | court (20) | account (20) | oldKeyHash (32) | newKeyHash (32) | effectiveEpoch u64.
    function rotateMessage(
        address court,
        address account,
        bytes32 oldKeyHash,
        bytes32 newKeyHash,
        uint64 effectiveEpoch
    ) public pure returns (bytes memory) {
        return abi.encodePacked(ROTATE_PREFIX, court, account, oldKeyHash, newKeyHash, effectiveEpoch);
    }

    /// @notice The key (court, account) rotates from next: the latest rotation's, else the base pin (or the court's).
    function currentKeyHash(address court, address account) public view returns (bytes32) {
        Rotation[] storage rs = rotations[court][account];
        if (rs.length > 0) return rs[rs.length - 1].keyHash;
        bytes32 b = baseKeyHashOf[court][account];
        return b != bytes32(0) ? b : _courtPin(court, account);
    }

    /// @inheritdoc IMemberKeys
    function keyHashFor(address court, address account, uint64 epoch, uint64 provenAt) public view returns (bytes32 h) {
        h = baseKeyHashOf[court][account];
        if (h == bytes32(0)) h = _courtPin(court, account);
        Rotation[] storage rs = rotations[court][account];
        for (uint256 i = 0; i < rs.length; i++) {
            Rotation storage r = rs[i];
            // Rotations are ordered by epoch and by time: the first that does not apply ends the walk.
            if (r.effectiveEpoch > epoch || (provenAt != 0 && provenAt <= r.at)) break;
            h = r.keyHash;
        }
    }

    /// @notice keyHashFor with the statement judged now.
    function keyHashAt(address court, address account, uint64 epoch) external view returns (bytes32) {
        return keyHashFor(court, account, epoch, 0);
    }

    /// @inheritdoc IMemberKeys
    function verifyAt(
        address court,
        address account,
        uint64 epoch,
        uint64 provenAt,
        bytes calldata pubkey,
        bytes calldata sig,
        bytes calldata message
    ) external view returns (bool) {
        bytes32 h = keyHashFor(court, account, epoch, provenAt);
        if (h == bytes32(0)) revert NotEnrolled(court, account);
        if (pubkey.length != Pqc.PUBLIC_KEY_LENGTH || keccak256(pubkey) != h) return false;
        return Pqc.verify(pubkey, sig, message);
    }

    function rotationCount(address court, address account) external view returns (uint256) {
        return rotations[court][account].length;
    }

    function rotationAt(address court, address account, uint256 i) external view returns (Rotation memory) {
        return rotations[court][account][i];
    }

    // ---------------------------------------------------------------- internal

    /// @dev The court's `keyHashOf(account)`, or 0 if `court` has no such view (an EOA, another contract).
    function _courtPin(address court, address account) private view returns (bytes32) {
        if (court.code.length == 0) return bytes32(0);
        (bool ok, bytes memory ret) = court.staticcall(abi.encodeCall(ICourtKeyPins.keyHashOf, (account)));
        if (!ok || ret.length < 32) return bytes32(0);
        return abi.decode(ret, (bytes32));
    }
}

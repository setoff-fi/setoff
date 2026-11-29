// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pqc} from "./Pqc.sol";
import {IMemberKeys} from "./MemberKeys.sol";

/// @notice The MemberKeys writes used here (the views are IMemberKeys).
interface IMemberKeysWrite is IMemberKeys {
    function enroll(address court, address account) external returns (bytes32);

    function noteEpoch(address court, bytes32 statementHash) external;
}

/// @title DebtorSignatures
/// @notice The ML-DSA-87 side of NettingVerifierV5 (court v10), kept in its own contract for the EVM code-size limit:
///         every signature NettingVerifierV5 checks is judged here against the key MemberKeys assigns the signer for
///         the epoch (docs/PROTOCOL.md §3.14), and the debtors' signatures over their obligations' leaves (§3.2) are
///         checked and recorded here before a proof.
///         - `attestLeaves(epoch, debtors, leaves, sigs)`: each debtor's ML-DSA-87 signature over
///           "SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch u64 | L, checked with pqcVerify through
///           MemberKeys.verifyAt under `keyHashFor(court, debtor, epoch, 0)`, recorded as (epoch, debtor, L) → the key
///           hash it was checked against. Anyone may submit (a signature only records what its signer signed).
///         - `verifyAt(account, epoch, sig, message)`: the same check for the operator's statement signature and the
///           members' cosign3 (NettingVerifierV5 calls it).
///         - `rememberKey(key)` / `keyOfHash(h)`: keys by hash, for a key the registry no longer returns (a rotated-out
///           key, still the one for earlier epochs). Storing a key grants nothing: a key is used only where MemberKeys
///           assigns its hash.
///         An account MemberKeys does not know yet for the court is enrolled there on first use (the court's own pin
///         if it has one, else the account's registry key), so first-use pinning lives in MemberKeys, where a rotation
///         can later re-pin it.
contract DebtorSignatures {
    bytes internal constant LEAF_PREFIX = "SETOFF/v2/leaf";

    string public chainId;
    string public rollupId;
    address public immutable court;
    IMemberKeysWrite public immutable memberKeys;

    /// @notice keccak256(abi.encode(epoch, debtor, leaf)) → the key hash the debtor's signature was checked against.
    mapping(bytes32 => bytes32) public attestedKeyHash;
    /// @notice ML-DSA-87 keys by keccak256, as data contracts (code = 0x00 ‖ key).
    mapping(bytes32 => address) public keyStore;

    event LeafAttested(uint64 indexed epoch, address indexed debtor, uint256 leaf, bytes32 keyHash);
    event KeyRemembered(bytes32 indexed keyHash);

    error LengthMismatch();
    error BadDebtorSignature(address debtor, uint256 leaf);
    error KeyUnknown(address account, bytes32 keyHash);
    error BadKey();
    error CreateFailed();

    constructor(string memory chainId_, string memory rollupId_, address court_, IMemberKeysWrite memberKeys_) {
        chainId = chainId_;
        rollupId = rollupId_;
        court = court_;
        memberKeys = memberKeys_;
    }

    /// @notice "SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch u64 | L: what a v2 obligation's debtor signs.
    function leafMessage(uint64 epoch, uint256 leaf) public view returns (bytes memory) {
        bytes memory c = bytes(chainId);
        bytes memory r = bytes(rollupId);
        return abi.encodePacked(LEAF_PREFIX, uint8(c.length), c, uint8(r.length), r, epoch, leaf);
    }

    function attestationId(uint64 epoch, address debtor, uint256 leaf) public pure returns (bytes32) {
        return keccak256(abi.encode(epoch, debtor, leaf));
    }

    /// @notice The key hash `account` signs with for `epoch` in the court, judged now (MemberKeys.keyHashFor; an
    ///         account MemberKeys does not know is enrolled there first).
    function keyHashFor(address account, uint64 epoch) public returns (bytes32 h) {
        h = memberKeys.keyHashFor(court, account, epoch, 0);
        if (h == bytes32(0)) h = memberKeys.enroll(court, account);
    }

    /// @notice Whether `sig` is `account`'s ML-DSA-87 signature of `message` under its key for `epoch` (MemberKeys
    ///         verifyAt, pqcVerify 0x0a01), and that key's hash.
    function verifyAt(address account, uint64 epoch, bytes memory sig, bytes memory message) public returns (bool ok, bytes32 h) {
        h = keyHashFor(account, epoch);
        if (sig.length != Pqc.SIGNATURE_LENGTH) return (false, h);
        ok = memberKeys.verifyAt(court, account, epoch, 0, _key(account, h), sig, message);
    }

    /// @notice Checks and records debtors' signatures over their obligations' leaves for `epoch`; a signature that
    ///         does not verify under the debtor's key for the epoch reverts the batch.
    function attestLeaves(uint64 epoch, address[] calldata debtors, uint256[] calldata leaves, bytes[] calldata sigs) external {
        if (debtors.length != leaves.length || leaves.length != sigs.length) revert LengthMismatch();
        for (uint256 i = 0; i < debtors.length; i++) {
            address d = debtors[i];
            (bool ok, bytes32 h) = verifyAt(d, epoch, sigs[i], leafMessage(epoch, leaves[i]));
            if (!ok) revert BadDebtorSignature(d, leaves[i]);
            attestedKeyHash[attestationId(epoch, d, leaves[i])] = h;
            emit LeafAttested(epoch, d, leaves[i], h);
        }
    }

    /// @notice The key hash the attestation of (epoch, debtor, leaf) was checked against, and the debtor's key hash
    ///         for the epoch now (equal when the attestation is current).
    function attestation(uint64 epoch, address debtor, uint256 leaf) external returns (bytes32 attested, bytes32 current) {
        attested = attestedKeyHash[attestationId(epoch, debtor, leaf)];
        if (attested != bytes32(0)) current = keyHashFor(debtor, epoch);
    }

    function rememberKey(bytes calldata key) external returns (bytes32 h) {
        if (key.length != Pqc.PUBLIC_KEY_LENGTH) revert BadKey();
        h = keccak256(key);
        if (keyStore[h] == address(0)) {
            bytes memory init = abi.encodePacked(hex"61", uint16(key.length + 1), hex"80600a3d393df3", hex"00", key);
            address a;
            assembly {
                a := create(0, add(init, 32), mload(init))
            }
            if (a == address(0)) revert CreateFailed();
            keyStore[h] = a;
        }
        emit KeyRemembered(h);
    }

    function keyOfHash(bytes32 h) public view returns (bytes memory key) {
        address a = keyStore[h];
        if (a == address(0)) return key;
        key = new bytes(Pqc.PUBLIC_KEY_LENGTH);
        assembly {
            extcodecopy(a, add(key, 32), 1, 2592)
        }
    }

    function _key(address account, bytes32 h) internal view returns (bytes memory key) {
        key = Pqc.keyOf(account);
        if (keccak256(key) == h) return key;
        key = keyOfHash(h);
        if (key.length == 0) revert KeyUnknown(account, h);
    }
}

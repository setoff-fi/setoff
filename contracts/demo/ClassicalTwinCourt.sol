// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ClassicalTwinCourt
/// @notice DEMO ONLY. A deliberately classical twin of the ClearingCourt's margin withdrawal, used to show on testnet
///         what an attacker who can derive a private key from a public key (a large quantum computer running Shor's
///         algorithm) does to a contract that trusts secp256k1. A withdrawal is authorised by `ecrecover` over an
///         EIP-191 message; the ClearingCourt authorises the same action only with the member's ML-DSA-87 signature.
contract ClassicalTwinCourt {
    mapping(address => uint256) public marginOf;
    mapping(address => uint64) public nonceOf;

    event MarginDeposited(address indexed member, uint256 amount);
    event Withdrawn(address indexed member, address indexed to, uint256 amount, uint64 nonce);

    error BadNonce(uint64 expected);
    error BadSignature();
    error InsufficientMargin();
    error TransferFailed();

    function depositMargin(address member) external payable {
        marginOf[member] += msg.value;
        emit MarginDeposited(member, msg.value);
    }

    /// @notice The digest a member signs (EIP-191 personal message over the withdrawal fields).
    function digest(address member, uint256 amount, address to, uint64 nonce) public view returns (bytes32) {
        bytes32 h = keccak256(abi.encode("SETOFF-TWIN/withdraw", block.chainid, address(this), member, amount, to, nonce));
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
    }

    /// @notice Pays `amount` of `member`'s margin to `to` if `member`'s secp256k1 key signed it. Anyone may submit.
    function withdraw(address member, uint256 amount, address to, uint64 nonce, uint8 v, bytes32 r, bytes32 s) external {
        uint64 expected = nonceOf[member];
        if (nonce != expected) revert BadNonce(expected);
        address signer = ecrecover(digest(member, amount, to, nonce), v, r, s);
        if (signer == address(0) || signer != member) revert BadSignature();
        if (amount > marginOf[member]) revert InsufficientMargin();
        nonceOf[member] = expected + 1;
        marginOf[member] -= amount;
        emit Withdrawn(member, to, amount, nonce);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title SetoffCodec
/// @notice Parses and builds the Setoff v1 messages of docs/PROTOCOL.md (§3.4 statement, §3.5 co-signature,
///         §3.6 payment attestation). Integers are big-endian; `H` is SHA-256.
library SetoffCodec {
    bytes internal constant STATEMENT_PREFIX = "SETOFF/v1/stmt";
    bytes internal constant COSIGN_PREFIX = "SETOFF/v1/cosign";
    bytes internal constant COSIGN2_PREFIX = "SETOFF/v1/cosign2";
    bytes internal constant COSIGN3_PREFIX = "SETOFF/v1/cosign3";
    bytes internal constant PAID_PREFIX = "SETOFF/v1/paid";
    bytes internal constant WITHDRAW_PREFIX = "SETOFF/v1/withdraw";
    bytes internal constant BONDOUT_PREFIX = "SETOFF/v1/bondout";

    /// One payment of a statement's plan, `amount` in uqor.
    struct Payment {
        address debtor;
        address creditor;
        uint64 amount;
    }

    struct Statement {
        bytes chainId;
        bytes rollupId;
        uint64 epoch;
        uint64 settleBy;
        bytes32 obligationsHash;
        uint32 count;
        Payment[] payments;
    }

    struct Paid {
        bytes32 statementHash;
        uint8 index;
        uint64 batchIndex;
    }

    error Malformed();

    /// @notice SHA-256 of `data` (the protocol's `H`).
    function h(bytes memory data) internal pure returns (bytes32) {
        return sha256(data);
    }

    function parseStatement(bytes memory s) internal pure returns (Statement memory st) {
        uint256 p = _expectPrefix(s, STATEMENT_PREFIX);
        (st.chainId, p) = _readStr8(s, p);
        (st.rollupId, p) = _readStr8(s, p);
        st.epoch = uint64(_readUint(s, p, 8));
        p += 8;
        st.settleBy = uint64(_readUint(s, p, 8));
        p += 8;
        st.obligationsHash = bytes32(_readUint(s, p, 32));
        p += 32;
        st.count = uint32(_readUint(s, p, 4));
        p += 4;
        uint256 n = _readUint(s, p, 1);
        p += 1;
        if (s.length != p + n * 48) revert Malformed();
        st.payments = new Payment[](n);
        for (uint256 i = 0; i < n; i++) {
            st.payments[i] = Payment({
                debtor: address(uint160(_readUint(s, p, 20))),
                creditor: address(uint160(_readUint(s, p + 20, 20))),
                amount: uint64(_readUint(s, p + 40, 8))
            });
            p += 48;
        }
    }

    function encodeStatement(Statement memory st) internal pure returns (bytes memory out) {
        if (st.chainId.length > 255 || st.rollupId.length > 255 || st.payments.length > 255) revert Malformed();
        out = abi.encodePacked(
            STATEMENT_PREFIX,
            uint8(st.chainId.length),
            st.chainId,
            uint8(st.rollupId.length),
            st.rollupId,
            st.epoch,
            st.settleBy,
            st.obligationsHash,
            st.count,
            uint8(st.payments.length)
        );
        for (uint256 i = 0; i < st.payments.length; i++) {
            Payment memory pay = st.payments[i];
            out = abi.encodePacked(out, pay.debtor, pay.creditor, pay.amount);
        }
    }

    /// @notice `"SETOFF/v1/cosign" | court (20) | H(statement)` (§3.5): a co-signature counts in one court only.
    function cosignMessage(address court, bytes32 statementHash) internal pure returns (bytes memory) {
        return abi.encodePacked(COSIGN_PREFIX, court, statementHash);
    }

    /// @notice `"SETOFF/v1/cosign2" | court (20) | H(statement) | C (32) | members[4] (4 × 20) | imageId (32)` (§3.5,
    ///         court v7): the member's agreement to the statement and its attestation that C commits to the obligations
    ///         it opened, the slots meaning these addresses in this order, for the RISC Zero guest `imageId`.
    ///         NettingVerifierV2 requires it from every listed member, court v7 from the debtor.
    function cosign2Message(address court, bytes32 statementHash, uint256 commitment, address[4] memory members, bytes32 imageId)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodePacked(
            COSIGN2_PREFIX, court, statementHash, commitment, members[0], members[1], members[2], members[3], imageId
        );
    }

    /// @notice `"SETOFF/v1/cosign3" | court (20) | H(statement) | C (32) | members[8] (8 × 20) | imageId (32)` (§3.5,
    ///         court v8): cosign2 for NettingVerifierV3's eight member slots (293 bytes, a distinct tag and length).
    ///         NettingVerifierV3 requires it from every listed member, court v8 from the debtor.
    function cosign3Message(address court, bytes32 statementHash, uint256 commitment, address[8] memory members, bytes32 imageId)
        internal
        pure
        returns (bytes memory)
    {
        bytes memory ms = abi.encodePacked(members[0], members[1], members[2], members[3]);
        ms = abi.encodePacked(ms, members[4], members[5], members[6], members[7]);
        return abi.encodePacked(COSIGN3_PREFIX, court, statementHash, commitment, ms, imageId);
    }

    /// @notice `"SETOFF/v1/paid" | H(statement) | index u8 | batchIndex u64`.
    function encodePaid(Paid memory pd) internal pure returns (bytes memory) {
        return abi.encodePacked(PAID_PREFIX, pd.statementHash, pd.index, pd.batchIndex);
    }

    /// @notice `"SETOFF/v1/withdraw" | str8 chainId | str8 rollupId | court (20) | member (20) | amountWei (32, BE)
    ///         | nonce u64` (§3.8): a member's request to withdraw margin.
    function withdrawMessage(
        bytes memory chainId,
        bytes memory rollupId,
        address court,
        address member,
        uint256 amountWei,
        uint64 nonce
    ) internal pure returns (bytes memory) {
        if (chainId.length > 255 || rollupId.length > 255) revert Malformed();
        return abi.encodePacked(
            WITHDRAW_PREFIX, uint8(chainId.length), chainId, uint8(rollupId.length), rollupId, court, member, amountWei, nonce
        );
    }

    /// @notice `"SETOFF/v1/bondout" | str8 chainId | str8 rollupId | court (20) | amountWei (32, BE) | nonce u64`
    ///         (§3.8): the operator's request to withdraw bond.
    function bondOutMessage(bytes memory chainId, bytes memory rollupId, address court, uint256 amountWei, uint64 nonce)
        internal
        pure
        returns (bytes memory)
    {
        if (chainId.length > 255 || rollupId.length > 255) revert Malformed();
        return abi.encodePacked(
            BONDOUT_PREFIX, uint8(chainId.length), chainId, uint8(rollupId.length), rollupId, court, amountWei, nonce
        );
    }

    function parsePaid(bytes memory m) internal pure returns (Paid memory pd) {
        uint256 p = _expectPrefix(m, PAID_PREFIX);
        if (m.length != p + 41) revert Malformed();
        pd.statementHash = bytes32(_readUint(m, p, 32));
        pd.index = uint8(_readUint(m, p + 32, 1));
        pd.batchIndex = uint64(_readUint(m, p + 33, 8));
    }

    function _expectPrefix(bytes memory s, bytes memory prefix) private pure returns (uint256) {
        if (s.length < prefix.length) revert Malformed();
        for (uint256 i = 0; i < prefix.length; i++) {
            if (s[i] != prefix[i]) revert Malformed();
        }
        return prefix.length;
    }

    function _readStr8(bytes memory s, uint256 p) private pure returns (bytes memory str, uint256 next) {
        uint256 len = _readUint(s, p, 1);
        p += 1;
        if (s.length < p + len) revert Malformed();
        str = new bytes(len);
        for (uint256 i = 0; i < len; i++) {
            str[i] = s[p + i];
        }
        next = p + len;
    }

    /// @dev Reads `size` (1..32) big-endian bytes at offset `p`.
    function _readUint(bytes memory s, uint256 p, uint256 size) private pure returns (uint256 v) {
        if (s.length < p + size) revert Malformed();
        assembly {
            v := shr(sub(256, mul(size, 8)), mload(add(add(s, 32), p)))
        }
    }
}

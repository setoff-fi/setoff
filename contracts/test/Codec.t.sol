// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// @dev Exposes the library so malformed input can be checked with expectRevert.
contract CodecHarness {
    function parseStatement(bytes memory s) external pure returns (SetoffCodec.Statement memory) {
        return SetoffCodec.parseStatement(s);
    }

    function parsePaid(bytes memory m) external pure returns (SetoffCodec.Paid memory) {
        return SetoffCodec.parsePaid(m);
    }
}

contract CodecTest is Test {
    CodecHarness internal codec = new CodecHarness();

    /// A statement built byte by byte from PROTOCOL.md §3.4, independent of encodeStatement.
    function test_statementVector() public view {
        address d = address(0x1111111111111111111111111111111111111111);
        address c = address(0x2222222222222222222222222222222222222222);
        bytes memory raw = abi.encodePacked(
            "SETOFF/v1/stmt",
            hex"0f",
            "qorechain-diana",
            hex"08",
            "setoff-1",
            hex"0000000000000003", // epoch 3
            hex"0000000067890000", // settleBy
            bytes32(uint256(0xbeef)),
            hex"0000000a", // 10 obligations
            hex"01",
            d,
            c,
            hex"00000000004c4b40" // 5 QOR in uqor
        );
        SetoffCodec.Statement memory st = codec.parseStatement(raw);
        assertEq(string(st.chainId), "qorechain-diana");
        assertEq(string(st.rollupId), "setoff-1");
        assertEq(st.epoch, 3);
        assertEq(st.settleBy, 0x67890000);
        assertEq(st.obligationsHash, bytes32(uint256(0xbeef)));
        assertEq(st.count, 10);
        assertEq(st.payments.length, 1);
        assertEq(st.payments[0].debtor, d);
        assertEq(st.payments[0].creditor, c);
        assertEq(st.payments[0].amount, 5_000_000);
        assertEq(SetoffCodec.encodeStatement(st), raw);
    }

    function test_cosignAndPaidVectors() public view {
        bytes32 hsh = bytes32(uint256(0x1234));
        address courtAddr = address(0x1234567890AbcdEF1234567890aBcdef12345678);
        assertEq(SetoffCodec.cosignMessage(courtAddr, hsh), abi.encodePacked("SETOFF/v1/cosign", courtAddr, hsh));
        bytes memory paid = abi.encodePacked("SETOFF/v1/paid", hsh, hex"02", hex"0000000000000011");
        SetoffCodec.Paid memory pd = codec.parsePaid(paid);
        assertEq(pd.statementHash, hsh);
        assertEq(pd.index, 2);
        assertEq(pd.batchIndex, 17);
        assertEq(SetoffCodec.encodePaid(pd), paid);
    }

    function testFuzz_statementRoundTrip(
        bytes memory chain,
        bytes memory rollup,
        uint64 epoch,
        uint64 settleBy,
        bytes32 obligationsHash,
        uint32 count,
        address[4] memory parties,
        uint64[2] memory amounts,
        uint8 n
    ) public view {
        vm.assume(chain.length < 256 && rollup.length < 256);
        n = n % 3;
        SetoffCodec.Payment[] memory pays = new SetoffCodec.Payment[](n);
        for (uint256 i = 0; i < n; i++) {
            pays[i] = SetoffCodec.Payment(parties[2 * i], parties[2 * i + 1], amounts[i]);
        }
        SetoffCodec.Statement memory st =
            SetoffCodec.Statement(chain, rollup, epoch, settleBy, obligationsHash, count, pays);
        bytes memory raw = SetoffCodec.encodeStatement(st);
        SetoffCodec.Statement memory back = codec.parseStatement(raw);
        assertEq(back.chainId, chain);
        assertEq(back.rollupId, rollup);
        assertEq(back.epoch, epoch);
        assertEq(back.settleBy, settleBy);
        assertEq(back.obligationsHash, obligationsHash);
        assertEq(back.count, count);
        assertEq(back.payments.length, n);
        for (uint256 i = 0; i < n; i++) {
            assertEq(back.payments[i].debtor, pays[i].debtor);
            assertEq(back.payments[i].creditor, pays[i].creditor);
            assertEq(back.payments[i].amount, pays[i].amount);
        }
        assertEq(SetoffCodec.encodeStatement(back), raw);
    }

    function testFuzz_paidRoundTrip(bytes32 hsh, uint8 index, uint64 batchIndex) public view {
        bytes memory raw = SetoffCodec.encodePaid(SetoffCodec.Paid(hsh, index, batchIndex));
        SetoffCodec.Paid memory back = codec.parsePaid(raw);
        assertEq(back.statementHash, hsh);
        assertEq(back.index, index);
        assertEq(back.batchIndex, batchIndex);
    }

    function test_rejectsWrongPrefix() public {
        vm.expectRevert(SetoffCodec.Malformed.selector);
        codec.parseStatement(abi.encodePacked("SETOFF/v1/stmX", hex"00", hex"00"));
    }

    function test_rejectsTruncatedStatement() public {
        SetoffCodec.Payment[] memory pays = new SetoffCodec.Payment[](1);
        pays[0] = SetoffCodec.Payment(address(1), address(2), 3);
        bytes memory raw = SetoffCodec.encodeStatement(
            SetoffCodec.Statement(bytes("c"), bytes("r"), 1, 2, bytes32(0), 1, pays)
        );
        bytes memory cut = new bytes(raw.length - 1);
        for (uint256 i = 0; i < cut.length; i++) {
            cut[i] = raw[i];
        }
        vm.expectRevert(SetoffCodec.Malformed.selector);
        codec.parseStatement(cut);
    }

    function test_rejectsTrailingBytes() public {
        bytes memory raw = SetoffCodec.encodeStatement(
            SetoffCodec.Statement(bytes("c"), bytes("r"), 1, 2, bytes32(0), 0, new SetoffCodec.Payment[](0))
        );
        vm.expectRevert(SetoffCodec.Malformed.selector);
        codec.parseStatement(abi.encodePacked(raw, hex"00"));
    }

    function test_rejectsBadPaidLength() public {
        vm.expectRevert(SetoffCodec.Malformed.selector);
        codec.parsePaid(abi.encodePacked("SETOFF/v1/paid", bytes32(0), hex"01"));
    }
}

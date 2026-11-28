// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ClassicalTwinCourt} from "../demo/ClassicalTwinCourt.sol";

contract ClassicalTwinTest is Test {
    ClassicalTwinCourt twin;
    uint256 constant KEY = 0xA11CE;
    address member;

    function setUp() public {
        twin = new ClassicalTwinCourt();
        member = vm.addr(KEY);
        twin.depositMargin{value: 5 ether}(member);
    }

    function _sig(uint256 key, uint256 amount, address to, uint64 nonce) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        (v, r, s) = vm.sign(key, twin.digest(member, amount, to, nonce));
    }

    function test_anyoneHoldingTheClassicalKeyMovesTheMargin() public {
        address thief = address(0xBEEF);
        (uint8 v, bytes32 r, bytes32 s) = _sig(KEY, 5 ether, thief, 0);
        twin.withdraw(member, 5 ether, thief, 0, v, r, s);
        assertEq(thief.balance, 5 ether);
        assertEq(twin.marginOf(member), 0);
    }

    function test_otherKeyRefused() public {
        (uint8 v, bytes32 r, bytes32 s) = _sig(0xB0B, 1 ether, address(1), 0);
        vm.expectRevert(ClassicalTwinCourt.BadSignature.selector);
        twin.withdraw(member, 1 ether, address(1), 0, v, r, s);
    }

    function test_replayRefused() public {
        (uint8 v, bytes32 r, bytes32 s) = _sig(KEY, 1 ether, member, 0);
        twin.withdraw(member, 1 ether, member, 0, v, r, s);
        vm.expectRevert(abi.encodeWithSelector(ClassicalTwinCourt.BadNonce.selector, uint64(1)));
        twin.withdraw(member, 1 ether, member, 0, v, r, s);
    }
}

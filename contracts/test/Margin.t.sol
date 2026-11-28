// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";

contract MarginTest is Base {
    function test_depositAddsMargin() public {
        deposit(alice, 3 ether);
        deposit(alice, 2 ether);
        assertEq(court.marginOf(alice), 5 ether);
        assertEq(court.totalMargin(), 5 ether);
    }

    function test_zeroDepositReverts() public {
        vm.prank(alice);
        vm.expectRevert(ClearingCourt.ZeroAmount.selector);
        court.depositMargin{value: 0}();
    }

    function test_directTransferReverts() public {
        vm.prank(alice);
        (bool ok,) = address(court).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function test_withdrawAfterDelay() public {
        deposit(alice, 5 ether);
        vm.prank(alice);
        court.requestWithdrawal(2 ether);
        vm.warp(block.timestamp + DELAY);
        uint256 before = alice.balance;
        vm.prank(alice);
        court.withdrawMargin();
        assertEq(alice.balance - before, 2 ether);
        assertEq(court.marginOf(alice), 3 ether);
        assertEq(court.totalMargin(), 3 ether);
    }

    function test_withdrawBeforeDelayReverts() public {
        deposit(alice, 5 ether);
        vm.prank(alice);
        court.requestWithdrawal(2 ether);
        vm.warp(block.timestamp + DELAY - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.WithdrawalNotReady.selector, uint64(block.timestamp + 1)));
        court.withdrawMargin();
    }

    function test_withdrawWithoutRequestReverts() public {
        deposit(alice, 5 ether);
        vm.prank(alice);
        vm.expectRevert(ClearingCourt.NoPendingWithdrawal.selector);
        court.withdrawMargin();
    }

    function test_requestMoreThanMarginReverts() public {
        deposit(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(ClearingCourt.InsufficientMargin.selector);
        court.requestWithdrawal(2 ether);
    }

    function test_openClaimBlocksWithdrawal() public {
        deposit(alice, 10 ether);
        vm.prank(alice);
        court.requestWithdrawal(10 ether);

        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory stmt = statementFor(1, settleBy, defaultPlan());
        bytes memory opSig = sign(operator, stmt);
        bytes memory co = cosign(alice, stmt);
        vm.warp(settleBy + 1);
        vm.prank(bob);
        bytes32 id = court.claim(stmt, opSig, co, 0);

        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.OpenClaims.selector, uint256(1)));
        court.withdrawMargin();

        // The claim is paid first; the withdrawal then gets what is left.
        court.execute(id);
        uint256 before = alice.balance;
        vm.prank(alice);
        court.withdrawMargin();
        assertEq(alice.balance - before, 5 ether);
        assertEq(court.marginOf(alice), 0);
    }

    function test_marginStaysClaimableDuringDelay() public {
        deposit(alice, 10 ether);
        vm.prank(alice);
        court.requestWithdrawal(10 ether);
        assertEq(court.marginOf(alice), 10 ether);
    }
}

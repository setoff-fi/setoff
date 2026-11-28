// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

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
        court.depositMargin{value: 0}(alice);
    }

    function test_directTransferReverts() public {
        vm.prank(alice);
        (bool ok,) = address(court).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function test_withdrawAfterDelay() public {
        deposit(alice, 5 ether);
        requestWithdrawalFor(alice, 2 ether);
        vm.warp(block.timestamp + DELAY);
        uint256 before = alice.balance;
        vm.prank(alice);
        court.withdrawMargin(alice);
        assertEq(alice.balance - before, 2 ether);
        assertEq(court.marginOf(alice), 3 ether);
        assertEq(court.totalMargin(), 3 ether);
    }

    function test_withdrawBeforeDelayReverts() public {
        deposit(alice, 5 ether);
        requestWithdrawalFor(alice, 2 ether);
        vm.warp(block.timestamp + DELAY - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.WithdrawalNotReady.selector, uint64(block.timestamp + 1)));
        court.withdrawMargin(alice);
    }

    function test_withdrawWithoutRequestReverts() public {
        deposit(alice, 5 ether);
        vm.prank(alice);
        vm.expectRevert(ClearingCourt.NoPendingWithdrawal.selector);
        court.withdrawMargin(alice);
    }

    function test_requestMoreThanMarginReverts() public {
        deposit(alice, 1 ether);
        bytes memory sig = sign(alice, withdrawMessage(alice, 2 ether, 0));
        vm.expectRevert(ClearingCourt.InsufficientMargin.selector);
        court.requestWithdrawal(alice, 2 ether, 0, sig);
    }

    function test_openClaimBlocksWithdrawal() public {
        deposit(alice, 10 ether);
        requestWithdrawalFor(alice, 10 ether);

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
        court.withdrawMargin(alice);

        // The claim is paid first; the withdrawal then gets what is left.
        court.execute(id);
        uint256 before = alice.balance;
        vm.prank(alice);
        court.withdrawMargin(alice);
        assertEq(alice.balance - before, 5 ether);
        assertEq(court.marginOf(alice), 0);
    }

    function test_marginStaysClaimableDuringDelay() public {
        deposit(alice, 10 ether);
        requestWithdrawalFor(alice, 10 ether);
        assertEq(court.marginOf(alice), 10 ether);
    }

    function test_anyoneFundsAMember() public {
        vm.prank(mallory);
        court.depositMargin{value: 4 ether}(alice);
        assertEq(court.marginOf(alice), 4 ether);
        assertEq(court.marginOf(mallory), 0);
    }

    function test_withdrawalPaysTheMemberNotTheRelayer() public {
        deposit(alice, 5 ether);
        requestWithdrawalFor(alice, 5 ether);
        vm.warp(block.timestamp + DELAY);
        uint256 a0 = alice.balance;
        uint256 m0 = mallory.balance;
        vm.prank(mallory);
        court.withdrawMargin(alice);
        assertEq(alice.balance - a0, 5 ether);
        assertEq(mallory.balance, m0);
        assertEq(court.withdrawNonce(alice), 1);
    }

    function test_withdrawalSignedByAnotherKeyReverts() public {
        deposit(alice, 5 ether);
        bytes memory sig = sign(mallory, withdrawMessage(alice, 5 ether, 0));
        vm.expectRevert(ClearingCourt.BadMemberSignature.selector);
        court.requestWithdrawal(alice, 5 ether, 0, sig);
    }

    function test_withdrawalForOtherAmountReverts() public {
        deposit(alice, 5 ether);
        bytes memory sig = sign(alice, withdrawMessage(alice, 1 ether, 0));
        vm.expectRevert(ClearingCourt.BadMemberSignature.selector);
        court.requestWithdrawal(alice, 5 ether, 0, sig);
    }

    function test_withdrawalReplayReverts() public {
        deposit(alice, 5 ether);
        bytes memory sig = sign(alice, withdrawMessage(alice, 1 ether, 0));
        court.requestWithdrawal(alice, 1 ether, 0, sig);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.BadNonce.selector, uint64(1)));
        court.requestWithdrawal(alice, 1 ether, 0, sig);
    }

    function test_withdrawalWithFutureNonceReverts() public {
        deposit(alice, 5 ether);
        bytes memory sig = sign(alice, withdrawMessage(alice, 1 ether, 3));
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.BadNonce.selector, uint64(0)));
        court.requestWithdrawal(alice, 1 ether, 3, sig);
    }

    function test_withdrawalSignedForAnotherCourtReverts() public {
        deposit(alice, 5 ether);
        bytes memory message =
            SetoffCodec.withdrawMessage(bytes(CHAIN), bytes(ROLLUP), address(0xC0FFEE), alice, 1 ether, 0);
        bytes memory sig = sign(alice, message);
        vm.expectRevert(ClearingCourt.BadMemberSignature.selector);
        court.requestWithdrawal(alice, 1 ether, 0, sig);
    }

    function test_withdrawalSignedForAnotherRollupReverts() public {
        deposit(alice, 5 ether);
        bytes memory message =
            SetoffCodec.withdrawMessage(bytes(CHAIN), bytes("setoff-2"), address(court), alice, 1 ether, 0);
        bytes memory sig = sign(alice, message);
        vm.expectRevert(ClearingCourt.BadMemberSignature.selector);
        court.requestWithdrawal(alice, 1 ether, 0, sig);
    }
}

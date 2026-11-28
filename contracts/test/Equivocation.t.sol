// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

contract EquivocationTest is Base {
    bytes internal a;
    bytes internal b;

    function setUp() public override {
        super.setUp();
        vm.prank(operator);
        court.bondOperator{value: 50 ether}();
        a = statementFor(4, 1000, defaultPlan());
        SetoffCodec.Payment[] memory other = defaultPlan();
        other[0].amount = 1; // the same epoch, a different plan
        b = statementFor(4, 1000, other);
    }

    function test_anyoneFundsTheOperatorBond() public {
        vm.prank(alice);
        court.bondOperator{value: 1 ether}();
        assertEq(court.bond(), 51 ether);
    }

    function test_bondWithdrawalAfterDelayPaysOperator() public {
        bytes memory sig = sign(operator, bondOutMessage(20 ether, 0));
        vm.prank(mallory);
        court.requestBondWithdrawal(20 ether, 0, sig);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.WithdrawalNotReady.selector, uint64(block.timestamp + DELAY)));
        court.withdrawBond();
        vm.warp(block.timestamp + DELAY);
        uint256 before = operator.balance;
        vm.prank(mallory);
        court.withdrawBond();
        assertEq(operator.balance - before, 20 ether);
        assertEq(court.bond(), 30 ether);
        assertEq(court.bondNonce(), 1);
    }

    function test_bondWithdrawalNeedsOperatorSignature() public {
        bytes memory sig = sign(mallory, bondOutMessage(20 ether, 0));
        vm.expectRevert(ClearingCourt.BadOperatorSignature.selector);
        court.requestBondWithdrawal(20 ether, 0, sig);
    }

    function test_bondWithdrawalReplayReverts() public {
        bytes memory sig = sign(operator, bondOutMessage(10 ether, 0));
        court.requestBondWithdrawal(10 ether, 0, sig);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.BadNonce.selector, uint64(1)));
        court.requestBondWithdrawal(10 ether, 0, sig);
    }

    function test_bondWithdrawalOverBondReverts() public {
        bytes memory sig = sign(operator, bondOutMessage(51 ether, 0));
        vm.expectRevert(ClearingCourt.InsufficientBond.selector);
        court.requestBondWithdrawal(51 ether, 0, sig);
    }

    function test_slashDuringPendingBondWithdrawalTakesEverything() public {
        bytes memory sig = sign(operator, bondOutMessage(50 ether, 0));
        court.requestBondWithdrawal(50 ether, 0, sig);
        bytes memory sigA = sign(operator, a);
        bytes memory sigB = sign(operator, b);
        uint256 before = mallory.balance;
        uint256 burnBefore = court.BURN().balance;
        vm.prank(mallory);
        court.slashEquivocation(a, sigA, b, sigB);
        assertEq(mallory.balance - before, 5 ether, "reporter gets 10%");
        assertEq(court.BURN().balance - burnBefore, 45 ether, "90% burned");
        assertEq(court.bond(), 0);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(ClearingCourt.NoPendingWithdrawal.selector);
        court.withdrawBond();
        assertEq(address(court).balance, court.totalMargin());
    }

    function test_slashPaysReporter() public {
        bytes memory sigA = sign(operator, a);
        bytes memory sigB = sign(operator, b);
        uint256 before = mallory.balance;
        uint256 burnBefore = court.BURN().balance;
        vm.prank(mallory);
        court.slashEquivocation(a, sigA, b, sigB);
        assertEq(mallory.balance - before, 5 ether, "reporter gets 10%");
        assertEq(court.BURN().balance - burnBefore, 45 ether, "90% burned");
        assertEq(court.bond(), 0);
        assertEq(address(court).balance, court.totalMargin());
    }

    function test_secondSlashHasNothingLeft() public {
        bytes memory sigA = sign(operator, a);
        bytes memory sigB = sign(operator, b);
        vm.prank(mallory);
        court.slashEquivocation(a, sigA, b, sigB);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.AlreadySlashed.selector, uint64(4)));
        court.slashEquivocation(a, sigA, b, sigB);
        // v5: a new bond cannot be slashed again with the same epoch's evidence.
        vm.deal(operator, 100 ether);
        vm.prank(operator);
        court.bondOperator{value: 10 ether}();
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.AlreadySlashed.selector, uint64(4)));
        court.slashEquivocation(a, sigA, b, sigB);
    }

    function test_sameStatementIsNotEquivocation() public {
        bytes memory sigA = sign(operator, a);
        vm.expectRevert(ClearingCourt.NotEquivocation.selector);
        court.slashEquivocation(a, sigA, a, sigA);
    }

    function test_differentEpochsAreNotEquivocation() public {
        bytes memory c = statementFor(5, 1000, defaultPlan());
        bytes memory sigA = sign(operator, a);
        bytes memory sigC = sign(operator, c);
        vm.expectRevert(ClearingCourt.NotEquivocation.selector);
        court.slashEquivocation(a, sigA, c, sigC);
    }

    function test_forgedSecondStatementReverts() public {
        bytes memory sigA = sign(operator, a);
        bytes memory forged = sign(mallory, b);
        vm.expectRevert(ClearingCourt.BadOperatorSignature.selector);
        court.slashEquivocation(a, sigA, b, forged);
    }

    function test_otherRollupStatementReverts() public {
        bytes memory c = statementFor(CHAIN, "setoff-2", 4, 1000, bytes32(0), defaultPlan());
        bytes memory sigA = sign(operator, a);
        bytes memory sigC = sign(operator, c);
        vm.expectRevert(ClearingCourt.WrongRollup.selector);
        court.slashEquivocation(a, sigA, c, sigC);
    }
}

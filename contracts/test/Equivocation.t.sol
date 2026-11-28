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

    function test_onlyOperatorBonds() public {
        vm.prank(alice);
        vm.expectRevert(ClearingCourt.NotOperator.selector);
        court.bondOperator{value: 1 ether}();
    }

    function test_slashPaysReporter() public {
        bytes memory sigA = sign(operator, a);
        bytes memory sigB = sign(operator, b);
        uint256 before = mallory.balance;
        vm.prank(mallory);
        court.slashEquivocation(a, sigA, b, sigB);
        assertEq(mallory.balance - before, 50 ether);
        assertEq(court.bond(), 0);
        assertEq(address(court).balance, court.totalMargin());
    }

    function test_secondSlashHasNothingLeft() public {
        bytes memory sigA = sign(operator, a);
        bytes memory sigB = sign(operator, b);
        vm.prank(mallory);
        court.slashEquivocation(a, sigA, b, sigB);
        vm.prank(carol);
        vm.expectRevert(ClearingCourt.NoBond.selector);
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

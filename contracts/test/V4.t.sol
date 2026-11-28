// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base, MockKeyStatus} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// @dev A creditor whose address rejects plain value transfers (a contract without receive/fallback).
contract RejectingCreditor {}

/// Court v4 rules added after the 28 Nov red-team round (THREAT_MODEL.md, "Red-team round").
contract V4Test is Base {
    bytes internal stmt;
    bytes internal opSig;
    uint64 internal settleBy;

    function setUp() public override {
        super.setUp();
        settleBy = uint64(block.timestamp + 100);
        stmt = statementFor(1, settleBy, defaultPlan());
        opSig = sign(operator, stmt);
        deposit(alice, 10 ether);
    }

    function rotate(address who) internal {
        bytes memory other = pubkeyOf(address(uint160(who) ^ uint160(0xbeef)));
        MockKeyStatus(KEY_STATUS).setKey(who, other, 1, true);
    }

    // ------------------------------------------------------------ H4: key pinning

    function test_keysPinnedAtConstructionAndFirstDeposit() public view {
        assertEq(court.keyHashOf(operator), keccak256(pubkeyOf(operator)));
        assertEq(court.keyHashOf(watchtower), keccak256(pubkeyOf(watchtower)));
        assertEq(court.keyHashOf(alice), keccak256(pubkeyOf(alice)));
        assertEq(court.keyHashOf(bob), bytes32(0));
    }

    function test_debtorRotatingItsKeyCannotVoidAClaim() public {
        bytes memory co = cosign(alice, stmt);
        rotate(alice);
        vm.warp(settleBy + 1);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.KeyChanged.selector, alice));
        court.claim(stmt, opSig, co, 0);
    }

    function test_operatorRotatingItsKeyCannotEscapeASlash() public {
        bytes memory b = statementFor(1, settleBy, new SetoffCodec.Payment[](0));
        bytes memory sigB = sign(operator, b);
        vm.prank(operator);
        court.bondOperator{value: 10 ether}();
        rotate(operator);
        // The registered key no longer matches the pinned one: the court refuses the new key rather than letting a
        // rotation make the old signatures unverifiable (the operator cannot rotate its way out of a slash).
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.KeyChanged.selector, operator));
        court.slashEquivocation(stmt, opSig, b, sigB);
    }

    function test_memberRotatingItsKeyCannotWithdraw() public {
        uint64 nonce = court.withdrawNonce(alice);
        bytes memory sig = sign(alice, withdrawMessage(alice, 1 ether, nonce));
        rotate(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.KeyChanged.selector, alice));
        court.requestWithdrawal(alice, 1 ether, nonce, sig);
    }

    // ------------------------------------------------------------ M8: the co-signature names the court

    function test_cosignatureForAnotherCourtRejected() public {
        bytes memory foreign = sign(alice, SetoffCodec.cosignMessage(address(0xC0FFEE), sha256(stmt)));
        vm.warp(settleBy + 1);
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        court.claim(stmt, opSig, foreign, 0);
    }

    function test_legacyCosignatureRejected() public {
        bytes memory legacy = sign(alice, abi.encodePacked("SETOFF/v1/cosign", sha256(stmt)));
        vm.warp(settleBy + 1);
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        court.claim(stmt, opSig, legacy, 0);
    }

    // ------------------------------------------------------------ H5: lock

    function test_lockBlocksMarginUntilTheClaimWindowCloses() public {
        requestWithdrawalFor(alice, 10 ether);
        bytes memory co = cosign(alice, stmt);
        uint64 until = court.lock(stmt, opSig, co, 0);
        assertEq(until, settleBy + CLAIM_WINDOW);
        assertEq(court.lockedUntil(alice), until);
        // v5: the lock freezes only the payment's 5 QOR; the other 5 leave after the delay.
        assertEq(court.lockedAmountOf(alice), 5 ether);
        vm.warp(block.timestamp + DELAY);
        court.withdrawMargin(alice);
        assertEq(court.marginOf(alice), 5 ether);
        requestWithdrawalFor(alice, 5 ether);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.MarginIsLocked.selector, until));
        court.withdrawMargin(alice);
        bytes32 id = court.claimIdOf(sha256(stmt), 0);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.LockActive.selector, until));
        court.release(id);
        vm.warp(uint256(until) + 1);
        court.release(id);
        court.withdrawMargin(alice);
        assertEq(court.marginOf(alice), 0);
    }

    function test_lockAfterTheClaimWindowReverts() public {
        bytes memory co = cosign(alice, stmt);
        vm.warp(uint256(settleBy) + CLAIM_WINDOW + 1);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.ClaimWindowClosed.selector, settleBy + CLAIM_WINDOW));
        court.lock(stmt, opSig, co, 0);
    }

    function test_lockNeedsTheDebtorsCosignature() public {
        bytes memory co = cosign(bob, stmt);
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        court.lock(stmt, opSig, co, 0);
    }

    function test_lockNeverShortensALongerLock() public {
        bytes memory co = cosign(alice, stmt);
        uint64 late = settleBy + 1000;
        bytes memory stmt2 = statementFor(2, late, defaultPlan());
        bytes memory op2 = sign(operator, stmt2);
        court.lock(stmt2, op2, cosign(alice, stmt2), 0);
        court.lock(stmt, opSig, co, 0);
        assertEq(court.lockedUntil(alice), late + CLAIM_WINDOW);
    }

    // ------------------------------------------------------------ M11: claim deadline

    function test_claimAfterTheClaimWindowReverts() public {
        bytes memory co = cosign(alice, stmt);
        vm.warp(uint256(settleBy) + CLAIM_WINDOW + 1);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.ClaimWindowClosed.selector, settleBy + CLAIM_WINDOW));
        court.claim(stmt, opSig, co, 0);
    }

    function test_claimOnTheLastSecondOfTheWindow() public {
        bytes memory co = cosign(alice, stmt);
        vm.warp(uint256(settleBy) + CLAIM_WINDOW);
        court.claim(stmt, opSig, co, 0);
    }

    // ------------------------------------------------------------ L15: pull payments

    function test_rejectingCreditorDoesNotLockTheDebtor() public {
        address rc = address(new RejectingCreditor());
        register(rc);
        SetoffCodec.Payment[] memory pays = new SetoffCodec.Payment[](1);
        pays[0] = payment(alice, rc, 3_000_000);
        bytes memory s = statementFor(3, settleBy, pays);
        bytes memory op = sign(operator, s);
        bytes memory co = cosign(alice, s);
        vm.warp(settleBy + 1);
        bytes32 id = court.claim(s, op, co, 0);
        vm.warp(block.timestamp + DISPUTE);
        court.execute(id);
        assertEq(court.openClaimsOf(alice), 0, "debtor no longer blocked");
        assertEq(court.owed(rc), 3 ether);
        vm.expectRevert(ClearingCourt.TransferFailed.selector);
        court.withdrawOwed(rc);
        assertEq(address(court).balance, court.totalMargin() + court.bond() + court.totalOwed());
    }

    function test_withdrawOwedTwiceReverts() public {
        bytes memory co = cosign(alice, stmt);
        vm.warp(settleBy + 1);
        bytes32 id = court.claim(stmt, opSig, co, 0);
        vm.warp(block.timestamp + DISPUTE);
        court.execute(id);
        court.withdrawOwed(bob);
        vm.expectRevert(ClearingCourt.NothingOwed.selector);
        court.withdrawOwed(bob);
    }

    // ------------------------------------------------------------ M7: self-reported equivocation

    function test_operatorReportingItselfLoses90Percent() public {
        bytes memory b = statementFor(1, settleBy, new SetoffCodec.Payment[](0));
        vm.prank(operator);
        court.bondOperator{value: 20 ether}();
        uint256 before = operator.balance;
        bytes memory sigB = sign(operator, b);
        vm.prank(operator);
        court.slashEquivocation(stmt, opSig, b, sigB);
        assertEq(operator.balance - before, 2 ether);
    }
}

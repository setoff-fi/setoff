// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// Court v5 rules added after the 28 Nov jury round: no replay of evidence older than the court, an epoch slashes
/// once, and a lock freezes only the payment it covers.
contract V5Test is Base {
    ClearingCourt internal c5;
    uint64 internal constant FIRST = 10;

    function setUp() public override {
        super.setUp();
        c5 = new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, FIRST, proofs);
        vm.deal(operator, 100 ether);
        vm.prank(operator);
        c5.bondOperator{value: 10 ether}();
    }

    function cosign5(address who, bytes memory statement) internal view returns (bytes memory) {
        return sign(who, SetoffCodec.cosignMessage(address(c5), sha256(statement)));
    }

    function test_evidenceFromBeforeTheCourtCannotSlashItsBond() public {
        bytes memory a = statementFor(2, uint64(block.timestamp + 10), defaultPlan());
        bytes memory b = statementFor(2, uint64(block.timestamp + 10), new SetoffCodec.Payment[](0));
        bytes memory sa = sign(operator, a);
        bytes memory sb = sign(operator, b);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.EpochBeforeCourt.selector, uint64(2), FIRST));
        c5.slashEquivocation(a, sa, b, sb);
        assertEq(c5.bond(), 10 ether);
    }

    function test_aNewEquivocationStillSlashes() public {
        bytes memory a = statementFor(FIRST, uint64(block.timestamp + 10), defaultPlan());
        bytes memory b = statementFor(FIRST, uint64(block.timestamp + 10), new SetoffCodec.Payment[](0));
        vm.prank(mallory);
        c5.slashEquivocation(a, sign(operator, a), b, sign(operator, b));
        assertEq(c5.bond(), 0);
        assertTrue(c5.equivocationSlashed(FIRST));
    }

    function test_claimsOnEpochsBeforeTheCourtAreRefused() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST - 1, settleBy, defaultPlan());
        bytes memory opSig = sign(operator, s);
        bytes memory co = cosign5(alice, s);
        vm.warp(settleBy + 1);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.EpochBeforeCourt.selector, FIRST - 1, FIRST));
        c5.claim(s, opSig, co, 0);
    }

    function test_marginBelowItsLocksNeverUnderflows() public {
        vm.deal(address(this), 6 ether);
        c5.depositMargin{value: 6 ether}(alice);
        uint64 settleBy = uint64(block.timestamp + 10);
        SetoffCodec.Payment[] memory pays = new SetoffCodec.Payment[](2);
        pays[0] = payment(alice, bob, 5_000_000);
        pays[1] = payment(alice, carol, 5_000_000);
        bytes memory s = statementFor(FIRST, settleBy, pays);
        bytes memory opSig = sign(operator, s);
        bytes memory co = cosign5(alice, s);
        c5.lock(s, opSig, co, 0); // 5 locked; payment 1 is claimed without a lock
        vm.warp(settleBy + 1);
        bytes32 id = c5.claim(s, opSig, co, 1);
        vm.warp(block.timestamp + DISPUTE);
        c5.execute(id); // margin 6 -> 1, still 5 locked
        uint64 nonce = c5.withdrawNonce(alice);
        c5.requestWithdrawal(alice, 1 ether, nonce, sign(alice, SetoffCodec.withdrawMessage(bytes(CHAIN), bytes(ROLLUP), address(c5), alice, 1 ether, nonce)));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.MarginIsLocked.selector, settleBy + CLAIM_WINDOW));
        c5.withdrawMargin(alice);
    }

    function test_lockFreezesOnlyThePaymentAndIsReleasedAfterExecution() public {
        vm.deal(address(this), 10 ether);
        c5.depositMargin{value: 10 ether}(alice);
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        bytes memory opSig = sign(operator, s);
        bytes memory co = cosign5(alice, s);
        c5.lock(s, opSig, co, 0);
        c5.lock(s, opSig, co, 0); // locking twice does not double the amount
        assertEq(c5.lockedAmountOf(alice), 5 ether);
        vm.warp(settleBy + 1);
        bytes32 id = c5.claim(s, opSig, co, 0);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.LockActive.selector, settleBy + CLAIM_WINDOW));
        c5.release(id);
        vm.warp(block.timestamp + DISPUTE);
        c5.execute(id);
        assertEq(c5.lockedAmountOf(alice), 0);
        assertEq(c5.marginOf(alice), 5 ether);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NoLock.selector, id));
        c5.release(id);
    }
}

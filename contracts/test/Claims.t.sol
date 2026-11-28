// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

contract ClaimsTest is Base {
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

    function _claimAsBob(uint8 index, address debtor) internal returns (bytes32) {
        vm.warp(settleBy + 1);
        bytes memory co = cosign(debtor, stmt); // sha256 is a precompile call: keep it out of the prank
        vm.prank(bob);
        return court.claim(stmt, opSig, co, index);
    }

    function test_claimThenExecutePaysCreditor() public {
        bytes32 id = _claimAsBob(0, alice);
        ClearingCourt.Claim memory c = court.getClaim(id);
        assertEq(uint8(c.status), uint8(ClearingCourt.ClaimStatus.Open));
        assertEq(c.debtor, alice);
        assertEq(c.creditor, bob);
        assertEq(c.amountWei, 5 ether);
        assertEq(c.epoch, 1);
        assertEq(court.openClaimsOf(alice), 1);

        vm.warp(block.timestamp + DISPUTE);
        uint256 before = bob.balance;
        court.execute(id);
        assertEq(court.owed(bob), 5 ether);
        court.withdrawOwed(bob);
        assertEq(bob.balance - before, 5 ether);
        assertEq(court.marginOf(alice), 5 ether);
        assertEq(court.openClaimsOf(alice), 0);
        assertEq(uint8(court.getClaim(id).status), uint8(ClearingCourt.ClaimStatus.Executed));
        assertEq(court.getClaim(id).paidWei, 5 ether);
        assertEq(address(court).balance, court.totalMargin() + court.bond() + court.totalOwed());
    }

    function test_executeBeforeDisputeWindowReverts() public {
        bytes32 id = _claimAsBob(0, alice);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.DisputeWindowOpen.selector, uint64(block.timestamp + DISPUTE)));
        court.execute(id);
    }

    function test_executeTwiceReverts() public {
        bytes32 id = _claimAsBob(0, alice);
        vm.warp(block.timestamp + DISPUTE);
        court.execute(id);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.ClaimNotOpen.selector, id));
        court.execute(id);
    }

    function test_partialMarginPayout() public {
        // carol owes bob 2 QOR but only posted 0.5 QOR of margin.
        deposit(carol, 0.5 ether);
        bytes32 id = _claimAsBob(1, carol);
        vm.warp(block.timestamp + DISPUTE);
        uint256 before = bob.balance;
        vm.expectEmit(true, true, false, true);
        emit ClearingCourt.ClaimExecuted(id, bob, 0.5 ether, 1.5 ether);
        court.execute(id);
        court.withdrawOwed(bob);
        assertEq(bob.balance - before, 0.5 ether);
        assertEq(court.marginOf(carol), 0);
    }

    function test_disproveCancelsClaim() public {
        bytes32 id = _claimAsBob(0, alice);
        bytes memory paid = paidFor(stmt, 0, 42);
        vm.prank(alice);
        court.disprove(id, paid, two(watchtower, watchtower2), attest(two(watchtower, watchtower2), paid));
        assertEq(uint8(court.getClaim(id).status), uint8(ClearingCourt.ClaimStatus.Cancelled));
        assertEq(court.openClaimsOf(alice), 0);
        vm.warp(block.timestamp + DISPUTE);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.ClaimNotOpen.selector, id));
        court.execute(id);
        assertEq(court.marginOf(alice), 10 ether);
    }

    function test_disproveWithOtherIndexReverts() public {
        bytes32 id = _claimAsBob(0, alice);
        bytes memory paid = paidFor(stmt, 1, 42);
        vm.expectRevert(ClearingCourt.AttestationMismatch.selector);
        court.disprove(id, paid, two(watchtower, watchtower2), attest(two(watchtower, watchtower2), paid));
    }

    function test_disproveWithOtherStatementReverts() public {
        bytes32 id = _claimAsBob(0, alice);
        bytes memory other = statementFor(2, settleBy, defaultPlan());
        bytes memory paid = paidFor(other, 0, 42);
        vm.expectRevert(ClearingCourt.AttestationMismatch.selector);
        court.disprove(id, paid, two(watchtower, watchtower2), attest(two(watchtower, watchtower2), paid));
    }

    function test_disproveSignedByNonWatchtowerReverts() public {
        bytes32 id = _claimAsBob(0, alice);
        bytes memory paid = paidFor(stmt, 0, 42);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NotWatchtower.selector, alice));
        court.disprove(id, paid, two(watchtower, alice), attest(two(watchtower, alice), paid));
    }

    function test_disproveAfterExecuteReverts() public {
        bytes32 id = _claimAsBob(0, alice);
        vm.warp(block.timestamp + DISPUTE);
        court.execute(id);
        bytes memory paid = paidFor(stmt, 0, 42);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.ClaimNotOpen.selector, id));
        court.disprove(id, paid, two(watchtower, watchtower2), attest(two(watchtower, watchtower2), paid));
    }

    function test_relayerSubmitsClaimCreditorIsPaid() public {
        vm.warp(settleBy + 1);
        bytes memory co = cosign(alice, stmt);
        vm.prank(mallory); // any EVM account relays the creditor's claim
        bytes32 id = court.claim(stmt, opSig, co, 0);
        assertEq(court.getClaim(id).creditor, bob);
        vm.warp(block.timestamp + DISPUTE);
        uint256 bobBefore = bob.balance;
        uint256 malloryBefore = mallory.balance;
        vm.prank(mallory);
        court.execute(id);
        court.withdrawOwed(bob);
        assertEq(bob.balance - bobBefore, 5 ether);
        assertEq(mallory.balance, malloryBefore);
    }

    function test_claimBeforeSettleByReverts() public {
        vm.warp(settleBy);
        bytes memory co = cosign(alice, stmt);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.TooEarly.selector, settleBy));
        court.claim(stmt, opSig, co, 0);
    }

    function test_badOperatorSignatureReverts() public {
        vm.warp(settleBy + 1);
        bytes memory forged = sign(mallory, stmt);
        bytes memory co = cosign(alice, stmt);
        vm.prank(bob);
        vm.expectRevert(ClearingCourt.BadOperatorSignature.selector);
        court.claim(stmt, forged, co, 0);
    }

    function test_badCosignatureReverts() public {
        vm.warp(settleBy + 1);
        bytes memory co = cosign(carol, stmt); // carol co-signed, but payment 0 is alice's
        vm.prank(bob);
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        court.claim(stmt, opSig, co, 0);
    }

    function test_cosignatureOfOtherStatementReverts() public {
        vm.warp(settleBy + 1);
        bytes memory co = cosign(alice, statementFor(9, settleBy, defaultPlan()));
        vm.prank(bob);
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        court.claim(stmt, opSig, co, 0);
    }

    function test_wrongChainReverts() public {
        bytes memory other = statementFor("qorechain-vladi", ROLLUP, 1, settleBy, bytes32(0), defaultPlan());
        vm.warp(settleBy + 1);
        bytes memory sig = sign(operator, other);
        bytes memory co = cosign(alice, other);
        vm.prank(bob);
        vm.expectRevert(ClearingCourt.WrongChain.selector);
        court.claim(other, sig, co, 0);
    }

    function test_wrongRollupReverts() public {
        bytes memory other = statementFor(CHAIN, "setoff-2", 1, settleBy, bytes32(0), defaultPlan());
        vm.warp(settleBy + 1);
        bytes memory sig = sign(operator, other);
        bytes memory co = cosign(alice, other);
        vm.prank(bob);
        vm.expectRevert(ClearingCourt.WrongRollup.selector);
        court.claim(other, sig, co, 0);
    }

    function test_duplicateClaimReverts() public {
        bytes32 id = _claimAsBob(0, alice);
        bytes memory co = cosign(alice, stmt);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.ClaimExists.selector, id));
        court.claim(stmt, opSig, co, 0);
    }

    function test_claimAfterCancelStillBlocked() public {
        bytes32 id = _claimAsBob(0, alice);
        bytes memory paid = paidFor(stmt, 0, 1);
        court.disprove(id, paid, two(watchtower, watchtower2), attest(two(watchtower, watchtower2), paid));
        bytes memory co = cosign(alice, stmt);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.ClaimExists.selector, id));
        court.claim(stmt, opSig, co, 0);
    }

    function test_indexOutOfRangeReverts() public {
        vm.warp(settleBy + 1);
        bytes memory co = cosign(alice, stmt);
        vm.prank(bob);
        vm.expectRevert(ClearingCourt.IndexOutOfRange.selector);
        court.claim(stmt, opSig, co, 2);
    }

    function test_claimIdIsStable() public {
        bytes32 id = _claimAsBob(0, alice);
        assertEq(id, court.claimIdOf(sha256(stmt), 0));
    }
}

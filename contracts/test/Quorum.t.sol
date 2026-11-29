// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// Payment attestations need `quorum` distinct watchtowers (default court: 3 watchtowers, quorum 2).
contract QuorumTest is Base {
    bytes internal stmt;
    bytes internal opSig;
    bytes internal paid;
    uint64 internal settleBy;

    function setUp() public override {
        super.setUp();
        settleBy = uint64(block.timestamp + 100);
        stmt = statementFor(1, settleBy, defaultPlan());
        opSig = sign(operator, stmt);
        paid = paidFor(stmt, 0, 9);
        deposit(alice, 10 ether);
    }

    function _claim() internal returns (bytes32) {
        vm.warp(settleBy + 1);
        bytes memory co = cosign(alice, stmt);
        vm.prank(bob);
        return court.claim(stmt, opSig, co, 0);
    }

    function _three(address a, address b, address c) internal pure returns (address[] memory xs) {
        xs = new address[](3);
        xs[0] = a;
        xs[1] = b;
        xs[2] = c;
    }

    function test_viewsExposeTheSet() public view {
        address[] memory ws = court.watchtowers();
        assertEq(ws.length, 3);
        assertEq(ws[1], watchtower2);
        assertEq(court.quorum(), 2);
        assertTrue(court.isWatchtower(watchtower3));
        assertFalse(court.isWatchtower(alice));
    }

    function test_twoOfThreeDisproves() public {
        bytes32 id = _claim();
        address[] memory s = two(watchtower3, watchtower);
        court.disprove(id, paid, s, attest(s, paid));
        assertEq(uint8(court.getClaim(id).status), uint8(ClearingCourt.ClaimStatus.Cancelled));
        assertEq(court.openClaimsOf(alice), 0);
    }

    function test_threeOfThreeDisproves() public {
        bytes32 id = _claim();
        address[] memory s = _three(watchtower, watchtower2, watchtower3);
        court.disprove(id, paid, s, attest(s, paid));
        assertEq(uint8(court.getClaim(id).status), uint8(ClearingCourt.ClaimStatus.Cancelled));
    }

    function test_oneSignerDoesNotMeetQuorum() public {
        bytes32 id = _claim();
        address[] memory s = one(watchtower);
        bytes[] memory sigs = attest(s, paid);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.QuorumNotMet.selector, uint256(1), uint8(2)));
        court.disprove(id, paid, s, sigs);
    }

    function test_oneOfTwoCourtNeedsBoth() public {
        ClearingCourt c2 = new ClearingCourt(CHAIN, ROLLUP, operator, two(watchtower, watchtower2), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
        vm.prank(alice);
        c2.depositMargin{value: 1 ether}(alice);
        vm.warp(settleBy + 1);
        // A co-signature names its court (§3.5): this one is for c2.
        bytes memory co = sign(alice, SetoffCodec.cosignMessage(address(c2), sha256(stmt)));
        bytes32 id = c2.claim(stmt, opSig, co, 0);
        address[] memory s = one(watchtower2);
        bytes[] memory sigs = attest(s, paid);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.QuorumNotMet.selector, uint256(1), uint8(2)));
        c2.disprove(id, paid, s, sigs);
        address[] memory both = two(watchtower, watchtower2);
        c2.disprove(id, paid, both, attest(both, paid));
        assertEq(uint8(c2.getClaim(id).status), uint8(ClearingCourt.ClaimStatus.Cancelled));
    }

    function test_duplicateSignerRejected() public {
        bytes32 id = _claim();
        address[] memory s = two(watchtower, watchtower);
        bytes[] memory sigs = attest(s, paid);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.DuplicateSigner.selector, watchtower));
        court.disprove(id, paid, s, sigs);
    }

    function test_nonWatchtowerSignerRejected() public {
        bytes32 id = _claim();
        address[] memory s = _three(watchtower, mallory, watchtower2);
        bytes[] memory sigs = attest(s, paid);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NotWatchtower.selector, mallory));
        court.disprove(id, paid, s, sigs);
    }

    function test_anyInvalidSignatureReverts() public {
        bytes32 id = _claim();
        address[] memory s = _three(watchtower, watchtower2, watchtower3);
        bytes[] memory sigs = attest(s, paid);
        sigs[2] = sign(watchtower3, paidFor(stmt, 0, 10)); // signs another batch index
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.BadAttestation.selector, watchtower3));
        court.disprove(id, paid, s, sigs);
    }

    function test_signatureLengthMismatchRejected() public {
        bytes32 id = _claim();
        address[] memory s = two(watchtower, watchtower2);
        bytes[] memory sigs = attest(one(watchtower), paid);
        vm.expectRevert(ClearingCourt.LengthMismatch.selector);
        court.disprove(id, paid, s, sigs);
    }

    // ------------------------------------------------------------ constructor validation

    function test_emptySetRejected() public {
        vm.expectRevert(ClearingCourt.BadWatchtowerSet.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, new address[](0), 1, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
    }

    function test_moreThanEightRejected() public {
        address[] memory ws = new address[](9);
        for (uint256 i = 0; i < 9; i++) {
            ws[i] = address(uint160(0x1000 + i));
        }
        vm.expectRevert(ClearingCourt.BadWatchtowerSet.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, ws, 1, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
    }

    function test_eightAccepted() public {
        address[] memory ws = new address[](8);
        for (uint256 i = 0; i < 8; i++) {
            ws[i] = address(uint160(0x1000 + i));
            register(ws[i]);
        }
        ClearingCourt c8 = new ClearingCourt(CHAIN, ROLLUP, operator, ws, 5, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
        assertEq(c8.watchtowers().length, 8);
        assertEq(c8.quorum(), 5);
    }

    function test_duplicateInSetRejected() public {
        vm.expectRevert(ClearingCourt.BadWatchtowerSet.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, two(watchtower, watchtower), 1, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
    }

    function test_zeroAddressInSetRejected() public {
        vm.expectRevert(ClearingCourt.BadWatchtowerSet.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, two(watchtower, address(0)), 1, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
    }

    function test_quorumZeroRejected() public {
        vm.expectRevert(ClearingCourt.BadQuorum.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, two(watchtower, watchtower2), 0, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
    }

    function test_quorumAboveSetRejected() public {
        vm.expectRevert(ClearingCourt.BadQuorum.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, two(watchtower, watchtower2), 3, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
    }
}

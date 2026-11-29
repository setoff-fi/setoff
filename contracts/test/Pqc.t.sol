// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base, MockKeyStatus} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {Pqc} from "../src/Pqc.sol";

/// The court must fail closed whenever the PQC precompiles cannot vouch for a signature.
contract PqcTest is Base {
    bytes internal stmt;
    bytes internal opSig;
    bytes internal co;

    function setUp() public override {
        super.setUp();
        stmt = statementFor(1, uint64(block.timestamp + 1), defaultPlan());
        opSig = sign(operator, stmt);
        co = cosign(alice, stmt);
        vm.warp(block.timestamp + 2);
    }

    function _claim() internal {
        vm.prank(bob);
        court.claim(stmt, opSig, co, 0);
    }

    function test_inactiveVerifyPrecompileFailsClosed() public {
        vm.etch(VERIFY, "");
        vm.expectRevert(Pqc.PrecompileUnavailable.selector);
        _claim();
    }

    function test_inactiveKeyStatusPrecompileFailsClosed() public {
        vm.etch(KEY_STATUS, "");
        vm.expectRevert(Pqc.PrecompileUnavailable.selector);
        _claim();
    }

    function test_keyWithoutPossessionProofRejected() public {
        MockKeyStatus(KEY_STATUS).setKey(operator, pubkeyOf(operator), 1, false);
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotUsable.selector, operator));
        _claim();
    }

    function test_otherAlgorithmRejected() public {
        MockKeyStatus(KEY_STATUS).setKey(operator, pubkeyOf(operator), 2, true);
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotUsable.selector, operator));
        _claim();
    }

    function test_wrongKeyLengthRejected() public {
        MockKeyStatus(KEY_STATUS).setKey(operator, hex"01", 1, true);
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotUsable.selector, operator));
        _claim();
    }

    function test_unregisteredKeyRejected() public {
        // v4 pins the operator's key at construction, so a court cannot even be built around an unregistered one.
        address stranger = makeAddr("stranger");
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotRegistered.selector, stranger));
        new ClearingCourt(CHAIN, ROLLUP, stranger, one(watchtower), 1, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
    }

    function test_shortSignatureRejected() public {
        vm.prank(bob);
        vm.expectRevert(Pqc.BadSignatureLength.selector);
        court.claim(stmt, hex"00", co, 0);
    }
}

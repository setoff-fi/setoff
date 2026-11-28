// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {AnchorRegistry} from "../src/AnchorRegistry.sol";
import {AnchorVerifier} from "../src/AnchorVerifier.sol";
import {Pqc} from "../src/Pqc.sol";

contract AnchorRegistryTest is Base {
    AnchorRegistry internal reg;
    string internal constant LAYER = "sealed-scouts-1";
    bytes internal root = hex"3b748a22b9f669ce0590dbc17e2f324e4929195b3ce34b89b1a359b13edf0b80";
    bytes internal other = hex"77cbc7dd7ccf546000000000000000000000000000000000000000000000beef";
    address internal creator;

    function setUp() public override {
        super.setUp();
        reg = new AnchorRegistry(CHAIN, two(watchtower, watchtower2), 2);
        creator = alice; // any registered account can be a rollup creator
    }

    function anchorSig(address who, string memory layer, uint64 h, bytes memory r) internal view returns (bytes memory) {
        return sign(who, reg.anchorSignBytes(layer, h, r, "", 4, ""));
    }

    function record(address who, string memory layer, uint64 h, bytes memory r) internal {
        reg.recordAnchor(layer, who, h, r, "", 4, "", anchorSig(who, layer, h, r));
    }

    function finalSigs(address[] memory signers, string memory layer, address c, uint64 h, bytes memory r)
        internal
        view
        returns (bytes[] memory sigs)
    {
        sigs = new bytes[](signers.length);
        for (uint256 i = 0; i < signers.length; i++) sigs[i] = sign(signers[i], reg.finalMessage(layer, c, h, r));
    }

    // ------------------------------------------------------------ construction

    function test_constructorValidatesTheWatchtowerSet() public {
        address[] memory none = new address[](0);
        vm.expectRevert(AnchorRegistry.BadWatchtowerSet.selector);
        new AnchorRegistry(CHAIN, none, 1);
        vm.expectRevert(AnchorRegistry.BadWatchtowerSet.selector);
        new AnchorRegistry(CHAIN, two(watchtower, watchtower), 1);
        vm.expectRevert(AnchorRegistry.BadWatchtowerSet.selector);
        new AnchorRegistry(CHAIN, two(watchtower, address(0)), 1);
        address[] memory nine = new address[](9);
        for (uint256 i = 0; i < 9; i++) nine[i] = address(uint160(i + 1));
        vm.expectRevert(AnchorRegistry.BadWatchtowerSet.selector);
        new AnchorRegistry(CHAIN, nine, 1);
        vm.expectRevert(AnchorRegistry.BadQuorum.selector);
        new AnchorRegistry(CHAIN, two(watchtower, watchtower2), 0);
        vm.expectRevert(AnchorRegistry.BadQuorum.selector);
        new AnchorRegistry(CHAIN, two(watchtower, watchtower2), 3);
    }

    /// The registry rebuilds the same anchor bytes as the single-rollup AnchorVerifier.
    function test_signBytesMatchTheAnchorVerifier() public {
        AnchorVerifier v = new AnchorVerifier(CHAIN, ROLLUP, operator);
        assertEq(reg.anchorSignBytes(ROLLUP, 7, root, hex"cc", 20, hex"01"), v.signBytes(7, root, hex"cc", 20, hex"01"));
    }

    // ------------------------------------------------------------ recording

    function test_recordsAnyRollupsAnchorUnderItsCreator() public {
        record(creator, LAYER, 12, root);
        (bytes memory r, uint64 at, bool fin, bool conf) = reg.anchorOf(LAYER, creator, 12);
        assertEq(r, root);
        assertGt(at, 0);
        assertFalse(fin);
        assertFalse(conf);
        assertEq(reg.recordedCount(), 1);
        // the same height of another rollup, or of another creator, is a separate entry
        record(creator, ROLLUP, 12, root);
        record(bob, LAYER, 12, root);
        assertEq(reg.recordedCount(), 3);
    }

    function test_rejectsABadSignature() public {
        bytes memory sig = anchorSig(mallory, LAYER, 1, root);
        vm.expectRevert(AnchorRegistry.BadAnchorSignature.selector);
        reg.recordAnchor(LAYER, creator, 1, root, "", 4, "", sig);
    }

    /// A forger can sign only as itself: its anchor lands under its own address, never under the creator's.
    function test_forgerRecordsOnlyUnderItsOwnAddress() public {
        record(mallory, LAYER, 1, other);
        (, uint64 at,,) = reg.anchorOf(LAYER, creator, 1);
        assertEq(at, 0);
    }

    function test_sameAnchorTwiceReverts() public {
        record(creator, LAYER, 1, root);
        bytes memory sig = anchorSig(creator, LAYER, 1, root);
        vm.expectRevert(AnchorRegistry.AlreadyRecorded.selector);
        reg.recordAnchor(LAYER, creator, 1, root, "", 4, "", sig);
    }

    function test_twoRootsForOneHeightLatchAConflict() public {
        record(creator, LAYER, 5, root);
        record(creator, LAYER, 5, other);
        (bytes memory r,,, bool conf) = reg.anchorOf(LAYER, creator, 5);
        assertTrue(conf);
        assertEq(r, root);
        assertEq(reg.conflictingRootOf(LAYER, creator, 5), other);
        assertEq(reg.conflictCount(), 1);
        // the latch is permanent
        bytes memory sig = anchorSig(creator, LAYER, 5, hex"01");
        vm.expectRevert(AnchorRegistry.AlreadyRecorded.selector);
        reg.recordAnchor(LAYER, creator, 5, hex"01", "", 4, "", sig);
    }

    function test_inactivePrecompileFailsClosed() public {
        vm.etch(KEY_STATUS, hex"");
        bytes memory sig = anchorSig(creator, LAYER, 1, root);
        vm.expectRevert(Pqc.PrecompileUnavailable.selector);
        reg.recordAnchor(LAYER, creator, 1, root, "", 4, "", sig);
    }

    // ------------------------------------------------------------ finality

    function test_quorumMarksFinal() public {
        record(creator, LAYER, 3, root);
        address[] memory ws = two(watchtower, watchtower2);
        reg.attestFinal(LAYER, creator, 3, root, ws, finalSigs(ws, LAYER, creator, 3, root));
        assertTrue(reg.isFinal(LAYER, creator, 3));
        assertEq(reg.finalCount(), 1);
        bytes[] memory sigs = finalSigs(ws, LAYER, creator, 3, root);
        vm.expectRevert(AnchorRegistry.AlreadyFinal.selector);
        reg.attestFinal(LAYER, creator, 3, root, ws, sigs);
    }

    function test_oneOfTwoIsNotEnough() public {
        record(creator, LAYER, 3, root);
        address[] memory w = one(watchtower);
        bytes[] memory sigs = finalSigs(w, LAYER, creator, 3, root);
        vm.expectRevert(abi.encodeWithSelector(AnchorRegistry.QuorumNotMet.selector, 1, 2));
        reg.attestFinal(LAYER, creator, 3, root, w, sigs);
    }

    function test_nonWatchtowerSignerRejected() public {
        record(creator, LAYER, 3, root);
        address[] memory ws = two(watchtower, mallory);
        bytes[] memory sigs = finalSigs(ws, LAYER, creator, 3, root);
        vm.expectRevert(abi.encodeWithSelector(AnchorRegistry.NotWatchtower.selector, mallory));
        reg.attestFinal(LAYER, creator, 3, root, ws, sigs);
    }

    function test_duplicateSignerRejected() public {
        record(creator, LAYER, 3, root);
        address[] memory ws = two(watchtower, watchtower);
        bytes[] memory sigs = finalSigs(ws, LAYER, creator, 3, root);
        vm.expectRevert(abi.encodeWithSelector(AnchorRegistry.DuplicateSigner.selector, watchtower));
        reg.attestFinal(LAYER, creator, 3, root, ws, sigs);
    }

    function test_invalidAttestationReverts() public {
        record(creator, LAYER, 3, root);
        address[] memory ws = two(watchtower, watchtower2);
        bytes[] memory sigs = finalSigs(ws, LAYER, creator, 3, root);
        sigs[1] = sign(watchtower2, reg.finalMessage(LAYER, creator, 4, root)); // signed another height
        vm.expectRevert(abi.encodeWithSelector(AnchorRegistry.BadAttestation.selector, watchtower2));
        reg.attestFinal(LAYER, creator, 3, root, ws, sigs);
    }

    function test_rootMismatchRejected() public {
        record(creator, LAYER, 3, root);
        address[] memory ws = two(watchtower, watchtower2);
        bytes[] memory sigs = finalSigs(ws, LAYER, creator, 3, other);
        vm.expectRevert(AnchorRegistry.RootMismatch.selector);
        reg.attestFinal(LAYER, creator, 3, other, ws, sigs);
    }

    function test_unrecordedCannotBeFinal() public {
        address[] memory ws = two(watchtower, watchtower2);
        bytes[] memory sigs = finalSigs(ws, LAYER, creator, 3, root);
        vm.expectRevert(AnchorRegistry.NotRecorded.selector);
        reg.attestFinal(LAYER, creator, 3, root, ws, sigs);
    }

    function test_conflictedCannotBeFinal() public {
        record(creator, LAYER, 3, root);
        record(creator, LAYER, 3, other);
        address[] memory ws = two(watchtower, watchtower2);
        bytes[] memory sigs = finalSigs(ws, LAYER, creator, 3, root);
        vm.expectRevert(AnchorRegistry.Conflicted.selector);
        reg.attestFinal(LAYER, creator, 3, root, ws, sigs);
    }

    function test_aLaterConflictRevokesFinality() public {
        record(creator, LAYER, 3, root);
        address[] memory ws = two(watchtower, watchtower2);
        reg.attestFinal(LAYER, creator, 3, root, ws, finalSigs(ws, LAYER, creator, 3, root));
        record(creator, LAYER, 3, other);
        assertFalse(reg.isFinal(LAYER, creator, 3));
        assertEq(reg.finalCount(), 0);
    }

    function test_lengthMismatch() public {
        record(creator, LAYER, 3, root);
        address[] memory ws = two(watchtower, watchtower2);
        bytes[] memory sigs = finalSigs(one(watchtower), LAYER, creator, 3, root);
        vm.expectRevert(AnchorRegistry.LengthMismatch.selector);
        reg.attestFinal(LAYER, creator, 3, root, ws, sigs);
    }

    // ------------------------------------------------------------ shared vector with core

    function test_finalMessageMatchesCore() public {
        string memory json = vm.readFile("../core/test/vectors/protocol.json");
        AnchorRegistry r = new AnchorRegistry(vm.parseJsonString(json, ".final.chainId"), one(watchtower), 1);
        bytes memory m = r.finalMessage(
            vm.parseJsonString(json, ".final.layerId"),
            vm.parseJsonAddress(json, ".final.creator"),
            uint64(vm.parseJsonUint(json, ".final.height")),
            vm.parseJsonBytes(json, ".final.stateRoot")
        );
        assertEq(m, vm.parseJsonBytes(json, ".final.message"));
    }

    function testFuzz_conflictNeedsADifferentRoot(bytes32 a, bytes32 b) public {
        vm.assume(a != b);
        record(creator, LAYER, 9, abi.encodePacked(a));
        record(creator, LAYER, 9, abi.encodePacked(b));
        (,,, bool conf) = reg.anchorOf(LAYER, creator, 9);
        assertTrue(conf);
    }
}

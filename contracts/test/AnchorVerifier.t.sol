// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base, MockKeyStatus} from "./Base.sol";
import {AnchorVerifier} from "../src/AnchorVerifier.sol";
import {Pqc} from "../src/Pqc.sol";

contract AnchorVerifierTest is Base {
    AnchorVerifier internal verifier;
    bytes internal root = hex"3b748a22b9f669ce0590dbc17e2f324e4929195b3ce34b89b1a359b13edf0b80";

    function setUp() public override {
        super.setUp();
        verifier = new AnchorVerifier(CHAIN, ROLLUP, operator);
    }

    function anchorSig(address who, uint64 height, bytes memory stateRoot, uint64 txCount)
        internal
        view
        returns (bytes memory)
    {
        return sign(who, verifier.signBytes(height, stateRoot, "", txCount, ""));
    }

    // ------------------------------------------------------------ the real setoff-1 anchor

    /// The bytes the contract rebuilds equal the ones the RDK's anchorSignBytesV2 produced for setoff-1's batch-0
    /// anchor, over which the operator's real ML-DSA-87 signature verifies (ops/src/anchor-vector.ts).
    function test_rebuildsTheRdkSignBytesOfARealAnchor() public {
        string memory json = vm.readFile("test/vectors/anchor.json");
        // The constructor pins the creator's registered key; register one for the vector's creator first.
        address vectorCreator = vm.parseJsonAddress(json, ".creatorEvm");
        MockKeyStatus(KEY_STATUS).setKey(vectorCreator, pubkeyOf(vectorCreator), 1, true);
        AnchorVerifier real = new AnchorVerifier(
            vm.parseJsonString(json, ".chainId"), vm.parseJsonString(json, ".layerId"), vm.parseJsonAddress(json, ".creatorEvm")
        );
        bytes memory rebuilt = real.signBytes(
            uint64(vm.parseJsonUint(json, ".layerHeight")),
            vm.parseJsonBytes(json, ".stateRoot"),
            vm.parseJsonBytes(json, ".validatorSetHash"),
            uint64(vm.parseJsonUint(json, ".transactionCount")),
            vm.parseJsonBytes(json, ".compressedStateProof")
        );
        assertEq(rebuilt, vm.parseJsonBytes(json, ".signBytes"));
        assertTrue(vm.parseJsonBool(json, ".verifiedOffChain"));
    }

    function test_signBytesLayout() public view {
        bytes memory b = verifier.signBytes(7, hex"aabb", hex"cc", 20, "");
        bytes memory expected = abi.encodePacked(
            "qorechain-multilayer-anchor-v2",
            uint64(15), "qorechain-diana",
            uint64(8), "setoff-1",
            uint64(7),
            uint64(2), hex"aabb",
            uint64(1), hex"cc",
            uint64(20),
            uint64(0)
        );
        assertEq(b, expected);
    }

    // ------------------------------------------------------------ verification

    function test_verifiesTheCreatorsSignature() public view {
        assertTrue(verifier.verifyAnchor(0, root, "", 20, "", anchorSig(operator, 0, root, 20)));
    }

    function test_rejectsAnotherSigner() public view {
        assertFalse(verifier.verifyAnchor(0, root, "", 20, "", anchorSig(mallory, 0, root, 20)));
    }

    function test_rejectsAChangedField() public view {
        bytes memory sig = anchorSig(operator, 0, root, 20);
        assertFalse(verifier.verifyAnchor(1, root, "", 20, "", sig), "height");
        assertFalse(verifier.verifyAnchor(0, root, "", 21, "", sig), "tx count");
        assertFalse(verifier.verifyAnchor(0, hex"00", "", 20, "", sig), "state root");
        assertFalse(verifier.verifyAnchor(0, root, hex"01", 20, "", sig), "validator set hash");
    }

    function test_anotherChainOrLayerDoesNotVerify() public {
        bytes memory sig = anchorSig(operator, 0, root, 20);
        AnchorVerifier other = new AnchorVerifier("qorechain-vladi", ROLLUP, operator);
        assertFalse(other.verifyAnchor(0, root, "", 20, "", sig));
        other = new AnchorVerifier(CHAIN, "setoff-2", operator);
        assertFalse(other.verifyAnchor(0, root, "", 20, "", sig));
    }

    function test_failsClosedWithoutPrecompiles() public {
        vm.etch(VERIFY, "");
        bytes memory sig = anchorSig(operator, 0, root, 20);
        vm.expectRevert(Pqc.PrecompileUnavailable.selector);
        verifier.verifyAnchor(0, root, "", 20, "", sig);
    }

    function test_creatorKeyMustBeProven() public {
        MockKeyStatus(KEY_STATUS).setKey(operator, pubkeyOf(operator), 1, false);
        bytes memory sig = anchorSig(operator, 0, root, 20);
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotUsable.selector, operator));
        verifier.verifyAnchor(0, root, "", 20, "", sig);
    }

    function test_unregisteredCreatorReverts() public {
        address nobodyAddr = makeAddr("nobody");
        // The key is pinned at deployment, so a creator without a registered key cannot even get a verifier.
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotRegistered.selector, nobodyAddr));
        new AnchorVerifier(CHAIN, ROLLUP, nobodyAddr);
    }

    // ------------------------------------------------------------ recording

    function test_recordsOnceAndServesTheStateRoot() public {
        bytes memory first = anchorSig(operator, 0, root, 20);
        vm.expectEmit(true, true, false, true);
        emit AnchorVerifier.AnchorRecorded(0, root, 20, mallory);
        vm.prank(mallory); // anyone may record a valid anchor
        verifier.recordAnchor(0, root, "", 20, "", first);
        assertEq(verifier.stateRootAt(0), root);
        assertEq(verifier.recordedCount(), 1);
        assertEq(verifier.anchorAt(0).transactionCount, 20);

        bytes memory sig = anchorSig(operator, 0, root, 20);
        vm.expectRevert(abi.encodeWithSelector(AnchorVerifier.AlreadyRecorded.selector, uint64(0)));
        verifier.recordAnchor(0, root, "", 20, "", sig);
    }

    function test_twoSignedRootsForOneHeightLatchTheHeight() public {
        bytes memory other = hex"00000000000000000000000000000000000000000000000000000000000000ff";
        verifier.recordAnchor(4, root, "", 2, "", anchorSig(operator, 4, root, 2));
        assertEq(verifier.stateRootAt(4), root);

        bytes memory otherSig = anchorSig(operator, 4, other, 2);
        bytes memory again = anchorSig(operator, 4, root, 2);
        vm.expectEmit(true, true, false, true);
        emit AnchorVerifier.AnchorConflict(4, root, other, mallory);
        vm.prank(mallory);
        verifier.recordAnchor(4, other, "", 2, "", otherSig);
        assertEq(verifier.conflictCount(), 1);
        assertTrue(verifier.anchorAt(4).conflicted);
        vm.expectRevert(abi.encodeWithSelector(AnchorVerifier.Conflicted.selector, uint64(4)));
        verifier.stateRootAt(4);

        // The latch is final: neither root can be recorded again.
        vm.expectRevert(abi.encodeWithSelector(AnchorVerifier.AlreadyRecorded.selector, uint64(4)));
        verifier.recordAnchor(4, root, "", 2, "", again);
    }

    function test_aConflictNeedsTheCreatorsSignature() public {
        bytes memory other = hex"00000000000000000000000000000000000000000000000000000000000000ff";
        verifier.recordAnchor(5, root, "", 2, "", anchorSig(operator, 5, root, 2));
        bytes memory forged = anchorSig(mallory, 5, other, 2);
        vm.expectRevert(abi.encodeWithSelector(AnchorVerifier.BadAnchorSignature.selector, uint64(5)));
        verifier.recordAnchor(5, other, "", 2, "", forged);
        assertEq(verifier.stateRootAt(5), root);
        assertEq(verifier.conflictCount(), 0);
    }

    function test_creatorKeyIsPinnedAtDeployment() public {
        assertEq(verifier.creatorKeyHash(), keccak256(pubkeyOf(operator)));
        bytes memory sig = anchorSig(operator, 6, root, 1);
        // The creator rotates its registered key: the verifier refuses rather than trusting the new key.
        MockKeyStatus(KEY_STATUS).setKey(operator, pubkeyOf(address(0xbeef)), 1, true);
        vm.expectRevert(AnchorVerifier.KeyChanged.selector);
        verifier.recordAnchor(6, root, "", 1, "", sig);
    }

    function test_recordRejectsABadSignature() public {
        bytes memory sig = anchorSig(mallory, 3, root, 1);
        vm.expectRevert(abi.encodeWithSelector(AnchorVerifier.BadAnchorSignature.selector, uint64(3)));
        verifier.recordAnchor(3, root, "", 1, "", sig);
    }

    function test_unrecordedHeightReverts() public {
        vm.expectRevert(abi.encodeWithSelector(AnchorVerifier.NotRecorded.selector, uint64(9)));
        verifier.stateRootAt(9);
    }

    function testFuzz_onlyTheExactAnchorVerifies(uint64 height, uint64 txCount, bytes32 stateRoot, uint64 otherHeight)
        public
        view
    {
        vm.assume(otherHeight != height);
        bytes memory r = abi.encodePacked(stateRoot);
        bytes memory sig = anchorSig(operator, height, r, txCount);
        assertTrue(verifier.verifyAnchor(height, r, "", txCount, "", sig));
        assertFalse(verifier.verifyAnchor(otherHeight, r, "", txCount, "", sig));
    }
}

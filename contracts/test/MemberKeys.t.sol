// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base, MockKeyStatus} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {MemberKeys} from "../src/MemberKeys.sol";
import {Pqc} from "../src/Pqc.sol";

/// @dev A court-shaped scope with settable pins and a verifier whose proven epochs the test sets.
contract PinCourt {
    mapping(address => bytes32) public keyHashOf;
    address public nettingVerifier;

    constructor(address v) {
        nettingVerifier = v;
    }

    function pin(address a, bytes32 h) external {
        keyHashOf[a] = h;
    }
}

contract EpochVerifier {
    mapping(bytes32 => uint64) public epochOf;

    function set(bytes32 h, uint64 e) external {
        epochOf[h] = e;
    }

    function proven(bytes32 h) external view returns (bool, uint256, uint64, uint32, uint64) {
        uint64 e = epochOf[h];
        return (e != 0, 1, e, 1, e != 0 ? 1 : 0);
    }
}

/// Key re-pinning: the old key's ML-DSA-87 signature plus the new key's registry status re-pin an account per court.
contract MemberKeysTest is Base {
    MemberKeys internal keys;
    PinCourt internal scope;
    EpochVerifier internal ev;

    function setUp() public override {
        super.setUp();
        keys = new MemberKeys();
        ev = new EpochVerifier();
        scope = new PinCourt(address(ev));
    }

    // ------------------------------------------------------------ helpers

    /// Generation `g` of `who`'s key (generation 0 is Base's `pubkeyOf`).
    function keyOf(address who, uint256 g) internal pure returns (bytes memory pk) {
        if (g == 0) return pubkeyOf(who);
        pk = new bytes(Pqc.PUBLIC_KEY_LENGTH);
        bytes32 seed = keccak256(abi.encodePacked("pk", who, g));
        for (uint256 i = 0; i < 32; i++) {
            pk[i] = seed[i];
        }
    }

    function signWith(bytes memory pk, bytes memory message) internal pure returns (bytes memory sig) {
        sig = new bytes(Pqc.SIGNATURE_LENGTH);
        bytes32 tag = keccak256(abi.encodePacked(pk, message));
        for (uint256 i = 0; i < 32; i++) {
            sig[i] = tag[i];
        }
    }

    /// QoreChain's MsgRotatePQCKey: the registry now returns generation `g`.
    function rotateOnChain(address who, uint256 g) internal {
        MockKeyStatus(KEY_STATUS).setKey(who, keyOf(who, g), 1, true);
    }

    function rotationSig(address c, address who, uint256 signerGen, uint256 fromGen, uint256 toGen, uint64 epoch)
        internal
        view
        returns (bytes memory)
    {
        bytes memory m = keys.rotateMessage(c, who, keccak256(keyOf(who, fromGen)), keccak256(keyOf(who, toGen)), epoch);
        return signWith(keyOf(who, signerGen), m);
    }

    function doRotate(address c, address who, uint256 fromGen, uint256 toGen, uint64 epoch) internal {
        rotateOnChain(who, toGen);
        keys.rotate(c, who, keyOf(who, fromGen), epoch, rotationSig(c, who, fromGen, fromGen, toGen, epoch));
    }

    // ------------------------------------------------------------ message

    function test_rotateMessageLayout() public view {
        bytes memory m = keys.rotateMessage(address(0x11), address(0x22), bytes32(uint256(3)), bytes32(uint256(4)), 5);
        assertEq(m.length, keys.ROTATE_MESSAGE_LENGTH());
        assertEq(
            m,
            abi.encodePacked(
                "SETOFF/v1/rotate", address(0x11), address(0x22), bytes32(uint256(3)), bytes32(uint256(4)), uint64(5)
            )
        );
    }

    /// The same vector as core/test/rotate.test.ts (the TypeScript builder the ops scripts sign).
    function test_rotateMessageVector() public view {
        bytes32 h3 = 0x0303030303030303030303030303030303030303030303030303030303030303;
        bytes32 h4 = 0x0404040404040404040404040404040404040404040404040404040404040404;
        assertEq(
            keys.rotateMessage(address(0x11), address(0x22), h3, h4, 5),
            bytes.concat(
                hex"5345544f46462f76312f726f74617465",
                hex"0000000000000000000000000000000000000011",
                hex"0000000000000000000000000000000000000022",
                h3,
                h4,
                hex"0000000000000005"
            )
        );
    }

    // ------------------------------------------------------------ enrolment

    function test_enrollPinsRegistryKey() public {
        bytes32 h = keys.enroll(address(scope), alice);
        assertEq(h, keccak256(pubkeyOf(alice)));
        assertEq(keys.currentKeyHash(address(scope), alice), h);
        assertTrue(keys.keyUsed(address(scope), alice, h));
        // Idempotent: a later registry change does not move the base pin.
        rotateOnChain(alice, 1);
        assertEq(keys.enroll(address(scope), alice), h);
    }

    function test_enrollTakesCourtPin() public {
        scope.pin(alice, bytes32(uint256(7)));
        assertEq(keys.enroll(address(scope), alice), bytes32(uint256(7)));
    }

    function test_rotateUnenrolledWithoutCourtPinRefused() public {
        rotateOnChain(alice, 1);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 1);
        vm.expectRevert(abi.encodeWithSelector(MemberKeys.NotEnrolled.selector, address(scope), alice));
        keys.rotate(address(scope), alice, keyOf(alice, 0), 1, sig);
    }

    // ------------------------------------------------------------ rotation

    function test_rotate() public {
        keys.enroll(address(scope), alice);
        doRotate(address(scope), alice, 0, 1, 10);
        bytes32 h0 = keccak256(keyOf(alice, 0));
        bytes32 h1 = keccak256(keyOf(alice, 1));
        assertEq(keys.currentKeyHash(address(scope), alice), h1);
        assertEq(keys.keyHashAt(address(scope), alice, 9), h0);
        assertEq(keys.keyHashAt(address(scope), alice, 10), h1);
        assertEq(keys.keyHashAt(address(scope), alice, 1000), h1);
        assertEq(keys.rotationCount(address(scope), alice), 1);
        MemberKeys.Rotation memory r = keys.rotationAt(address(scope), alice, 0);
        assertEq(r.effectiveEpoch, 10);
        assertEq(r.keyHash, h1);
        assertEq(r.at, block.timestamp);
    }

    function test_rotateEmits() public {
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 3);
        vm.expectEmit(true, true, false, true, address(keys));
        emit MemberKeys.KeyRotated(address(scope), alice, keccak256(keyOf(alice, 0)), keccak256(keyOf(alice, 1)), 3, 0);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 3, sig);
    }

    function test_wrongOldKeySignatureRefused() public {
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        // Signed by the NEW key (what an attacker holding only the account's new registration could produce).
        bytes memory sig = rotationSig(address(scope), alice, 1, 0, 1, 5);
        vm.expectRevert(MemberKeys.BadOldKeySignature.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
        // Signed by another account's key.
        bytes memory m =
            keys.rotateMessage(address(scope), alice, keccak256(keyOf(alice, 0)), keccak256(keyOf(alice, 1)), 5);
        vm.expectRevert(MemberKeys.BadOldKeySignature.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, signWith(pubkeyOf(mallory), m));
    }

    function test_signatureOverOtherFieldsRefused() public {
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        // Signed for epoch 5, submitted for epoch 6.
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 5);
        vm.expectRevert(MemberKeys.BadOldKeySignature.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 6, sig);
        // Signed for another court.
        bytes memory other = rotationSig(address(court), alice, 0, 0, 1, 5);
        vm.expectRevert(MemberKeys.BadOldKeySignature.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, other);
        // Signed for another new key than the registry holds.
        bytes memory toG2 = rotationSig(address(scope), alice, 0, 0, 2, 5);
        vm.expectRevert(MemberKeys.BadOldKeySignature.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, toG2);
    }

    function test_oldKeyNotThePinRefused() public {
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 2);
        bytes memory k1 = keyOf(alice, 1);
        bytes memory sig = rotationSig(address(scope), alice, 1, 1, 2, 5);
        vm.expectRevert(
            abi.encodeWithSelector(MemberKeys.OldKeyMismatch.selector, keccak256(keyOf(alice, 0)), keccak256(k1))
        );
        keys.rotate(address(scope), alice, k1, 5, sig);
    }

    function test_shortOldKeyRefused() public {
        keys.enroll(address(scope), alice);
        vm.expectRevert(MemberKeys.BadOldKey.selector);
        keys.rotate(address(scope), alice, hex"01", 5, new bytes(Pqc.SIGNATURE_LENGTH));
    }

    function test_notRotatedOnChainRefused() public {
        keys.enroll(address(scope), alice);
        // The registry still returns the old key: no proof the account holds a new one.
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 0, 5);
        vm.expectRevert(MemberKeys.NotRotatedOnChain.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
    }

    function test_newKeyWithoutPossessionProofRefused() public {
        keys.enroll(address(scope), alice);
        MockKeyStatus(KEY_STATUS).setKey(alice, keyOf(alice, 1), 1, false);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 5);
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotUsable.selector, alice));
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
    }

    function test_newKeyOtherAlgorithmRefused() public {
        keys.enroll(address(scope), alice);
        MockKeyStatus(KEY_STATUS).setKey(alice, keyOf(alice, 1), 2, true);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 5);
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotUsable.selector, alice));
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
    }

    function test_precompilesFailClosed() public {
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 5);
        vm.etch(VERIFY, "");
        vm.expectRevert(Pqc.PrecompileUnavailable.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
        vm.etch(KEY_STATUS, "");
        vm.expectRevert(Pqc.PrecompileUnavailable.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
    }

    function test_replayRefused() public {
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 5);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
        vm.expectRevert(
            abi.encodeWithSelector(
                MemberKeys.OldKeyMismatch.selector, keccak256(keyOf(alice, 1)), keccak256(keyOf(alice, 0))
            )
        );
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, sig);
    }

    function test_keyReuseRefused() public {
        keys.enroll(address(scope), alice);
        doRotate(address(scope), alice, 0, 1, 5);
        // A -> B -> A: the old key may not come back, so the A -> B message can never be valid again.
        rotateOnChain(alice, 0);
        bytes memory sig = rotationSig(address(scope), alice, 1, 1, 0, 6);
        vm.expectRevert(abi.encodeWithSelector(MemberKeys.KeyReused.selector, keccak256(keyOf(alice, 0))));
        keys.rotate(address(scope), alice, keyOf(alice, 1), 6, sig);
    }

    function test_chainOfRotations() public {
        keys.enroll(address(scope), alice);
        doRotate(address(scope), alice, 0, 1, 5);
        doRotate(address(scope), alice, 1, 2, 9);
        assertEq(keys.keyHashAt(address(scope), alice, 4), keccak256(keyOf(alice, 0)));
        assertEq(keys.keyHashAt(address(scope), alice, 5), keccak256(keyOf(alice, 1)));
        assertEq(keys.keyHashAt(address(scope), alice, 8), keccak256(keyOf(alice, 1)));
        assertEq(keys.keyHashAt(address(scope), alice, 9), keccak256(keyOf(alice, 2)));
        assertEq(keys.rotationCount(address(scope), alice), 2);
    }

    function test_effectiveEpochMustIncrease() public {
        keys.enroll(address(scope), alice);
        doRotate(address(scope), alice, 0, 1, 5);
        rotateOnChain(alice, 2);
        bytes memory sig = rotationSig(address(scope), alice, 1, 1, 2, 5);
        vm.expectRevert(abi.encodeWithSelector(MemberKeys.EffectiveEpochTooEarly.selector, 5, 6));
        keys.rotate(address(scope), alice, keyOf(alice, 1), 5, sig);
    }

    function test_effectiveEpochZeroRefused() public {
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 0);
        vm.expectRevert(abi.encodeWithSelector(MemberKeys.EffectiveEpochTooEarly.selector, 0, 1));
        keys.rotate(address(scope), alice, keyOf(alice, 0), 0, sig);
    }

    function test_rotationsPerAccountBounded() public {
        keys.enroll(address(scope), alice);
        uint256 max = keys.MAX_ROTATIONS();
        for (uint256 i = 0; i < max; i++) {
            doRotate(address(scope), alice, i, i + 1, uint64(i + 1));
        }
        rotateOnChain(alice, max + 1);
        bytes memory sig = rotationSig(address(scope), alice, max, max, max + 1, uint64(max + 1));
        vm.expectRevert(MemberKeys.TooManyRotations.selector);
        keys.rotate(address(scope), alice, keyOf(alice, max), uint64(max + 1), sig);
    }

    function test_perCourtScopes() public {
        PinCourt other = new PinCourt(address(ev));
        keys.enroll(address(scope), alice);
        keys.enroll(address(other), alice);
        doRotate(address(scope), alice, 0, 1, 5);
        assertEq(keys.keyHashAt(address(scope), alice, 5), keccak256(keyOf(alice, 1)));
        assertEq(keys.keyHashAt(address(other), alice, 5), keccak256(keyOf(alice, 0)));
    }

    // ------------------------------------------------------------ cannot void what the old key signed

    function test_epochFloor() public {
        bytes32 st = keccak256("statement 12");
        ev.set(st, 12);
        keys.noteEpoch(address(scope), st);
        assertEq(keys.epochFloor(address(scope)), 12);
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        bytes memory sig = rotationSig(address(scope), alice, 0, 0, 1, 12);
        vm.expectRevert(abi.encodeWithSelector(MemberKeys.EffectiveEpochTooEarly.selector, 12, 13));
        keys.rotate(address(scope), alice, keyOf(alice, 0), 12, sig);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 13, rotationSig(address(scope), alice, 0, 0, 1, 13));
    }

    function test_noteEpochOnlyRaises() public {
        bytes32 a = keccak256("a");
        bytes32 b = keccak256("b");
        ev.set(a, 12);
        ev.set(b, 4);
        keys.noteEpoch(address(scope), a);
        keys.noteEpoch(address(scope), b);
        assertEq(keys.epochFloor(address(scope)), 12);
        vm.expectRevert(abi.encodeWithSelector(MemberKeys.NotProven.selector, keccak256("c")));
        keys.noteEpoch(address(scope), keccak256("c"));
    }

    function test_provenBeforeRotationKeepsOldKey() public {
        keys.enroll(address(scope), alice);
        vm.warp(1_000);
        uint64 provenAt = uint64(block.timestamp);
        vm.warp(2_000);
        doRotate(address(scope), alice, 0, 1, 5);
        // Epoch 7 was proven (with the old key's co-signature) before the rotation landed: it stays the old key's.
        assertEq(keys.keyHashFor(address(scope), alice, 7, provenAt), keccak256(keyOf(alice, 0)));
        // Proven after the rotation: the new key.
        assertEq(keys.keyHashFor(address(scope), alice, 7, 2_001), keccak256(keyOf(alice, 1)));
        // Proven in the rotation's own second: still the old key.
        assertEq(keys.keyHashFor(address(scope), alice, 7, 2_000), keccak256(keyOf(alice, 0)));
    }

    function test_verifyAt() public {
        keys.enroll(address(scope), alice);
        doRotate(address(scope), alice, 0, 1, 5);
        bytes memory m = "SETOFF/v1/stmt something";
        bytes memory k0 = keyOf(alice, 0);
        bytes memory k1 = keyOf(alice, 1);
        assertTrue(keys.verifyAt(address(scope), alice, 4, 0, k0, signWith(k0, m), m));
        assertFalse(keys.verifyAt(address(scope), alice, 4, 0, k1, signWith(k1, m), m));
        assertTrue(keys.verifyAt(address(scope), alice, 5, 0, k1, signWith(k1, m), m));
        assertFalse(keys.verifyAt(address(scope), alice, 5, 0, k0, signWith(k0, m), m));
        assertFalse(keys.verifyAt(address(scope), alice, 5, 0, k1, signWith(k0, m), m));
        vm.expectRevert(abi.encodeWithSelector(MemberKeys.NotEnrolled.selector, address(scope), bob));
        keys.verifyAt(address(scope), bob, 5, 0, k1, signWith(k1, m), m);
    }

    // ------------------------------------------------------------ the bricked account of a pinning court

    /// Court v8 pins the operator at construction and refuses its rotated key forever; MemberKeys re-pins it from the
    /// court's own pin, signed by the pinned key, and a court reading MemberKeys accepts the new key from then on.
    function test_rescuesOperatorPinnedByCourt() public {
        bytes32 pinned = court.keyHashOf(operator);
        assertEq(pinned, keccak256(pubkeyOf(operator)));
        rotateOnChain(operator, 1);
        // No explicit enrolment: the court's pin is the base.
        keys.rotate(address(court), operator, pubkeyOf(operator), 2, rotationSig(address(court), operator, 0, 0, 1, 2));
        assertEq(keys.baseKeyHashOf(address(court), operator), pinned);
        assertEq(keys.keyHashAt(address(court), operator, 1), pinned);
        assertEq(keys.keyHashAt(address(court), operator, 2), keccak256(keyOf(operator, 1)));
        bytes memory m = "SETOFF/v1/stmt epoch 2";
        assertTrue(
            keys.verifyAt(address(court), operator, 2, 0, keyOf(operator, 1), signWith(keyOf(operator, 1), m), m)
        );
    }

    function test_courtPinnedWatchtowerRotatesFromPinNotRegistry() public {
        // The watchtower rotated on chain before re-pinning: the base is still the court's pin, not the new key.
        rotateOnChain(watchtower, 1);
        keys.enroll(address(court), watchtower);
        assertEq(keys.baseKeyHashOf(address(court), watchtower), keccak256(pubkeyOf(watchtower)));
        keys.rotate(
            address(court), watchtower, pubkeyOf(watchtower), 1, rotationSig(address(court), watchtower, 0, 0, 1, 1)
        );
        assertEq(keys.currentKeyHash(address(court), watchtower), keccak256(keyOf(watchtower, 1)));
    }

    function testFuzz_onlyTheOldKeyRotates(uint256 signerSeed) public {
        vm.assume(signerSeed != 0);
        keys.enroll(address(scope), alice);
        rotateOnChain(alice, 1);
        bytes memory m =
            keys.rotateMessage(address(scope), alice, keccak256(keyOf(alice, 0)), keccak256(keyOf(alice, 1)), 5);
        bytes memory forged = signWith(keyOf(alice, signerSeed), m);
        vm.expectRevert(MemberKeys.BadOldKeySignature.selector);
        keys.rotate(address(scope), alice, keyOf(alice, 0), 5, forged);
    }
}

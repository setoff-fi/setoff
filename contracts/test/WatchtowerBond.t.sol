// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base, MockKeyStatus} from "./Base.sol";
import {WatchtowerBond} from "../src/WatchtowerBond.sol";
import {AnchorVerifier} from "../src/AnchorVerifier.sol";
import {AnchorRegistry} from "../src/AnchorRegistry.sol";
import {Pqc} from "../src/Pqc.sol";

contract WatchtowerBondTest is Base {
    WatchtowerBond internal wb;
    AnchorVerifier internal av;
    AnchorRegistry internal reg;
    uint64 internal constant UNBOND = 3 days;
    uint256 internal constant MIN = 5 ether;
    address internal watcher = makeAddr("outside-watcher");
    address internal reporter = makeAddr("reporter");
    address internal noPop = makeAddr("no-pop");
    bytes internal root = hex"3b748a22b9f669ce0590dbc17e2f324e4929195b3ce34b89b1a359b13edf0b80";
    bytes internal other = hex"77cbc7dd7ccf546000000000000000000000000000000000000000000000beef";
    uint8 internal constant HONEST = 1;
    uint8 internal constant WRONG = 2;
    address internal constant BURN = 0x000000000000000000000000000000000000dEaD;

    function setUp() public override {
        super.setUp();
        register(watcher);
        MockKeyStatus(KEY_STATUS).setKey(noPop, pubkeyOf(noPop), 1, false);
        av = new AnchorVerifier(CHAIN, ROLLUP, operator);
        reg = new AnchorRegistry(CHAIN, two(watchtower, watchtower2), 2);
        WatchtowerBond.RollupAnchors[] memory rs = new WatchtowerBond.RollupAnchors[](1);
        rs[0] = WatchtowerBond.RollupAnchors(ROLLUP, address(av), address(reg), operator);
        wb = new WatchtowerBond(CHAIN, UNBOND, MIN, rs);
        vm.deal(watcher, 100 ether);
        vm.deal(reporter, 1 ether);
    }

    function attestSig(address who, uint64 batch, bytes memory r, uint8 v) internal view returns (bytes memory) {
        return sign(who, wb.attestMessage(ROLLUP, batch, r, v));
    }

    function bondAs(address who, uint256 amount) internal {
        vm.prank(alice); // anyone may fund a watcher's bond
        wb.bond{value: amount}(who);
    }

    function recordAnchor(uint64 h, bytes memory r) internal {
        av.recordAnchor(h, r, "", 3, "", sign(operator, av.signBytes(h, r, "", 3, "")));
    }

    // ------------------------------------------------------------ messages

    /// The same vector as core/test/attest.test.ts.
    function test_attestMessageVector() public view {
        bytes memory m = wb.attestMessage(ROLLUP, 0x0102, hex"aabb", WRONG);
        assertEq(
            m,
            abi.encodePacked("SETOFF/v1/attest", uint8(15), "qorechain-diana", uint8(8), "setoff-1", hex"0000000000000102", uint8(2), hex"aabb", uint8(2))
        );
        bytes memory u = wb.unbondMessage(watcher, 7 ether, 3);
        assertEq(u, abi.encodePacked("SETOFF/v1/unbond", uint8(15), "qorechain-diana", address(wb), watcher, uint256(7 ether), uint64(3)));
    }

    // ------------------------------------------------------------ bonding

    function test_bondPinsTheRegistryKeyAndAnyoneMayFund() public {
        bondAs(watcher, 10 ether);
        WatchtowerBond.Watcher memory w = wb.watcherOf(watcher);
        assertEq(w.bonded, 10 ether);
        assertEq(w.keyHash, keccak256(pubkeyOf(watcher)));
        assertEq(wb.totalBonded(), 10 ether);
        assertEq(wb.watcherAccounts().length, 1);
        vm.prank(watcher);
        wb.bond{value: 1 ether}(watcher);
        assertEq(wb.watcherOf(watcher).bonded, 11 ether);
    }

    function test_bondNeedsProofOfPossession() public {
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotUsable.selector, noPop));
        bondAs(noPop, 10 ether);
        address unknown = makeAddr("unknown");
        vm.expectRevert(abi.encodeWithSelector(Pqc.KeyNotRegistered.selector, unknown));
        bondAs(unknown, 10 ether);
    }

    function test_bondBelowMinimumOrZeroReverts() public {
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BelowMinBond.selector, 1 ether, MIN));
        bondAs(watcher, 1 ether);
        vm.expectRevert(WatchtowerBond.ZeroValue.selector);
        bondAs(watcher, 0);
    }

    // ------------------------------------------------------------ attesting

    function test_honestAttestationIsRecorded() public {
        bondAs(watcher, 10 ether);
        recordAnchor(4, root);
        vm.prank(mallory); // any account relays
        wb.attest(ROLLUP, 4, root, HONEST, watcher, attestSig(watcher, 4, root, HONEST));
        WatchtowerBond.Attestation memory a = wb.attestationOf(watcher, ROLLUP, 4);
        assertEq(a.stateRoot, root);
        assertEq(a.verdict, HONEST);
        assertGt(a.at, 0);
        assertEq(wb.watcherOf(watcher).attestations, 1);
        // consistent with the anchor: rule (b) refuses
        bytes memory sig = attestSig(watcher, 4, root, HONEST);
        vm.expectRevert(WatchtowerBond.ConsistentWithAnchor.selector);
        wb.slashAnchorConflict(watcher, ROLLUP, 4, root, HONEST, sig, "");
        // one attestation per batch
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.AlreadyAttested.selector, watcher, 4));
        wb.attest(ROLLUP, 4, root, HONEST, watcher, sig);
    }

    function test_attestRefusesABadSignature() public {
        bondAs(watcher, 10 ether);
        bytes memory forged = attestSig(mallory, 4, root, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadSignature.selector, watcher));
        wb.attest(ROLLUP, 4, root, HONEST, watcher, forged);
        // signed for another verdict
        bytes memory sig = attestSig(watcher, 4, root, WRONG);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadSignature.selector, watcher));
        wb.attest(ROLLUP, 4, root, HONEST, watcher, sig);
    }

    function test_attestNeedsABondAndAVerdict() public {
        bytes memory sig = attestSig(watcher, 4, root, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.NotBonded.selector, watcher));
        wb.attest(ROLLUP, 4, root, HONEST, watcher, sig);
        bondAs(watcher, 10 ether);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadVerdict.selector, 0));
        wb.attest(ROLLUP, 4, root, 0, watcher, sig);
    }

    // ------------------------------------------------------------ rule (a): equivocation

    function test_equivocationOnRootIsSlashed() public {
        bondAs(watcher, 10 ether);
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        wb.attest(ROLLUP, 9, root, HONEST, watcher, sigA);
        bytes memory sigB = attestSig(watcher, 9, other, HONEST);
        uint256 burnBefore = BURN.balance;
        vm.prank(reporter);
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, "");
        assertEq(reporter.balance, 1 ether + 1 ether); // 10% of 10
        assertEq(BURN.balance - burnBefore, 9 ether);
        WatchtowerBond.Watcher memory w = wb.watcherOf(watcher);
        assertTrue(w.slashed);
        assertEq(w.bonded, 0);
        assertEq(wb.totalBonded(), 0);
        assertEq(wb.totalSlashed(), 10 ether);
        assertEq(wb.slashCount(), 1);
        // slashed for good: no new bond, no attestation, no second slash
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.WatcherSlashed.selector, watcher));
        bondAs(watcher, 10 ether);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.NothingToSlash.selector, watcher));
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, "");
    }

    function test_equivocationOnVerdictIsSlashed() public {
        bondAs(watcher, 10 ether);
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        bytes memory sigB = attestSig(watcher, 9, root, WRONG);
        vm.prank(reporter);
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, root, WRONG, sigB, "");
        assertTrue(wb.watcherOf(watcher).slashed);
    }

    function test_sameAttestationTwiceIsNotEquivocation() public {
        bondAs(watcher, 10 ether);
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        vm.expectRevert(WatchtowerBond.NotEquivocation.selector);
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, root, HONEST, sigA, "");
    }

    /// Different batches (or rollups) are two verdicts, not an equivocation: the second signature checks against the
    /// first batch's message and fails.
    function test_differentBatchesAreNotEquivocation() public {
        bondAs(watcher, 10 ether);
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        bytes memory sigB = attestSig(watcher, 10, other, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadSignature.selector, watcher));
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, "");
    }

    function test_equivocationEvidenceWithABadSignatureReverts() public {
        bondAs(watcher, 10 ether);
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        bytes memory forged = attestSig(mallory, 9, other, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadSignature.selector, watcher));
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, forged, "");
        assertFalse(wb.watcherOf(watcher).slashed);
    }

    /// Rotating the key on QoreChain after signing does not escape a slash: the pinned key comes in calldata.
    function test_keyRotationDoesNotEscapeASlash() public {
        bondAs(watcher, 10 ether);
        bytes memory oldKey = pubkeyOf(watcher);
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        bytes memory sigB = attestSig(watcher, 9, other, HONEST);
        bytes memory newKey = new bytes(Pqc.PUBLIC_KEY_LENGTH);
        newKey[0] = 0x42;
        MockKeyStatus(KEY_STATUS).setKey(watcher, newKey, 1, true);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.KeyChanged.selector, watcher));
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, "");
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.KeyChanged.selector, watcher));
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, newKey);
        vm.prank(reporter);
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, oldKey);
        assertTrue(wb.watcherOf(watcher).slashed);
    }

    function test_unbondedWatcherCannotBeSlashed() public {
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        bytes memory sigB = attestSig(watcher, 9, other, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.NotBonded.selector, watcher));
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, "");
    }

    // ------------------------------------------------------------ rule (b): conflict with the creator's anchor

    function test_honestToAConflictingRootIsSlashed() public {
        bondAs(watcher, 10 ether);
        recordAnchor(12, root);
        bytes memory sig = attestSig(watcher, 12, other, HONEST);
        wb.attest(ROLLUP, 12, other, HONEST, watcher, sig);
        vm.prank(reporter);
        wb.slashAnchorConflict(watcher, ROLLUP, 12, other, HONEST, sig, "");
        assertTrue(wb.watcherOf(watcher).slashed);
        assertEq(reporter.balance, 2 ether);
    }

    function test_wrongToTheAnchoredRootIsSlashed() public {
        bondAs(watcher, 10 ether);
        recordAnchor(12, root);
        bytes memory sig = attestSig(watcher, 12, root, WRONG);
        vm.prank(reporter);
        wb.slashAnchorConflict(watcher, ROLLUP, 12, root, WRONG, sig, "");
        assertTrue(wb.watcherOf(watcher).slashed);
    }

    function test_wrongToAnotherRootIsConsistent() public {
        bondAs(watcher, 10 ether);
        recordAnchor(12, root);
        bytes memory sig = attestSig(watcher, 12, other, WRONG);
        vm.expectRevert(WatchtowerBond.ConsistentWithAnchor.selector);
        wb.slashAnchorConflict(watcher, ROLLUP, 12, other, WRONG, sig, "");
    }

    function test_anchorRuleNeedsAnAnchorAValidSignatureAndAKnownRollup() public {
        bondAs(watcher, 10 ether);
        bytes memory sig = attestSig(watcher, 12, other, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.NoAnchor.selector, 12));
        wb.slashAnchorConflict(watcher, ROLLUP, 12, other, HONEST, sig, "");
        recordAnchor(12, root);
        bytes memory forged = attestSig(mallory, 12, other, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadSignature.selector, watcher));
        wb.slashAnchorConflict(watcher, ROLLUP, 12, other, HONEST, forged, "");
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.UnknownRollup.selector, "other-rollup"));
        wb.slashAnchorConflict(watcher, "other-rollup", 12, other, HONEST, sig, "");
    }

    /// A creator that signed two roots for one height is no reference: rule (b) refuses to judge against it.
    function test_conflictedAnchorIsNoReference() public {
        bondAs(watcher, 10 ether);
        recordAnchor(12, root);
        recordAnchor(12, other);
        bytes memory sig = attestSig(watcher, 12, other, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.AnchorConflicted.selector, 12));
        wb.slashAnchorConflict(watcher, ROLLUP, 12, other, HONEST, sig, "");
    }

    /// The AnchorRegistry is the second source: an anchor recorded only there is a reference, one that differs from
    /// the AnchorVerifier's makes the batch unjudgeable.
    function test_registryAnchorIsASecondSource() public {
        bondAs(watcher, 10 ether);
        reg.recordAnchor(ROLLUP, operator, 20, root, "", 3, "", sign(operator, reg.anchorSignBytes(ROLLUP, 20, root, "", 3, "")));
        assertEq(wb.anchoredRoot(ROLLUP, 20), root);
        reg.recordAnchor(ROLLUP, operator, 21, root, "", 3, "", sign(operator, reg.anchorSignBytes(ROLLUP, 21, root, "", 3, "")));
        recordAnchor(21, other);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.AnchorConflicted.selector, 21));
        wb.anchoredRoot(ROLLUP, 21);
        bytes memory sig = attestSig(watcher, 20, other, HONEST);
        vm.prank(reporter);
        wb.slashAnchorConflict(watcher, ROLLUP, 20, other, HONEST, sig, "");
        assertTrue(wb.watcherOf(watcher).slashed);
    }

    // ------------------------------------------------------------ unbonding

    function unbondSig(uint256 amount, uint64 nonce) internal view returns (bytes memory) {
        return sign(watcher, wb.unbondMessage(watcher, amount, nonce));
    }

    function test_unbondingWaitsTheDelayAndPaysTheWatcher() public {
        bondAs(watcher, 10 ether);
        wb.requestUnbond(watcher, 10 ether, 0, unbondSig(10 ether, 0));
        WatchtowerBond.Watcher memory w = wb.watcherOf(watcher);
        assertEq(w.bonded, 0);
        assertEq(w.unbonding, 10 ether);
        assertEq(w.unbondReadyAt, block.timestamp + UNBOND);
        // no attestations while nothing is bonded
        bytes memory sig = attestSig(watcher, 4, root, HONEST);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.NotBonded.selector, watcher));
        wb.attest(ROLLUP, 4, root, HONEST, watcher, sig);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.NotReady.selector, w.unbondReadyAt));
        wb.withdraw(watcher);
        vm.warp(block.timestamp + UNBOND);
        uint256 before = watcher.balance;
        vm.prank(mallory); // anyone triggers it, the watcher is paid
        wb.withdraw(watcher);
        assertEq(watcher.balance - before, 10 ether);
        assertEq(wb.totalBonded(), 0);
        vm.expectRevert(WatchtowerBond.NothingUnbonding.selector);
        wb.withdraw(watcher);
    }

    function test_unbondingStakeStaysSlashable() public {
        bondAs(watcher, 10 ether);
        bytes memory sigA = attestSig(watcher, 9, root, HONEST);
        wb.attest(ROLLUP, 9, root, HONEST, watcher, sigA);
        wb.requestUnbond(watcher, 5 ether, 0, unbondSig(5 ether, 0));
        bytes memory sigB = attestSig(watcher, 9, other, HONEST);
        vm.prank(reporter);
        wb.slashEquivocation(watcher, ROLLUP, 9, root, HONEST, sigA, other, HONEST, sigB, "");
        WatchtowerBond.Watcher memory w = wb.watcherOf(watcher);
        assertEq(w.bonded + w.unbonding, 0);
        assertEq(wb.totalSlashed(), 10 ether);
        vm.warp(block.timestamp + UNBOND);
        vm.expectRevert(WatchtowerBond.NothingUnbonding.selector);
        wb.withdraw(watcher);
    }

    function test_unbondNeedsTheWatchersSignatureAndTheNextNonce() public {
        bondAs(watcher, 10 ether);
        bytes memory forged = sign(mallory, wb.unbondMessage(watcher, 10 ether, 0));
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadSignature.selector, watcher));
        wb.requestUnbond(watcher, 10 ether, 0, forged);
        bytes memory sig = unbondSig(10 ether, 1);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadNonce.selector, 0, 1));
        wb.requestUnbond(watcher, 10 ether, 1, sig);
        wb.requestUnbond(watcher, 3 ether, 0, unbondSig(3 ether, 0));
        // replay of the same request: the nonce moved on
        bytes memory again = unbondSig(3 ether, 0);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BadNonce.selector, 1, 0));
        wb.requestUnbond(watcher, 3 ether, 0, again);
        // what stays bonded is 0 or at least the minimum
        bytes memory dust = unbondSig(6 ether, 1);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.BelowMinBond.selector, 1 ether, MIN));
        wb.requestUnbond(watcher, 6 ether, 1, dust);
        bytes memory tooMuch = unbondSig(8 ether, 1);
        vm.expectRevert(abi.encodeWithSelector(WatchtowerBond.InsufficientBond.selector, 7 ether, 8 ether));
        wb.requestUnbond(watcher, 8 ether, 1, tooMuch);
    }

    // ------------------------------------------------------------ construction and failure modes

    function test_constructorValidatesTheRollupSet() public {
        WatchtowerBond.RollupAnchors[] memory rs = new WatchtowerBond.RollupAnchors[](2);
        rs[0] = WatchtowerBond.RollupAnchors(ROLLUP, address(av), address(0), address(0));
        rs[1] = WatchtowerBond.RollupAnchors(ROLLUP, address(av), address(0), address(0));
        vm.expectRevert(WatchtowerBond.BadRollupSet.selector);
        new WatchtowerBond(CHAIN, UNBOND, MIN, rs);
        rs[1] = WatchtowerBond.RollupAnchors("x", address(0), address(reg), address(0));
        vm.expectRevert(WatchtowerBond.BadRollupSet.selector);
        new WatchtowerBond(CHAIN, UNBOND, MIN, rs);
        WatchtowerBond.RollupAnchors[] memory none = new WatchtowerBond.RollupAnchors[](0);
        WatchtowerBond open = new WatchtowerBond(CHAIN, UNBOND, MIN, none);
        assertEq(open.rollups().length, 0);
    }

    function test_inactivePrecompileFailsClosed() public {
        bondAs(watcher, 10 ether);
        bytes memory sig = attestSig(watcher, 4, root, HONEST);
        vm.etch(VERIFY, hex"");
        vm.expectRevert(Pqc.PrecompileUnavailable.selector);
        wb.attest(ROLLUP, 4, root, HONEST, watcher, sig);
    }
}

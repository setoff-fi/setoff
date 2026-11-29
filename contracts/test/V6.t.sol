// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base, MockNettingVerifier, MockKeyStatus} from "./Base.sol";
import {Pqc} from "../src/Pqc.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {INettingVerifier} from "../src/INettingVerifier.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// Court v6: `lock` and `claim` require NettingVerifier to have proven the statement's netting (§3.13). Everything
/// v5 enforced still holds (firstEpoch, one slash per epoch, per-payment locks, pinned keys); slashing, disproving
/// and executing do not depend on the proof.
contract V6Test is Base {
    ClearingCourt internal c6;
    MockNettingVerifier internal nv;
    uint64 internal constant FIRST = 10;

    function setUp() public override {
        super.setUp();
        nv = new MockNettingVerifier();
        nv.setStrict(true);
        c6 = new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, FIRST, nv);
        vm.prank(operator);
        c6.bondOperator{value: 10 ether}();
        vm.deal(address(this), 100 ether);
        c6.depositMargin{value: 10 ether}(alice);
        c6.depositMargin{value: 10 ether}(carol);
    }

    function cosign6(address who, bytes memory statement) internal view returns (bytes memory) {
        return sign(who, SetoffCodec.cosignMessage(address(c6), sha256(statement)));
    }

    function test_theVerifierIsFixedAtDeployment() public {
        assertEq(address(c6.nettingVerifier()), address(nv));
        vm.expectRevert(ClearingCourt.NoNettingVerifier.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, FIRST, INettingVerifier(address(0)));
    }

    function test_unprovenStatementCanNeitherLockNorClaim() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        bytes memory opSig = sign(operator, s);
        bytes memory co = cosign6(alice, s);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NettingNotProven.selector, sha256(s)));
        c6.lock(s, opSig, co, 0);
        vm.warp(settleBy + 1);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NettingNotProven.selector, sha256(s)));
        c6.claim(s, opSig, co, 0);
        assertEq(c6.lockedAmountOf(alice), 0);
        assertEq(c6.openClaimsOf(alice), 0);
    }

    function test_provenStatementLocksAndClaims() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        bytes memory opSig = sign(operator, s);
        bytes memory co = cosign6(alice, s);
        nv.setProven(sha256(s), true);
        uint64 until = c6.lock(s, opSig, co, 0);
        assertEq(until, settleBy + CLAIM_WINDOW);
        assertEq(c6.lockedAmountOf(alice), 5 ether);
        vm.warp(settleBy + 1);
        bytes32 id = c6.claim(s, opSig, co, 0);
        vm.warp(block.timestamp + DISPUTE);
        c6.execute(id);
        assertEq(c6.owed(bob), 5 ether);
        assertEq(c6.lockedAmountOf(alice), 0);
    }

    /// A proof is for exact statement bytes: proving one statement of an epoch does not open another of the same epoch.
    function test_aProofCoversOnlyItsOwnStatement() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        SetoffCodec.Payment[] memory other = new SetoffCodec.Payment[](1);
        other[0] = payment(alice, bob, 9_000_000);
        bytes memory t = statementFor(FIRST, settleBy, other);
        nv.setProven(sha256(s), true);
        bytes memory opSig = sign(operator, t);
        bytes memory co = cosign6(alice, t);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NettingNotProven.selector, sha256(t)));
        c6.lock(t, opSig, co, 0);
    }

    /// The proof does not replace the signatures: a proven statement still needs the operator's and the debtor's.
    function test_provenStatementStillNeedsBothSignatures() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        nv.setProven(sha256(s), true);
        bytes memory forged = sign(mallory, s);
        bytes memory co = cosign6(alice, s);
        vm.expectRevert(ClearingCourt.BadOperatorSignature.selector);
        c6.lock(s, forged, co, 0);
        bytes memory opSig = sign(operator, s);
        bytes memory wrongCourt = sign(alice, SetoffCodec.cosignMessage(address(court), sha256(s)));
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        c6.lock(s, opSig, wrongCourt, 0);
    }

    // ------------------------------------------------------------ v5 rules, unchanged

    function test_epochsBeforeTheCourtAreRefusedEvenIfProven() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST - 1, settleBy, defaultPlan());
        nv.setProven(sha256(s), true);
        bytes memory opSig = sign(operator, s);
        bytes memory co = cosign6(alice, s);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.EpochBeforeCourt.selector, FIRST - 1, FIRST));
        c6.lock(s, opSig, co, 0);
        vm.warp(settleBy + 1);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.EpochBeforeCourt.selector, FIRST - 1, FIRST));
        c6.claim(s, opSig, co, 0);
    }

    /// Equivocation needs no netting proof: two unproven statements of one epoch still slash, once.
    function test_equivocationSlashesWithoutAProofAndOnlyOnce() public {
        bytes memory a = statementFor(FIRST, uint64(block.timestamp + 10), defaultPlan());
        bytes memory b = statementFor(FIRST, uint64(block.timestamp + 10), new SetoffCodec.Payment[](0));
        bytes memory sa = sign(operator, a);
        bytes memory sb = sign(operator, b);
        vm.prank(mallory);
        c6.slashEquivocation(a, sa, b, sb);
        assertEq(c6.bond(), 0);
        vm.prank(operator);
        c6.bondOperator{value: 1 ether}();
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.AlreadySlashed.selector, FIRST));
        c6.slashEquivocation(a, sa, b, sb);
    }

    function test_lockFreezesOnlyItsPayment() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        nv.setProven(sha256(s), true);
        bytes memory opSig = sign(operator, s);
        c6.lock(s, opSig, cosign6(alice, s), 0);
        c6.lock(s, opSig, cosign6(alice, s), 0); // idempotent
        assertEq(c6.lockedAmountOf(alice), 5 ether);
        uint64 nonce = c6.withdrawNonce(alice);
        c6.requestWithdrawal(alice, 10 ether, nonce, sign(alice, SetoffCodec.withdrawMessage(bytes(CHAIN), bytes(ROLLUP), address(c6), alice, 10 ether, nonce)));
        vm.warp(block.timestamp + DELAY);
        c6.withdrawMargin(alice); // pays the 5 unlocked QOR only
        assertEq(c6.marginOf(alice), 5 ether);
    }

    /// A claim on a proven statement is disproved by the watchtower quorum as before; the proof does not shield it.
    function test_provenClaimIsStillDisprovedByTheQuorum() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        nv.setProven(sha256(s), true);
        vm.warp(settleBy + 1);
        bytes32 id = c6.claim(s, sign(operator, s), cosign6(alice, s), 0);
        bytes memory paid = paidFor(s, 0, 3);
        address[] memory ws = two(watchtower, watchtower3);
        c6.disprove(id, paid, ws, attest(ws, paid));
        assertEq(uint8(c6.getClaim(id).status), uint8(ClearingCourt.ClaimStatus.Cancelled));
    }

    function test_rotatedDebtorKeyIsRefusedOnAProvenStatement() public {
        uint64 settleBy = uint64(block.timestamp + 10);
        bytes memory s = statementFor(FIRST, settleBy, defaultPlan());
        nv.setProven(sha256(s), true);
        bytes memory opSig = sign(operator, s);
        bytes memory co = cosign6(alice, s); // alice's key was pinned by her deposit
        bytes memory rotated = new bytes(Pqc.PUBLIC_KEY_LENGTH);
        rotated[0] = 0x42;
        MockKeyStatus(KEY_STATUS).setKey(alice, rotated, 1, true);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.KeyChanged.selector, alice));
        c6.lock(s, opSig, co, 0);
    }
}

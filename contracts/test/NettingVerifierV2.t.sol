// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {NettingVerifierV2} from "../src/NettingVerifierV2.sol";
import {NettingStarkV2} from "../src/NettingStarkV2.sol";
import {ProofProbeV2, IStagedNettingVerifierV2} from "../src/ProofProbeV2.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {INettingVerifierV2} from "../src/INettingVerifier.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// NettingVerifierV2 and court v7 (docs/PROTOCOL.md §3.5, §3.13) on test/vectors/stark-v2.json (PARAMS_V2: 80 queries,
/// 26 bits), proved by the TypeScript prover: every listed member's cosign2 over (court, H(statement), C, members,
/// imageId) is required, the operator's statement signature, the plan and the STARK; court v7 checks the debtor's
/// cosign2 from the verifier's record.
contract NettingVerifierV2Test is Base {
    NettingVerifierV2 internal nv;
    ClearingCourt internal c7;
    bytes internal statement;
    bytes32 internal statementHash;
    address[4] internal members;
    int256[4] internal nets;
    uint256 internal count;
    uint256 internal commitment;
    uint256[] internal proof;
    bytes32 internal imageId;

    function setUp() public override {
        super.setUp();
        string memory json = vm.readFile("test/vectors/stark-v2.json");
        imageId = vm.parseJsonBytes32(json, ".imageId");
        statement = vm.parseJsonBytes(json, ".statement");
        statementHash = vm.parseJsonBytes32(json, ".statementHash");
        address[] memory ms = vm.parseJsonAddressArray(json, ".members");
        int256[] memory ns = vm.parseJsonIntArray(json, ".nets");
        for (uint256 i = 0; i < 4; i++) {
            members[i] = ms[i];
            nets[i] = ns[i];
        }
        count = vm.parseJsonUint(json, ".count");
        commitment = vm.parseJsonUint(json, ".commitment");
        proof = vm.parseJsonUintArray(json, ".proof");
        // The verifier names the court deployed right after it (the deploy script predicts the address the same way).
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        nv = new NettingVerifierV2(CHAIN, ROLLUP, operator, imageId, next);
        c7 = new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, INettingVerifierV2(address(nv)));
        assertEq(address(c7), next);
        vm.deal(address(this), 100 ether);
        c7.depositMargin{value: 10 ether}(members[0]);
        c7.depositMargin{value: 10 ether}(members[1]);
        c7.depositMargin{value: 10 ether}(members[2]);
    }

    // ------------------------------------------------------------ helpers

    function opSig() internal view returns (bytes memory) {
        return sign(operator, statement);
    }

    function sigsFor(bytes32 h, uint256 c, address[4] memory ms) internal view returns (bytes[4] memory s) {
        bytes memory m = nv.cosignMessage(h, c, ms);
        for (uint256 i = 0; i < 4; i++) if (ms[i] != address(0)) s[i] = sign(ms[i], m);
    }

    function sigs() internal view returns (bytes[4] memory) {
        return sigsFor(statementHash, commitment, members);
    }

    function stark(uint256[] memory pr) internal view returns (bool) {
        return nv.verifyStark(statementHash, commitment, count, nets, members, pr);
    }

    function stageAll(bytes32 id, uint256[] memory pr, uint256 chunk) internal {
        for (uint256 i = 0; i < pr.length; i += chunk) {
            uint256 end = i + chunk > pr.length ? pr.length : i + chunk;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = pr[j];
            nv.stage(id, part);
        }
    }

    function tampered(uint256 i, uint256 delta) internal view returns (uint256[] memory pr) {
        pr = proof;
        pr[i] = pr[i] ^ delta;
    }

    // ------------------------------------------------------------ parameters and the honest proof

    function test_parametersAndVectorShape() public view {
        assertEq(NettingStarkV2.QUERIES, 80);
        assertEq(NettingStarkV2.GRINDING_BITS, 26);
        assertEq(NettingStarkV2.PROOF_WORDS, 123 + 80 * 163);
        assertEq(proof.length, NettingStarkV2.PROOF_WORDS);
        assertEq(sha256(statement), statementHash);
    }

    function test_verifiesTheProof() public {
        uint256 g = gasleft();
        assertTrue(stark(proof));
        emit log_named_uint("STARK v2 verification gas", g - gasleft());
    }

    /// The same proof is no v1 proof and v1 parameters are no v2 ones: the v2 seed carries its own tag and digest.
    function test_v1VectorDoesNotVerifyUnderV2() public view {
        string memory json = vm.readFile("test/vectors/stark.json");
        uint256[] memory pr1 = vm.parseJsonUintArray(json, ".proof");
        assertFalse(nv.verifyStark(statementHash, commitment, count, nets, members, pr1));
    }

    function test_proveNeedsEveryMemberAndRecords() public {
        bytes[4] memory s = sigs();
        bytes memory op = opSig();
        uint256 g = gasleft();
        bytes32 h = nv.prove(statement, members, nets, commitment, op, s, proof);
        emit log_named_uint("v2 prove() gas (calldata proof, 3 members)", g - gasleft());
        assertEq(h, statementHash);
        (bool ok, uint256 c, uint64 epoch, uint32 n,) = nv.proven(h);
        assertTrue(ok);
        assertEq(c, commitment);
        assertEq(epoch, 99);
        assertEq(n, count);
        (address[4] memory ms, bytes32 mnh,,) = nv.provenDetail(h);
        assertEq(ms[0], members[0]);
        assertEq(mnh, keccak256(abi.encode(members, nets)));
        assertEq(nv.cosignMessageOf(h), nv.cosignMessage(h, commitment, members));
        assertEq(nv.keyHashOf(members[1]), keccak256(pubkeyOf(members[1])));
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.AlreadyProven.selector, h));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    /// The on-chain path: the proof staged as data contracts (two per transaction, as the ops script does), then proven.
    function test_proveStagedFromDataContracts() public {
        bytes32 id = statementHash;
        uint256 g = gasleft();
        stageAll(id, proof, 1534);
        emit log_named_uint("staging gas, whole proof", g - gasleft());
        assertEq(nv.stagedLength(address(this), id), proof.length);
        assertEq(nv.stagedChunks(address(this), id).length, 18); // ceil(13163 / 767)
        uint256[] memory back = nv.stagedProof(address(this), id);
        assertEq(keccak256(abi.encode(back)), keccak256(abi.encode(proof)));
        bytes[4] memory s = sigs();
        bytes memory op = opSig();
        g = gasleft();
        nv.proveStaged(statement, members, nets, commitment, op, s, id);
        uint256 used = g - gasleft();
        emit log_named_uint("v2 proveStaged() gas", used);
        assertLt(used, 30_000_000);
        (, , address up, bytes32 sid) = nv.provenDetail(statementHash);
        assertEq(up, address(this));
        assertEq(sid, id);
        uint256[] memory more = new uint256[](1);
        vm.expectRevert(NettingVerifierV2.StagedFull.selector);
        nv.stage(id, more);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.AlreadyProven.selector, id));
        nv.unstage(id);
    }

    function test_unstageLetsABotchedUploadBeRedone() public {
        bytes32 id = bytes32("x");
        stageAll(id, tampered(5, 1), 2000);
        nv.unstage(id);
        assertEq(nv.stagedLength(address(this), id), 0);
        stageAll(id, proof, 2000);
        nv.proveStaged(statement, members, nets, commitment, opSig(), sigs(), id);
        (bool ok,,,,) = nv.proven(statementHash);
        assertTrue(ok);
    }

    function test_stagingIsPerUploader() public {
        vm.prank(mallory);
        nv.stage(statementHash, proof);
        bytes[4] memory s = sigs();
        bytes memory op = opSig();
        vm.expectRevert(NettingVerifierV2.InvalidProof.selector); // the caller's own slot is empty
        nv.proveStaged(statement, members, nets, commitment, op, s, statementHash);
    }

    // ------------------------------------------------------------ the members' co-signatures

    function test_refusesAMissingMemberSignature() public {
        bytes[4] memory s = sigs();
        s[1] = "";
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.MissingMemberSignature.selector, members[1]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesAForgedMemberSignature() public {
        bytes[4] memory s = sigs();
        s[2] = sign(mallory, nv.cosignMessage(statementHash, commitment, members));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.BadMemberSignature.selector, members[2]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    /// A member that recomputed another C signed another message: the proof's C is not attested by it.
    function test_refusesAMemberSignatureOverAnotherCommitment() public {
        bytes[4] memory s = sigs();
        s[0] = sign(members[0], nv.cosignMessage(statementHash, commitment + 1, members));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.BadMemberSignature.selector, members[0]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesAMemberSignatureForAnotherImage() public {
        bytes[4] memory s = sigs();
        s[0] = sign(members[0], SetoffCodec.cosign2Message(address(c7), statementHash, commitment, members, bytes32(uint256(imageId) ^ 1)));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.BadMemberSignature.selector, members[0]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesAMemberSignatureForAnotherCourt() public {
        bytes[4] memory s = sigs();
        s[0] = sign(members[0], SetoffCodec.cosign2Message(address(court), statementHash, commitment, members, imageId));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.BadMemberSignature.selector, members[0]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    /// The v4 co-signature ("SETOFF/v1/cosign" | court | H(statement)) is not a cosign2.
    function test_refusesALegacyCosignature() public {
        bytes[4] memory s = sigs();
        s[1] = sign(members[1], SetoffCodec.cosignMessage(address(c7), statementHash));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.BadMemberSignature.selector, members[1]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesASignatureInAnUnusedSlot() public {
        bytes[4] memory s = sigs();
        s[3] = sign(mallory, nv.cosignMessage(statementHash, commitment, members));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.UnexpectedSignature.selector, 3));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesARotatedMemberKey() public {
        nv.prove(statement, members, nets, commitment, opSig(), sigs(), proof); // pins the members' keys
        bytes memory pk = pubkeyOf(mallory);
        (bool ok,) = KEY_STATUS.call(abi.encodeWithSignature("setKey(address,bytes,uint8,bool)", members[0], pk, uint8(1), true));
        assertTrue(ok);
        // a second statement (epoch 100) with the same members: refused before any signature check
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        st.epoch = 100;
        bytes memory s2 = SetoffCodec.encodeStatement(st);
        bytes[4] memory s = sigsFor(sha256(s2), commitment, members);
        bytes memory op = sign(operator, s2);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.KeyChanged.selector, members[0]));
        nv.prove(s2, members, nets, commitment, op, s, proof);
    }

    // ------------------------------------------------------------ the operator's signature

    function test_needsTheOperatorsStatementSignature() public {
        bytes[4] memory s = sigs();
        bytes memory forged = sign(mallory, statement);
        vm.expectRevert(NettingVerifierV2.BadOperatorSignature.selector);
        nv.prove(statement, members, nets, commitment, forged, s, proof);
        bytes memory netproof = sign(operator, nv.netproofMessage(statementHash, commitment)); // not the statement
        vm.expectRevert(NettingVerifierV2.BadOperatorSignature.selector);
        nv.prove(statement, members, nets, commitment, netproof, s, proof);
    }

    // ------------------------------------------------------------ audit H-1: relabelled members

    /// test/vectors/stark-relabel-v2.json: the same obligations, salt and C, slots 0 and 1 relabelled, a statement
    /// whose plan is the netting under the relabelling. The STARK alone accepts it (C binds slot indices, not
    /// addresses); NettingVerifierV2 refuses it because every member co-signed the opening's order.
    function test_refusesRelabelledMembersEvenWithAValidStark() public {
        string memory json = vm.readFile("test/vectors/stark-relabel-v2.json");
        bytes memory st = vm.parseJsonBytes(json, ".statement");
        bytes32 h = vm.parseJsonBytes32(json, ".statementHash");
        address[] memory ms = vm.parseJsonAddressArray(json, ".members");
        int256[] memory ns = vm.parseJsonIntArray(json, ".nets");
        address[4] memory m;
        int256[4] memory n;
        for (uint256 i = 0; i < 4; i++) {
            m[i] = ms[i];
            n[i] = ns[i];
        }
        uint256 c = vm.parseJsonUint(json, ".commitment");
        assertEq(c, commitment, "same C");
        uint256[] memory pr = vm.parseJsonUintArray(json, ".proof");
        assertTrue(nv.verifyStark(h, c, vm.parseJsonUint(json, ".count"), n, m, pr), "the STARK alone accepts the relabelling");
        // members sign the opening's order (what they recompute); the relabelled list is another message
        bytes[4] memory s = sigsFor(h, c, members);
        // align signatures with the relabelled slots (each member's own signature, at its new slot)
        (s[0], s[1]) = (s[1], s[0]);
        bytes memory op = sign(operator, st);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV2.BadMemberSignature.selector, m[0]));
        nv.prove(st, m, n, c, op, s, pr);
    }

    // ------------------------------------------------------------ a malicious prover, on the v2 parameters

    function maliciousInputs()
        internal
        view
        returns (bytes memory st, bytes32 h, address[4] memory m, int256[4] memory n, uint256 c, uint256 cnt, uint256[] memory pr)
    {
        string memory json = vm.readFile("test/vectors/stark-malicious-v2.json");
        st = vm.parseJsonBytes(json, ".statement");
        h = vm.parseJsonBytes32(json, ".statementHash");
        address[] memory ms = vm.parseJsonAddressArray(json, ".members");
        int256[] memory ns = vm.parseJsonIntArray(json, ".nets");
        for (uint256 i = 0; i < 4; i++) {
            m[i] = ms[i];
            n[i] = ns[i];
        }
        c = vm.parseJsonUint(json, ".commitment");
        cnt = vm.parseJsonUint(json, ".count");
        pr = vm.parseJsonUintArray(json, ".proof");
    }

    /// Everyone signs (operator and all members, colluding), the plan matches the forged nets: only the STARK stands in
    /// the way, and it refuses (InvalidProof).
    function test_rejectsAMaliciousProverEvenWhenEveryoneSigned() public {
        (bytes memory st, bytes32 h, address[4] memory m, int256[4] memory n, uint256 c, uint256 cnt, uint256[] memory pr) = maliciousInputs();
        assertEq(pr.length, NettingStarkV2.PROOF_WORDS);
        assertFalse(nv.verifyStark(h, c, cnt, n, m, pr));
        bytes[4] memory s = sigsFor(h, c, m);
        bytes memory op = sign(operator, st);
        vm.expectRevert(NettingVerifierV2.InvalidProof.selector);
        nv.prove(st, m, n, c, op, s, pr);
    }

    /// The same through ProofProbeV2, as on chain: the refusal is recorded as InvalidProof in a successful transaction.
    function test_probeRecordsInvalidProofForTheMaliciousProver() public {
        (bytes memory st, bytes32 h, address[4] memory m, int256[4] memory n, uint256 c,, uint256[] memory pr) = maliciousInputs();
        ProofProbeV2 pp = new ProofProbeV2(IStagedNettingVerifierV2(address(nv)));
        for (uint256 i = 0; i < pr.length; i += 1534) {
            uint256 end = i + 1534 > pr.length ? pr.length : i + 1534;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = pr[j];
            pp.stage(bytes32("bad"), part);
        }
        assertEq(pp.stagedLength(address(this), bytes32("bad")), pr.length);
        bytes[4] memory s = sigsFor(h, c, m);
        bytes memory op = sign(operator, st);
        vm.expectEmit(true, true, false, false, address(pp));
        emit ProofProbeV2.ProveRefused(bytes32("bad"), NettingVerifierV2.InvalidProof.selector, "", 0);
        (bool ok, bytes4 sel) = pp.probe{gas: 29_000_000}(st, m, n, c, op, s, bytes32("bad"));
        assertFalse(ok);
        assertEq(sel, NettingVerifierV2.InvalidProof.selector);
        (bool proven,,,,) = nv.proven(h);
        assertFalse(proven);
    }

    function test_probeRefusesTooLittleGas() public {
        (bytes memory st,, address[4] memory m, int256[4] memory n, uint256 c,,) = maliciousInputs();
        ProofProbeV2 pp = new ProofProbeV2(IStagedNettingVerifierV2(address(nv)));
        bytes[4] memory s;
        vm.expectRevert();
        pp.probe{gas: 5_000_000}(st, m, n, c, "", s, bytes32("bad"));
    }

    // ------------------------------------------------------------ tampered proofs

    function test_rejectsEachTamperedRegion() public view {
        uint256 q = NettingStarkV2.Q0;
        uint256[14] memory spots = [
            uint256(0), 1, 5, NettingStarkV2.OOD + 3, NettingStarkV2.OOD + 70, NettingStarkV2.OOD + 80, NettingStarkV2.REM + 7,
            NettingStarkV2.NONCE, q + 12, q + 44, q + 55, q + 72, q + 77, NettingStarkV2.PROOF_WORDS - 1
        ];
        for (uint256 i = 0; i < spots.length; i++) assertFalse(stark(tampered(spots[i], 1)), "tampered word accepted");
    }

    function test_rejectsWrongPublicInputs() public view {
        int256[4] memory n2 = nets;
        n2[0] += 1;
        n2[1] -= 1;
        assertFalse(nv.verifyStark(statementHash, commitment, count, n2, members, proof), "nets");
        assertFalse(nv.verifyStark(statementHash, commitment + 1, count, nets, members, proof), "commitment");
        assertFalse(nv.verifyStark(statementHash, commitment, count + 1, nets, members, proof), "count");
        assertFalse(nv.verifyStark(statementHash, commitment, count + NettingStarkV2.P, nets, members, proof), "count + p");
        int256[4] memory n3 = nets;
        n3[3] = type(int256).min; // out of range: refused, no revert (audit I-4)
        assertFalse(nv.verifyStark(statementHash, commitment, count, n3, members, proof), "int256.min");
    }

    function testFuzz_rejectsAnyChangedWord(uint256 i, uint256 delta) public view {
        i = bound(i, 0, NettingStarkV2.PROOF_WORDS - 1);
        vm.assume(delta != 0);
        assertFalse(stark(tampered(i, delta)));
    }

    // ------------------------------------------------------------ court v7

    function test_courtV7LocksAndClaimsOnlyWithTheProofAndTheDebtorsCosign2() public {
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        address debtor = st.payments[0].debtor;
        bytes memory op = opSig();
        bytes memory cosig = sign(debtor, nv.cosignMessage(statementHash, commitment, members));
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NettingNotProven.selector, statementHash));
        c7.lock(statement, op, cosig, 0);
        nv.prove(statement, members, nets, commitment, op, sigs(), proof);
        // the v4 co-signature naming this very court is refused by v7
        bytes memory legacy = sign(debtor, SetoffCodec.cosignMessage(address(c7), statementHash));
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        c7.lock(statement, op, legacy, 0);
        // a cosign2 over the relabelled order is refused too
        address[4] memory swapped = members;
        (swapped[0], swapped[1]) = (swapped[1], swapped[0]);
        bytes memory relabelled = sign(debtor, nv.cosignMessage(statementHash, commitment, swapped));
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        c7.lock(statement, op, relabelled, 0);
        uint256 g = gasleft();
        uint64 until = c7.lock(statement, op, cosig, 0);
        emit log_named_uint("court v7 lock() gas (proven)", g - gasleft());
        assertEq(until, st.settleBy + CLAIM_WINDOW);
        vm.warp(st.settleBy + 1);
        bytes32 claimId = c7.claim(statement, op, cosig, 0);
        assertEq(uint8(c7.getClaim(claimId).status), uint8(ClearingCourt.ClaimStatus.Open));
    }

    function test_courtV7ChecksItsVerifier() public {
        assertEq(address(c7.nettingVerifier()), address(nv));
        assertEq(c7.imageId(), imageId);
        // a verifier naming another court
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.VerifierNamesAnotherCourt.selector, address(c7)));
        new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, INettingVerifierV2(address(nv)));
        // a verifier for this court but another operator, or another rollup
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        NettingVerifierV2 other = new NettingVerifierV2(CHAIN, ROLLUP, mallory, imageId, next);
        vm.expectRevert(ClearingCourt.VerifierConfigMismatch.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, INettingVerifierV2(address(other)));
        next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        NettingVerifierV2 otherRollup = new NettingVerifierV2(CHAIN, "setoff-2", operator, imageId, next);
        vm.expectRevert(ClearingCourt.VerifierConfigMismatch.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, INettingVerifierV2(address(otherRollup)));
    }
}

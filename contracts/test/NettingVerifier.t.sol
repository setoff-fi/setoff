// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {NettingVerifier} from "../src/NettingVerifier.sol";
import {NettingStark} from "../src/NettingStark.sol";
import {ProofProbe, IStagedNettingVerifier} from "../src/ProofProbe.sol";
import {NettingGate, IClearingCourt, INettingVerifier} from "../src/NettingGate.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// The netting STARK of test/vectors/stark.json (core/scripts/stark-vectors.ts): proved by the TypeScript prover,
/// verified here by the Solidity verifier; every tampering must fail.
contract NettingVerifierTest is Base {
    NettingVerifier internal nv;
    bytes internal statement;
    bytes32 internal statementHash;
    address[4] internal members;
    int256[4] internal nets;
    uint256 internal count;
    uint256 internal commitment;
    uint256[] internal proof;
    bytes32 internal imageId;
    bytes internal tsNetproof;

    function setUp() public override {
        super.setUp();
        string memory json = vm.readFile("test/vectors/stark.json");
        imageId = vm.parseJsonBytes32(json, ".imageId");
        tsNetproof = vm.parseJsonBytes(json, ".netproofMessage");
        nv = new NettingVerifier(CHAIN, ROLLUP, operator, imageId);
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
    }

    function stark(uint256[] memory pr) internal view returns (bool) {
        return nv.verifyStark(statementHash, commitment, count, nets, members, pr);
    }

    function opSig() internal view returns (bytes memory) {
        return sign(operator, nv.netproofMessage(statementHash, commitment));
    }

    // ------------------------------------------------------------ the honest proof

    function test_vectorShape() public view {
        assertEq(sha256(statement), statementHash);
        assertEq(proof.length, NettingStark.PROOF_WORDS);
    }

    /// The operator signs the same bytes in TypeScript (core) as the contract rebuilds.
    function test_netproofMessageMatchesTheTypeScriptBytes() public view {
        assertEq(nv.netproofMessage(statementHash, commitment), tsNetproof);
        assertEq(nv.imageId(), imageId);
    }

    function test_verifiesTheProof() public {
        uint256 g = gasleft();
        assertTrue(stark(proof));
        emit log_named_uint("STARK verification gas", g - gasleft());
    }

    function test_proveRecordsTheStatement() public {
        uint256 g = gasleft();
        bytes32 h = nv.prove(statement, members, nets, commitment, opSig(), proof);
        emit log_named_uint("prove() gas", g - gasleft());
        assertEq(h, statementHash);
        (bool ok, uint256 c, uint64 epoch, uint32 n,) = nv.proven(h);
        assertTrue(ok);
        assertEq(c, commitment);
        assertEq(epoch, 99);
        assertEq(n, count);
        assertEq(nv.provenCount(), 1);
        bytes memory sig = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifier.AlreadyProven.selector, h));
        nv.prove(statement, members, nets, commitment, sig, proof);
    }

    /// The on-chain path: the proof uploaded in chunks of 1500 words, then proven from storage.
    function test_proveStagedRecordsTheStatementAndKeepsTheProof() public {
        bytes32 id = statementHash;
        for (uint256 i = 0; i < proof.length; i += 1500) {
            uint256 end = i + 1500 > proof.length ? proof.length : i + 1500;
            uint256[] memory chunk = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) chunk[j - i] = proof[j];
            nv.stage(id, chunk);
        }
        assertEq(nv.stagedLength(address(this), id), proof.length);
        bytes memory sig = opSig();
        uint256 g = gasleft();
        nv.proveStaged(statement, members, nets, commitment, sig, id);
        emit log_named_uint("proveStaged() gas", g - gasleft());
        (bool ok,,,,) = nv.proven(statementHash);
        assertTrue(ok);
        assertTrue(stark(nv.stagedProof(address(this), id)));
        uint256[] memory more = new uint256[](1);
        vm.expectRevert(NettingVerifier.StagedFull.selector);
        nv.stage(id, more);
    }

    function test_proveStagedRefusesAnotherUploadersChunks() public {
        vm.prank(mallory);
        nv.stage(statementHash, proof);
        bytes memory sig = opSig();
        vm.expectRevert(NettingVerifier.InvalidProof.selector); // the caller's own slot is empty
        nv.proveStaged(statement, members, nets, commitment, sig, statementHash);
    }

    // ------------------------------------------------------------ the probe records why a proof was refused

    function probeStage(ProofProbe pp, bytes32 id, uint256[] memory pr) internal {
        for (uint256 i = 0; i < pr.length; i += 1500) {
            uint256 end = i + 1500 > pr.length ? pr.length : i + 1500;
            uint256[] memory chunk = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) chunk[j - i] = pr[j];
            pp.stage(id, chunk);
        }
    }

    /// The on-chain tamper evidence: on a statement not yet proven, a proof with trace value 12 of the first query
    /// flipped is refused with InvalidProof (the STARK itself), recorded in a successful transaction; the honest proof
    /// is then accepted, and the same tampered proof afterwards fails earlier, with AlreadyProven.
    function test_probeRecordsInvalidProofBeforeTheHonestProof() public {
        ProofProbe pp = new ProofProbe(IStagedNettingVerifier(address(nv)));
        uint256[] memory bad = tampered(NettingStark.Q0 + 12, 1);
        probeStage(pp, bytes32("bad"), bad);
        assertEq(pp.stagedLength(address(this), bytes32("bad")), proof.length);
        bytes memory sig = opSig();
        vm.expectEmit(true, true, false, false, address(pp));
        emit ProofProbe.ProveRefused(bytes32("bad"), NettingVerifier.InvalidProof.selector, "");
        (bool ok, bytes4 sel) = pp.probe(statement, members, nets, commitment, sig, bytes32("bad"));
        assertFalse(ok);
        assertEq(sel, NettingVerifier.InvalidProof.selector);
        (bool proven,,,,) = nv.proven(statementHash);
        assertFalse(proven);
        nv.prove(statement, members, nets, commitment, sig, proof);
        (, sel) = pp.probe(statement, members, nets, commitment, sig, bytes32("bad"));
        assertEq(sel, NettingVerifier.AlreadyProven.selector);
    }

    function test_probeStagingIsPerCaller() public {
        ProofProbe pp = new ProofProbe(IStagedNettingVerifier(address(nv)));
        probeStage(pp, bytes32("x"), proof);
        assertEq(pp.stagedLength(mallory, bytes32("x")), 0);
        bytes memory sig = opSig();
        vm.prank(mallory);
        (bool ok,) = pp.probe(statement, members, nets, commitment, sig, bytes32("x"));
        assertFalse(ok); // mallory's (empty) staged proof, not ours
        (bool accepted,) = pp.probe(statement, members, nets, commitment, sig, bytes32("x"));
        assertTrue(accepted);
    }

    // ------------------------------------------------------------ a malicious prover

    /// test/vectors/stark-malicious.json (core/scripts/stark-malicious-vector.ts): the public nets move 1 uqor, the
    /// trace (from the real obligations) violates the final-sum rule only, and the prover committed to the low-degree
    /// part of the composition, so roots, openings, FRI and the proof of work are all consistent. The statement's plan
    /// matches the forged nets and the operator signs, so only the STARK can refuse it: InvalidProof.
    function test_rejectsAMaliciousProverWithAConsistentlyCommittedBadTrace() public {
        string memory json = vm.readFile("test/vectors/stark-malicious.json");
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
        uint256[] memory pr = vm.parseJsonUintArray(json, ".proof");
        assertEq(pr.length, NettingStark.PROOF_WORDS);
        assertFalse(nv.verifyStark(h, c, vm.parseJsonUint(json, ".count"), n, m, pr));
        bytes memory sig = sign(operator, nv.netproofMessage(h, c));
        vm.expectRevert(NettingVerifier.InvalidProof.selector);
        nv.prove(st, m, n, c, sig, pr);
    }

    // ------------------------------------------------------------ tampered proofs

    function tampered(uint256 i, uint256 delta) internal view returns (uint256[] memory pr) {
        pr = proof;
        pr[i] = pr[i] ^ delta;
    }

    function test_rejectsEachTamperedRegion() public view {
        uint256 q = NettingStark.Q0;
        uint256[14] memory spots = [
            uint256(0), // trace root
            1, // (H, R) root
            5, // a FRI root
            NettingStark.OOD + 3, // T_3(z)
            NettingStark.OOD + 40 + 30, // T_30(ωz)
            NettingStark.OOD + 80, // H(z)
            NettingStark.REM + 7, // remainder coefficient
            NettingStark.NONCE,
            q + 12, // trace value, query 0
            q + 40 + 4, // trace path, query 0
            q + 55, // H(x), query 0
            q + 72, // FRI layer 0 value, query 0
            q + 72 + 2 + 3, // FRI layer 0 path, query 0
            NettingStark.PROOF_WORDS - 1 // last FRI path word of the last query
        ];
        for (uint256 i = 0; i < spots.length; i++) {
            assertFalse(stark(tampered(spots[i], 1)), "tampered word accepted");
        }
    }

    function test_rejectsWrongPublicInputs() public {
        int256[4] memory n2 = nets;
        n2[0] += 1;
        n2[1] -= 1;
        assertFalse(nv.verifyStark(statementHash, commitment, count, n2, members, proof), "nets");
        assertFalse(nv.verifyStark(statementHash, commitment + 1, count, nets, members, proof), "commitment");
        assertFalse(nv.verifyStark(statementHash, commitment, count + 1, nets, members, proof), "count");
        assertFalse(nv.verifyStark(statementHash, commitment, count - 1, nets, members, proof), "count");
        assertFalse(nv.verifyStark(bytes32(uint256(statementHash) ^ 1), commitment, count, nets, members, proof), "statement");
        address[4] memory m2 = members;
        (m2[0], m2[1]) = (m2[1], m2[0]);
        assertFalse(nv.verifyStark(statementHash, commitment, count, nets, m2, proof), "members");
        address[4] memory m3 = members;
        m3[3] = makeAddr("stranger");
        assertFalse(nv.verifyStark(statementHash, commitment, count, nets, m3, proof), "extra member");
    }

    function test_rejectsTruncatedAndNonCanonical() public view {
        uint256[] memory shortProof = new uint256[](proof.length - 1);
        for (uint256 i = 0; i < shortProof.length; i++) shortProof[i] = proof[i];
        assertFalse(stark(shortProof));
        uint256[] memory pr = proof;
        pr[NettingStark.OOD] += NettingStark.P; // same residue, non-canonical encoding
        assertFalse(stark(pr));
    }

    /// Any single changed word of the proof makes it fail.
    function testFuzz_rejectsAnyChangedWord(uint256 i, uint256 delta) public view {
        i = bound(i, 0, NettingStark.PROOF_WORDS - 1);
        vm.assume(delta != 0);
        assertFalse(stark(tampered(i, delta)));
    }

    // ------------------------------------------------------------ the statement binding

    function test_refusesAPlanThatIsNotTheNetting() public {
        // same nets, plan reordered: the deterministic plan (§3.3) is the only one accepted
        int256[4] memory n2 = nets;
        (n2[0], n2[1]) = (n2[1], n2[0]);
        address[4] memory m2 = members;
        (m2[0], m2[1]) = (m2[1], m2[0]);
        bytes memory sig = opSig();
        vm.expectRevert(NettingVerifier.InvalidProof.selector);
        nv.prove(statement, m2, n2, commitment, sig, proof); // plan still matches, the proof does not
        int256[4] memory n3 = nets;
        n3[0] += 1;
        n3[2] -= 1;
        vm.expectRevert(NettingVerifier.PlanMismatch.selector);
        nv.prove(statement, members, n3, commitment, sig, proof);
    }

    function test_refusesWithoutTheOperatorsSignature() public {
        bytes memory forged = sign(mallory, nv.netproofMessage(statementHash, commitment));
        vm.expectRevert(NettingVerifier.BadOperatorSignature.selector);
        nv.prove(statement, members, nets, commitment, forged, proof);
        bytes memory other = sign(operator, nv.netproofMessage(statementHash, commitment + 1));
        vm.expectRevert(NettingVerifier.BadOperatorSignature.selector);
        nv.prove(statement, members, nets, commitment, other, proof);
    }

    function test_refusesAnotherScope() public {
        NettingVerifier other = new NettingVerifier(CHAIN, "setoff-2", operator, imageId);
        bytes memory sig = opSig();
        vm.expectRevert(NettingVerifier.WrongScope.selector);
        other.prove(statement, members, nets, commitment, sig, proof);
    }

    function test_refusesARotatedOperatorKey() public {
        bytes memory sig = opSig();
        // the operator registers a different key after deployment
        bytes memory pk = pubkeyOf(mallory);
        (bool ok,) = KEY_STATUS.call(abi.encodeWithSignature("setKey(address,bytes,uint8,bool)", operator, pk, uint8(1), true));
        assertTrue(ok);
        vm.expectRevert(NettingVerifier.KeyChanged.selector);
        nv.prove(statement, members, nets, commitment, sig, proof);
    }

    // ------------------------------------------------------------ the court consumes the proof

    function test_gateLocksAndClaimsOnlyProvenStatements() public {
        NettingGate gate = new NettingGate(IClearingCourt(address(court)), INettingVerifier(address(nv)));
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        address debtor = st.payments[0].debtor;
        bytes memory opStatementSig = sign(operator, statement);
        bytes memory cosig = sign(debtor, SetoffCodec.cosignMessage(address(court), statementHash));
        vm.expectRevert(abi.encodeWithSelector(NettingGate.NettingNotProven.selector, statementHash));
        gate.lock(statement, opStatementSig, cosig, 0);
        nv.prove(statement, members, nets, commitment, opSig(), proof);
        uint64 until = gate.lock(statement, opStatementSig, cosig, 0);
        assertEq(until, st.settleBy + CLAIM_WINDOW);
        vm.warp(st.settleBy + 1);
        bytes32 claimId = gate.claim(statement, opStatementSig, cosig, 0);
        assertEq(claimId, court.claimIdOf(statementHash, 0));
        assertEq(uint8(court.getClaim(claimId).status), uint8(ClearingCourt.ClaimStatus.Open));
    }

    /// Court v6 reads this verifier itself: the TypeScript proof, verified here, is what opens lock and claim.
    function test_courtV6RequiresTheVerifiedProof() public {
        ClearingCourt c6 = new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, INettingVerifier(address(nv)));
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        address debtor = st.payments[0].debtor;
        bytes memory opStatementSig = sign(operator, statement);
        bytes memory cosig = sign(debtor, SetoffCodec.cosignMessage(address(c6), statementHash));
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NettingNotProven.selector, statementHash));
        c6.lock(statement, opStatementSig, cosig, 0);
        nv.prove(statement, members, nets, commitment, opSig(), proof);
        uint256 g = gasleft();
        uint64 until = c6.lock(statement, opStatementSig, cosig, 0);
        emit log_named_uint("court v6 lock() gas (proven)", g - gasleft());
        assertEq(until, st.settleBy + CLAIM_WINDOW);
        vm.warp(st.settleBy + 1);
        bytes32 claimId = c6.claim(statement, opStatementSig, cosig, 0);
        assertEq(uint8(c6.getClaim(claimId).status), uint8(ClearingCourt.ClaimStatus.Open));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {NettingVerifierV4} from "../src/NettingVerifierV4.sol";
import {NettingStarkV4} from "../src/NettingStarkV4.sol";
import {ProofProbeV4, IStagedNettingVerifierV4} from "../src/ProofProbeV4.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {INettingVerifierV2} from "../src/INettingVerifier.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// NettingVerifierV4 and court v9 (docs/PROTOCOL.md §3.5, §3.13) on the TypeScript prover's PARAMS_V4 vectors (salted
/// leaves, distinct queries, the seed bound to the verifier at VERIFIER on chain 31337, where setUp places it):
/// test/vectors/stark-v4.json at full capacity (8 trading members, 64 obligations, C over 64 slots),
/// stark-v4-small.json (v2's vector epoch: 3 members, 8 obligations, C over 16 slots = stark-v2.json's C),
/// stark-relabel-v4.json (audit H-1) and stark-malicious-v4.json (a malicious prover, 20 obligations). Every listed
/// member's cosign3 is required, the operator's statement signature, the plan and the STARK; court v9 checks the
/// debtor's cosign3 from the verifier's record.
contract NettingVerifierV4Test is Base {
    /// core/scripts/stark-vectors.ts VECTOR_VERIFIER
    address internal constant VERIFIER = 0x7e57000000000000000000000000000000000004;
    address internal constant COURT_AT = 0x7E57000000000000000000000000000000000009;
    NettingVerifierV4 internal nv;
    ClearingCourt internal c9;
    bytes internal statement;
    bytes32 internal statementHash;
    address[8] internal members;
    int256[8] internal nets;
    uint256 internal count;
    uint256 internal commitment;
    uint256[] internal proof;
    bytes32 internal imageId;

    struct Vec {
        bytes statement;
        bytes32 statementHash;
        address[8] members;
        int256[8] nets;
        uint256 commitment;
        uint256 count;
        uint256[] proof;
    }

    function load(string memory file) internal view returns (Vec memory v) {
        string memory json = vm.readFile(file);
        v.statement = vm.parseJsonBytes(json, ".statement");
        v.statementHash = vm.parseJsonBytes32(json, ".statementHash");
        address[] memory ms = vm.parseJsonAddressArray(json, ".members");
        int256[] memory ns = vm.parseJsonIntArray(json, ".nets");
        assertEq(ms.length, 8);
        for (uint256 i = 0; i < 8; i++) {
            v.members[i] = ms[i];
            v.nets[i] = ns[i];
        }
        v.commitment = vm.parseJsonUint(json, ".commitment");
        v.count = vm.parseJsonUint(json, ".count");
        v.proof = vm.parseJsonUintArray(json, ".proof");
    }

    function setUp() public override {
        super.setUp();
        string[5] memory more = ["dave", "erin", "frank", "grace", "heidi"];
        for (uint256 i = 0; i < 5; i++) register(makeAddr(more[i]));
        imageId = vm.parseJsonBytes32(vm.readFile("test/vectors/stark-v4.json"), ".imageId");
        Vec memory v = load("test/vectors/stark-v4.json");
        statement = v.statement;
        statementHash = v.statementHash;
        members = v.members;
        nets = v.nets;
        count = v.count;
        commitment = v.commitment;
        proof = v.proof;
        // The vectors are bound to VERIFIER on chain 31337: the verifier is placed there, naming the court placed at
        // COURT_AT (both by address, so nothing depends on this contract's nonce or on how deployCodeTo deploys).
        assertEq(block.chainid, 31337);
        deployCodeTo("NettingVerifierV4.sol:NettingVerifierV4", abi.encode(CHAIN, ROLLUP, operator, imageId, COURT_AT), VERIFIER);
        nv = NettingVerifierV4(VERIFIER);
        deployCodeTo(
            "ClearingCourt.sol:ClearingCourt",
            abi.encode(CHAIN, ROLLUP, operator, watchtowerSet(), uint8(2), DISPUTE, DELAY, CLAIM_WINDOW, uint64(0), address(nv)),
            COURT_AT
        );
        c9 = ClearingCourt(payable(COURT_AT));
        assertEq(nv.court(), address(c9));
        assertEq(address(c9.nettingVerifier()), address(nv));
        vm.deal(address(this), 1_000 ether);
        for (uint256 i = 0; i < 8; i++) c9.depositMargin{value: 10 ether}(members[i]);
    }

    // ------------------------------------------------------------ helpers

    function opSig() internal view returns (bytes memory) {
        return sign(operator, statement);
    }

    function sigsFor(bytes32 h, uint256 c, address[8] memory ms) internal view returns (bytes[8] memory s) {
        bytes memory m = nv.cosignMessage(h, c, ms);
        for (uint256 i = 0; i < 8; i++) if (ms[i] != address(0)) s[i] = sign(ms[i], m);
    }

    function sigs() internal view returns (bytes[8] memory) {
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

    // ------------------------------------------------------------ parameters, capacity and the honest proof

    function test_parametersAndVectorShape() public view {
        assertEq(NettingStarkV4.QUERIES, 120);
        assertEq(NettingStarkV4.GRINDING_BITS, 26);
        assertEq(NettingStarkV4.PROOF_WORDS, 165 + 120 * 224);
        assertEq(proof.length, NettingStarkV4.PROOF_WORDS);
        assertEq(sha256(statement), statementHash);
        assertEq(nv.MEMBERS(), 8);
        assertEq(nv.SLOTS(), 64);
        assertEq(nv.VERSION(), 4);
    }

    /// The full vector is the capacity edge: all 8 member slots listed and all 64 obligation slots active.
    function test_verifiesAProofAtFullCapacity() public {
        assertEq(count, 64);
        for (uint256 i = 0; i < 8; i++) assertTrue(members[i] != address(0));
        uint256[] memory pr = proof; // out of storage first, so the figure is the verification's
        int256[8] memory n = nets;
        address[8] memory m = members;
        uint256 g = gasleft();
        assertTrue(nv.verifyStark(statementHash, commitment, count, n, m, pr));
        emit log_named_uint("STARK v4 verification gas (8 members, 64 obligations)", g - gasleft());
    }

    /// Past capacity: a 65th obligation is no count this AIR proves (and a v2-sized proof is no v4 proof).
    function test_refusesPastCapacityAndOtherShapes() public view {
        assertFalse(nv.verifyStark(statementHash, commitment, 65, nets, members, proof), "count 65");
        assertFalse(nv.verifyStark(statementHash, commitment, 63, nets, members, proof), "count 63");
        uint256[] memory pr2 = vm.parseJsonUintArray(vm.readFile("test/vectors/stark-v2.json"), ".proof");
        assertFalse(stark(pr2), "a v2 proof");
    }

    /// Two-length commitment: an epoch of at most 16 obligations and 4 members (v2's vector epoch) proves under v3 with
    /// exactly v2's C, the 16-slot commitment the RISC Zero guest of §3.12 computes; the same proof does not verify
    /// for a count over 16 (the commitment row and the empty-tail rule change with it).
    function test_smallEpochKeepsTheV2Commitment() public {
        Vec memory s = load("test/vectors/stark-v4-small.json");
        uint256 c2 = vm.parseJsonUint(vm.readFile("test/vectors/stark-v2.json"), ".commitment");
        assertEq(s.commitment, c2, "v3 C = v2 C for a v2-sized epoch");
        assertEq(s.count, 8);
        uint256 g = gasleft(); // (s lives in memory: the figure is the verification's)
        assertTrue(nv.verifyStark(s.statementHash, s.commitment, s.count, s.nets, s.members, s.proof));
        emit log_named_uint("STARK v4 verification gas (3 members, 8 obligations)", g - gasleft());
        assertFalse(nv.verifyStark(s.statementHash, s.commitment, 17, s.nets, s.members, s.proof), "count 17");
        bytes[8] memory sg = sigsFor(s.statementHash, s.commitment, s.members);
        nv.prove(s.statement, s.members, s.nets, s.commitment, sign(operator, s.statement), sg, s.proof);
        (bool ok,,,,) = nv.proven(s.statementHash);
        assertTrue(ok);
    }

    function test_proveNeedsEveryMemberAndRecords() public {
        bytes[8] memory s = sigs();
        bytes memory op = opSig();
        uint256 g = gasleft();
        bytes32 h = nv.prove(statement, members, nets, commitment, op, s, proof);
        emit log_named_uint("v4 prove() gas (calldata proof, 8 members)", g - gasleft());
        assertEq(h, statementHash);
        (bool ok, uint256 c, uint64 epoch, uint32 n,) = nv.proven(h);
        assertTrue(ok);
        assertEq(c, commitment);
        assertEq(epoch, 97);
        assertEq(n, 64);
        (address[8] memory ms, bytes32 mnh,,) = nv.provenDetail(h);
        assertEq(ms[7], members[7]);
        assertEq(mnh, keccak256(abi.encode(members, nets)));
        assertEq(nv.cosignMessageOf(h), nv.cosignMessage(h, commitment, members));
        assertEq(nv.cosignMessageOf(h).length, 293);
        assertEq(nv.keyHashOf(members[6]), keccak256(pubkeyOf(members[6])));
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.AlreadyProven.selector, h));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    /// The on-chain path: the proof staged as data contracts (two per transaction, as the ops script does), then proven;
    /// proveStaged's calldata with eight ML-DSA-87 co-signatures stays under the public RPC's ~64 KB.
    function test_proveStagedFromDataContracts() public {
        bytes32 id = statementHash;
        uint256 g = gasleft();
        stageAll(id, proof, 1534);
        emit log_named_uint("staging gas, whole v4 proof", g - gasleft());
        assertEq(nv.stagedLength(address(this), id), proof.length);
        assertEq(nv.stagedChunks(address(this), id).length, 36); // ceil(27045 / 767)
        uint256[] memory back = nv.stagedProof(address(this), id);
        assertEq(keccak256(abi.encode(back)), keccak256(abi.encode(proof)));
        bytes[8] memory s = sigs();
        bytes memory op = opSig();
        bytes memory cd = abi.encodeCall(NettingVerifierV4.proveStaged, (statement, members, nets, commitment, op, s, id));
        emit log_named_uint("v4 proveStaged calldata bytes (8 co-signatures)", cd.length);
        assertLt(cd.length, 60_000);
        g = gasleft();
        nv.proveStaged(statement, members, nets, commitment, op, s, id);
        uint256 used = g - gasleft();
        emit log_named_uint("v4 proveStaged() gas (8 members, 64 obligations)", used);
        assertLt(used, 30_000_000);
        (,, address up, bytes32 sid) = nv.provenDetail(statementHash);
        assertEq(up, address(this));
        assertEq(sid, id);
        uint256[] memory one = new uint256[](1);
        vm.expectRevert(NettingVerifierV4.StagedFull.selector);
        nv.stage(id, one);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.AlreadyProven.selector, id));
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
        bytes[8] memory s = sigs();
        bytes memory op = opSig();
        vm.expectRevert(NettingVerifierV4.InvalidProof.selector); // the caller's own slot is empty
        nv.proveStaged(statement, members, nets, commitment, op, s, statementHash);
    }

    // ------------------------------------------------------------ the members' co-signatures

    function test_refusesAMissingMemberSignature() public {
        bytes[8] memory s = sigs();
        s[7] = "";
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.MissingMemberSignature.selector, members[7]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesAForgedMemberSignature() public {
        bytes[8] memory s = sigs();
        s[5] = sign(mallory, nv.cosignMessage(statementHash, commitment, members));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.BadMemberSignature.selector, members[5]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesAMemberSignatureOverAnotherCommitment() public {
        bytes[8] memory s = sigs();
        s[0] = sign(members[0], nv.cosignMessage(statementHash, commitment + 1, members));
        bytes memory op = opSig();
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.BadMemberSignature.selector, members[0]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesAMemberSignatureForAnotherImageOrCourt() public {
        bytes[8] memory s = sigs();
        bytes memory op = opSig();
        s[0] = sign(members[0], SetoffCodec.cosign3Message(address(c9), statementHash, commitment, members, bytes32(uint256(imageId) ^ 1)));
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.BadMemberSignature.selector, members[0]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
        s[0] = sign(members[0], SetoffCodec.cosign3Message(address(court), statementHash, commitment, members, imageId));
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.BadMemberSignature.selector, members[0]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    /// Neither the v4 co-signature nor a cosign2 (court v7's form, four slots) is a cosign3.
    function test_refusesTheEarlierCosignatureForms() public {
        bytes[8] memory s = sigs();
        bytes memory op = opSig();
        s[1] = sign(members[1], SetoffCodec.cosignMessage(address(c9), statementHash));
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.BadMemberSignature.selector, members[1]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
        address[4] memory first4 = [members[0], members[1], members[2], members[3]];
        s[1] = sign(members[1], SetoffCodec.cosign2Message(address(c9), statementHash, commitment, first4, imageId));
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.BadMemberSignature.selector, members[1]));
        nv.prove(statement, members, nets, commitment, op, s, proof);
    }

    function test_refusesASignatureInAnUnusedSlot() public {
        Vec memory v = load("test/vectors/stark-v4-small.json");
        bytes[8] memory s = sigsFor(v.statementHash, v.commitment, v.members);
        s[6] = sign(mallory, nv.cosignMessage(v.statementHash, v.commitment, v.members));
        bytes memory op = sign(operator, v.statement);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.UnexpectedSignature.selector, 6));
        nv.prove(v.statement, v.members, v.nets, v.commitment, op, s, v.proof);
    }

    function test_refusesARotatedMemberKey() public {
        nv.prove(statement, members, nets, commitment, opSig(), sigs(), proof); // pins the members' keys
        (bool ok,) = KEY_STATUS.call(abi.encodeWithSignature("setKey(address,bytes,uint8,bool)", members[4], pubkeyOf(mallory), uint8(1), true));
        assertTrue(ok);
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        st.epoch = 100;
        bytes memory s2 = SetoffCodec.encodeStatement(st);
        bytes[8] memory s = sigsFor(sha256(s2), commitment, members);
        bytes memory op = sign(operator, s2);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.KeyChanged.selector, members[4]));
        nv.prove(s2, members, nets, commitment, op, s, proof);
    }

    function test_needsTheOperatorsStatementSignature() public {
        bytes[8] memory s = sigs();
        bytes memory forged = sign(mallory, statement);
        vm.expectRevert(NettingVerifierV4.BadOperatorSignature.selector);
        nv.prove(statement, members, nets, commitment, forged, s, proof);
        bytes memory netproof = sign(operator, nv.netproofMessage(statementHash, commitment)); // not the statement
        vm.expectRevert(NettingVerifierV4.BadOperatorSignature.selector);
        nv.prove(statement, members, nets, commitment, netproof, s, proof);
    }

    function test_refusesAPlanOrMembersThatDoNotMatch() public {
        bytes[8] memory s = sigs();
        bytes memory op = opSig();
        int256[8] memory n2 = nets;
        n2[0] += 1;
        n2[1] -= 1;
        vm.expectRevert(NettingVerifierV4.PlanMismatch.selector);
        nv.prove(statement, members, n2, commitment, op, s, proof);
        address[8] memory dup = members;
        dup[7] = dup[0];
        vm.expectRevert(NettingVerifierV4.BadMembers.selector);
        nv.prove(statement, dup, nets, commitment, op, s, proof);
    }

    // ------------------------------------------------------------ audit H-1: relabelled members

    /// test/vectors/stark-relabel-v4.json: the full vector's obligations, salt and C, slots 0 and 1 relabelled, a
    /// statement whose plan is the netting under the relabelling. The STARK alone accepts it; NettingVerifierV4 refuses
    /// it because every member co-signed the opening's order.
    function test_refusesRelabelledMembersEvenWithAValidStark() public {
        Vec memory r = load("test/vectors/stark-relabel-v4.json");
        assertEq(r.commitment, commitment, "same C");
        assertTrue(nv.verifyStark(r.statementHash, r.commitment, r.count, r.nets, r.members, r.proof), "the STARK alone accepts the relabelling");
        bytes[8] memory s = sigsFor(r.statementHash, r.commitment, members);
        (s[0], s[1]) = (s[1], s[0]);
        bytes memory op = sign(operator, r.statement);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV4.BadMemberSignature.selector, r.members[0]));
        nv.prove(r.statement, r.members, r.nets, r.commitment, op, s, r.proof);
    }

    // ------------------------------------------------------------ a malicious prover, on the v4 parameters

    /// Everyone signs (operator and all members, colluding), the plan matches the forged nets: only the STARK stands in
    /// the way, and it refuses (InvalidProof).
    function test_rejectsAMaliciousProverEvenWhenEveryoneSigned() public {
        Vec memory m = load("test/vectors/stark-malicious-v4.json");
        assertEq(m.proof.length, NettingStarkV4.PROOF_WORDS);
        assertEq(m.count, 20);
        assertFalse(nv.verifyStark(m.statementHash, m.commitment, m.count, m.nets, m.members, m.proof));
        bytes[8] memory s = sigsFor(m.statementHash, m.commitment, m.members);
        bytes memory op = sign(operator, m.statement);
        vm.expectRevert(NettingVerifierV4.InvalidProof.selector);
        nv.prove(m.statement, m.members, m.nets, m.commitment, op, s, m.proof);
    }

    /// The same through ProofProbeV4, as on chain: the refusal is recorded as InvalidProof in a successful transaction.
    function test_probeRecordsInvalidProofForTheMaliciousProver() public {
        Vec memory m = load("test/vectors/stark-malicious-v4.json");
        ProofProbeV4 pp = new ProofProbeV4(IStagedNettingVerifierV4(address(nv)));
        for (uint256 i = 0; i < m.proof.length; i += 1534) {
            uint256 end = i + 1534 > m.proof.length ? m.proof.length : i + 1534;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = m.proof[j];
            pp.stage(bytes32("bad"), part);
        }
        assertEq(pp.stagedLength(address(this), bytes32("bad")), m.proof.length);
        bytes[8] memory s = sigsFor(m.statementHash, m.commitment, m.members);
        bytes memory op = sign(operator, m.statement);
        vm.expectEmit(true, true, false, false, address(pp));
        emit ProofProbeV4.ProveRefused(bytes32("bad"), NettingVerifierV4.InvalidProof.selector, "", 0);
        (bool ok, bytes4 sel) = pp.probe{gas: 29_000_000}(m.statement, m.members, m.nets, m.commitment, op, s, bytes32("bad"));
        assertFalse(ok);
        assertEq(sel, NettingVerifierV4.InvalidProof.selector);
        (bool proven,,,,) = nv.proven(m.statementHash);
        assertFalse(proven);
    }

    function test_probeRefusesTooLittleGas() public {
        Vec memory m = load("test/vectors/stark-malicious-v4.json");
        ProofProbeV4 pp = new ProofProbeV4(IStagedNettingVerifierV4(address(nv)));
        bytes[8] memory s;
        vm.expectRevert();
        pp.probe{gas: 5_000_000}(m.statement, m.members, m.nets, m.commitment, "", s, bytes32("bad"));
    }

    // ------------------------------------------------------------ tampered proofs

    function test_rejectsEachTamperedRegion() public view {
        uint256 q = NettingStarkV4.Q0;
        // q: the first query's trace salt, q + 78 its (H, R) salt (salted leaves: a changed salt breaks the path)
        uint256[18] memory spots = [
            uint256(0), 1, 5, 10, NettingStarkV4.OOD + 3, NettingStarkV4.OOD + 100, NettingStarkV4.OOD + 120, NettingStarkV4.REM + 7,
            NettingStarkV4.NONCE, q, q + 12, q + 60, q + 70, q + 78, q + 79, q + 90, q + 100, NettingStarkV4.PROOF_WORDS - 1
        ];
        // one copy out of storage, flipped and restored in memory (27,045 words: reading it from storage per spot would
        // pass the test's gas limit)
        uint256[] memory pr = proof;
        int256[8] memory n = nets;
        address[8] memory m = members;
        for (uint256 i = 0; i < spots.length; i++) {
            pr[spots[i]] ^= 1;
            assertFalse(nv.verifyStark(statementHash, commitment, count, n, m, pr), "tampered word accepted");
            pr[spots[i]] ^= 1;
        }
    }

    function test_rejectsWrongPublicInputs() public view {
        int256[8] memory n2 = nets;
        n2[6] += 1;
        n2[7] -= 1;
        assertFalse(nv.verifyStark(statementHash, commitment, count, n2, members, proof), "nets");
        assertFalse(nv.verifyStark(statementHash, commitment + 1, count, nets, members, proof), "commitment");
        assertFalse(nv.verifyStark(statementHash, commitment, count + NettingStarkV4.P, nets, members, proof), "count + p");
        assertFalse(nv.verifyStark(bytes32(uint256(statementHash) ^ 1), commitment, count, nets, members, proof), "statement");
        address[8] memory m2 = members;
        (m2[6], m2[7]) = (m2[7], m2[6]);
        assertFalse(nv.verifyStark(statementHash, commitment, count, nets, m2, proof), "members");
        int256[8] memory n3 = nets;
        n3[3] = type(int256).min; // out of range: refused, no revert (audit I-4)
        assertFalse(nv.verifyStark(statementHash, commitment, count, n3, members, proof), "int256.min");
    }

    function testFuzz_rejectsAnyChangedWord(uint256 i, uint256 delta) public view {
        i = bound(i, 0, NettingStarkV4.PROOF_WORDS - 1);
        vm.assume(delta != 0);
        assertFalse(stark(tampered(i, delta)));
    }

    // ------------------------------------------------------------ court v9

    function test_courtV9LocksAndClaimsOnlyWithTheProofAndTheDebtorsCosign3() public {
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        address debtor = st.payments[0].debtor;
        bytes memory op = opSig();
        bytes memory cosig = sign(debtor, nv.cosignMessage(statementHash, commitment, members));
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.NettingNotProven.selector, statementHash));
        c9.lock(statement, op, cosig, 0);
        nv.prove(statement, members, nets, commitment, op, sigs(), proof);
        // the v4 co-signature naming this very court, and a cosign2, are refused by v8
        bytes memory legacy = sign(debtor, SetoffCodec.cosignMessage(address(c9), statementHash));
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        c9.lock(statement, op, legacy, 0);
        address[4] memory first4 = [members[0], members[1], members[2], members[3]];
        bytes memory c2 = sign(debtor, SetoffCodec.cosign2Message(address(c9), statementHash, commitment, first4, imageId));
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        c9.lock(statement, op, c2, 0);
        // a cosign3 over a relabelled order is refused too
        address[8] memory swapped = members;
        (swapped[0], swapped[1]) = (swapped[1], swapped[0]);
        bytes memory relabelled = sign(debtor, nv.cosignMessage(statementHash, commitment, swapped));
        vm.expectRevert(ClearingCourt.BadCosignature.selector);
        c9.lock(statement, op, relabelled, 0);
        uint256 g = gasleft();
        uint64 until = c9.lock(statement, op, cosig, 0);
        emit log_named_uint("court v9 lock() gas (proven)", g - gasleft());
        assertEq(until, st.settleBy + CLAIM_WINDOW);
        vm.warp(st.settleBy + 1);
        bytes32 claimId = c9.claim(statement, op, cosig, 0);
        assertEq(uint8(c9.getClaim(claimId).status), uint8(ClearingCourt.ClaimStatus.Open));
    }

    function test_courtV9ChecksItsVerifier() public {
        assertEq(address(c9.nettingVerifier()), address(nv));
        assertEq(c9.imageId(), imageId);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourt.VerifierNamesAnotherCourt.selector, address(c9)));
        new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, INettingVerifierV2(address(nv)));
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        NettingVerifierV4 other = new NettingVerifierV4(CHAIN, ROLLUP, mallory, imageId, next);
        vm.expectRevert(ClearingCourt.VerifierConfigMismatch.selector);
        new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, INettingVerifierV2(address(other)));
    }

    /// The cosign3 bytes: tag, court, H(statement), C, eight 20-byte slots, image: 293 bytes, distinct from cosign2's 213.
    function test_cosign3Bytes() public view {
        bytes memory m = nv.cosignMessage(statementHash, commitment, members);
        assertEq(m.length, 17 + 20 + 32 + 32 + 160 + 32);
        bytes memory expected = abi.encodePacked("SETOFF/v1/cosign3", address(c9), statementHash, commitment);
        for (uint256 i = 0; i < 8; i++) expected = abi.encodePacked(expected, members[i]);
        assertEq(m, abi.encodePacked(expected, imageId));
    }

    // ------------------------------------------------------------ v4: the deployment in the seed, distinct queries

    /// (c) The same proof, statement and signatures are refused by a verifier with the same configuration at another
    /// address, and by this one on another chain: the seed binds block.chainid and address(this).
    function test_aProofIsForOneDeploymentOnly() public {
        uint256[] memory pr = proof;
        int256[8] memory n = nets;
        address[8] memory m = members;
        assertTrue(nv.verifyStark(statementHash, commitment, count, n, m, pr));
        NettingVerifierV4 twin = new NettingVerifierV4(CHAIN, ROLLUP, operator, imageId, address(c9));
        assertFalse(twin.verifyStark(statementHash, commitment, count, n, m, pr), "another address");
        vm.chainId(9800);
        assertFalse(nv.verifyStark(statementHash, commitment, count, n, m, pr), "another chain");
    }

    /// (b) The query positions the verifier derives are distinct: the proof's 120 queries open 120 distinct trace leaves
    /// (their salts differ: each leaf has its own random salt).
    function test_queriesOpenDistinctLeaves() public view {
        for (uint256 a = 0; a < NettingStarkV4.QUERIES; a++) {
            for (uint256 b = 0; b < a; b++) {
                assertTrue(proof[NettingStarkV4.Q0 + a * NettingStarkV4.Q_STRIDE] != proof[NettingStarkV4.Q0 + b * NettingStarkV4.Q_STRIDE]);
            }
        }
    }
}

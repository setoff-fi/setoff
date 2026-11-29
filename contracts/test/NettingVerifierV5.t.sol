// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base, MockKeyStatus} from "./Base.sol";
import {NettingVerifierV5} from "../src/NettingVerifierV5.sol";
import {DebtorSignatures, IMemberKeysWrite} from "../src/DebtorSignatures.sol";
import {NettingStarkV5} from "../src/NettingStarkV5.sol";
import {ClearingCourtV10} from "../src/ClearingCourtV10.sol";
import {MemberKeys} from "../src/MemberKeys.sol";
import {RevertProbe} from "../src/RevertProbe.sol";
import {NettingStarkV5Harness} from "./NettingStarkV5Harness.sol";
import {Pqc} from "../src/Pqc.sol";

/// NettingVerifierV5 and court v10 (docs/PROTOCOL.md §3.2, §3.13, §3.14) on the TypeScript prover's PARAMS_V5 vectors
/// (core/scripts/stark-vectors.ts --v5, bound to VERIFIER on chain 31337): every obligation slot's leaf and debtor are
/// public inputs of the STARK, and the proof is accepted only when every debtor's ML-DSA-87 signature over its slot's
/// leaf was attested under the key MemberKeys assigns it for the epoch. Keys of the operator, members and debtors come
/// from MemberKeys, so a rotation recorded there is enforced by the verifier and the court.
contract NettingVerifierV5Test is Base {
    address internal constant VERIFIER = 0x7e57000000000000000000000000000000000005;
    address internal constant COURT_AT = 0x7e5700000000000000000000000000000000000a;
    NettingVerifierV5 internal nv;
    DebtorSignatures internal ds;
    ClearingCourtV10 internal c10;
    MemberKeys internal mk;
    RevertProbe internal probeC;

    struct Vec {
        bytes statement;
        bytes32 statementHash;
        address[8] members;
        int256[8] nets;
        uint256 commitment;
        uint256 count;
        uint64 epoch;
        uint256[] proof;
        NettingVerifierV5.Slots slots;
    }

    Vec internal v;
    bytes32 internal imageId;

    function load(string memory file) internal view returns (Vec memory x) {
        string memory json = vm.readFile(file);
        x.statement = vm.parseJsonBytes(json, ".statement");
        x.statementHash = vm.parseJsonBytes32(json, ".statementHash");
        address[] memory ms = vm.parseJsonAddressArray(json, ".members");
        int256[] memory ns = vm.parseJsonIntArray(json, ".nets");
        for (uint256 i = 0; i < 8; i++) {
            x.members[i] = ms[i];
            x.nets[i] = ns[i];
        }
        x.commitment = vm.parseJsonUint(json, ".commitment");
        x.count = vm.parseJsonUint(json, ".count");
        x.epoch = uint64(vm.parseJsonUint(json, ".epoch"));
        x.proof = vm.parseJsonUintArray(json, ".proof");
        uint256[] memory lv = vm.parseJsonUintArray(json, ".leaves");
        uint256[] memory db = vm.parseJsonUintArray(json, ".debtors");
        for (uint256 i = 0; i < 64; i++) {
            x.slots.leaves[i] = lv[i];
            x.slots.debtors[i] = db[i];
        }
    }

    function setUp() public override {
        super.setUp();
        string[5] memory more = ["dave", "erin", "frank", "grace", "heidi"];
        for (uint256 i = 0; i < 5; i++) register(makeAddr(more[i]));
        imageId = vm.parseJsonBytes32(vm.readFile("test/vectors/stark-v5.json"), ".imageId");
        v = load("test/vectors/stark-v5.json");
        mk = new MemberKeys();
        assertEq(block.chainid, 31337);
        ds = new DebtorSignatures(CHAIN, ROLLUP, COURT_AT, IMemberKeysWrite(address(mk)));
        deployCodeTo("NettingVerifierV5.sol:NettingVerifierV5", abi.encode(CHAIN, ROLLUP, operator, imageId, COURT_AT, address(ds)), VERIFIER);
        nv = NettingVerifierV5(VERIFIER);
        deployCodeTo(
            "ClearingCourtV10.sol:ClearingCourtV10",
            abi.encode(CHAIN, ROLLUP, operator, watchtowerSet(), uint8(2), DISPUTE, DELAY, CLAIM_WINDOW, uint64(0), address(nv), address(mk)),
            COURT_AT
        );
        c10 = ClearingCourtV10(payable(COURT_AT));
        probeC = new RevertProbe();
        vm.deal(address(this), 1_000 ether);
        for (uint256 i = 0; i < 8; i++) c10.depositMargin{value: 10 ether}(v.members[i]);
    }

    // ------------------------------------------------------------ helpers

    function keyGen(address who, uint256 g) internal pure returns (bytes memory pk) {
        if (g == 0) return pubkeyOf(who);
        pk = new bytes(Pqc.PUBLIC_KEY_LENGTH);
        bytes32 seed = keccak256(abi.encodePacked("pk", who, g));
        for (uint256 i = 0; i < 32; i++) pk[i] = seed[i];
    }

    function signWith(bytes memory pk, bytes memory message) internal pure returns (bytes memory sig) {
        sig = new bytes(Pqc.SIGNATURE_LENGTH);
        bytes32 tag = keccak256(abi.encodePacked(pk, message));
        for (uint256 i = 0; i < 32; i++) sig[i] = tag[i];
    }

    function debtorOf(Vec memory x, uint256 i) internal pure returns (address) {
        return x.members[x.slots.debtors[i] - 1];
    }

    /// Every active slot's debtor signs its leaf (keys: generation 0 unless `rotated` names one with generation 1).
    function attestAll(Vec memory x, address rotated) internal {
        uint256 n = x.count;
        address[] memory dbs = new address[](n);
        uint256[] memory ls = new uint256[](n);
        bytes[] memory ss = new bytes[](n);
        uint256 k;
        for (uint256 i = 0; i < 64; i++) {
            if (x.slots.debtors[i] == 0) continue;
            dbs[k] = debtorOf(x, i);
            ls[k] = x.slots.leaves[i];
            ss[k] = signWith(keyGen(dbs[k], dbs[k] == rotated ? 1 : 0), ds.leafMessage(x.epoch, ls[k]));
            k++;
        }
        ds.attestLeaves(x.epoch, dbs, ls, ss);
    }

    function cosigs(Vec memory x, address rotated) internal view returns (bytes[8] memory s) {
        bytes memory m = nv.cosignMessage(x.statementHash, x.commitment, x.members);
        for (uint256 i = 0; i < 8; i++) if (x.members[i] != address(0)) s[i] = signWith(keyGen(x.members[i], x.members[i] == rotated ? 1 : 0), m);
    }

    function stageV(Vec memory x) internal returns (bytes32 id) {
        id = x.statementHash;
        if (nv.stagedLength(address(this), id) == x.proof.length) return id;
        for (uint256 i = 0; i < x.proof.length; i += 7670) {
            uint256 end = i + 7670 > x.proof.length ? x.proof.length : i + 7670;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = x.proof[j];
            nv.stage(id, part);
        }
    }

    /// proveStaged with the operator's signature and the cosign3 of every member (generation 1 for `rotated`).
    function proveWith(Vec memory x, bytes[8] memory cs) internal returns (bytes32) {
        bytes32 id = stageV(x);
        return nv.proveStaged(x.statement, x.members, x.nets, x.commitment, sign(operator, x.statement), cs, x.slots, id);
    }

    function proveV(Vec memory x, address rotated) internal returns (bytes32) {
        return proveWith(x, cosigs(x, rotated));
    }

    /// Rotates `who` to key generation 1 on the (mock) registry and in MemberKeys for court v10, from `epoch`.
    function rotate(address who, uint64 epoch) internal {
        bytes memory k0 = keyGen(who, 0);
        bytes memory k1 = keyGen(who, 1);
        MockKeyStatus(KEY_STATUS).setKey(who, k1, 1, true);
        bytes memory msg_ = mk.rotateMessage(address(c10), who, keccak256(k0), keccak256(k1), epoch);
        mk.rotate(address(c10), who, k0, epoch, signWith(k0, msg_));
        vm.warp(block.timestamp + 60); // proofs come after the rotation was recorded
    }

    // ------------------------------------------------------------ shape

    function test_parametersAndVectorShape() public view {
        assertEq(NettingStarkV5.WIDTH, 78);
        assertEq(NettingStarkV5.PROOF_WORDS, 201 + 120 * 242);
        assertEq(v.proof.length, NettingStarkV5.PROOF_WORDS);
        assertEq(v.count, 64);
        assertEq(nv.VERSION(), 5);
        assertEq(address(nv.memberKeys()), address(mk));
        assertEq(address(nv.signatures()), address(ds));
        assertEq(address(c10.memberKeys()), address(mk));
        assertEq(ds.leafMessage(97, 5).length, 14 + 16 + 9 + 8 + 32);
    }

    function pubOf(Vec memory x, NettingVerifierV5.Slots memory s) internal pure returns (NettingStarkV5.Public memory) {
        return NettingStarkV5.Public(x.statementHash, x.commitment, x.count, x.nets, x.members, s.leaves, s.debtors);
    }

    /// The STARK alone, through a harness placed at the vectors' verifier address (V5 has no STARK-only entry point).
    function test_starkVerifiesWithItsLeavesOnly() public {
        deployCodeTo("NettingStarkV5Harness.sol:NettingStarkV5Harness", "", VERIFIER);
        NettingStarkV5Harness h = NettingStarkV5Harness(VERIFIER);
        uint256 g = gasleft();
        assertTrue(h.verify(pubOf(v, v.slots), v.proof));
        emit log_named_uint("STARK v5 verification gas (8 members, 64 obligations)", g - gasleft());
        NettingVerifierV5.Slots memory s = v.slots;
        s.leaves[3] = addmod(s.leaves[3], 1, NettingStarkV5.P);
        assertFalse(h.verify(pubOf(v, s), v.proof), "another leaf");
        s = v.slots;
        (s.debtors[3], s.debtors[4]) = (s.debtors[4], s.debtors[3]);
        assertFalse(h.verify(pubOf(v, s), v.proof), "debtors swapped");
        s = v.slots;
        (s.leaves[3], s.leaves[4]) = (s.leaves[4], s.leaves[3]);
        assertFalse(h.verify(pubOf(v, s), v.proof), "leaves swapped");
    }

    /// The STARK refuses an active slot claimed empty.
    function test_starkRefusesAnEmptiedSlot() public {
        deployCodeTo("NettingStarkV5Harness.sol:NettingStarkV5Harness", "", VERIFIER);
        NettingStarkV5Harness h = NettingStarkV5Harness(VERIFIER);
        NettingVerifierV5.Slots memory s = v.slots;
        s.leaves[63] = 0;
        s.debtors[63] = 0;
        assertFalse(h.verify(pubOf(v, s), v.proof), "an active slot claimed empty");
    }

    function test_starkSmallVector() public {
        deployCodeTo("NettingStarkV5Harness.sol:NettingStarkV5Harness", "", VERIFIER);
        NettingStarkV5Harness h = NettingStarkV5Harness(VERIFIER);
        Vec memory small = load("test/vectors/stark-v5-small.json");
        assertTrue(h.verify(pubOf(small, small.slots), small.proof), "the small vector");
    }

    /// A v4 proof (27,045 words) is no v5 proof.
    function test_starkRefusesAV4Proof() public {
        deployCodeTo("NettingStarkV5Harness.sol:NettingStarkV5Harness", "", VERIFIER);
        NettingStarkV5Harness h = NettingStarkV5Harness(VERIFIER);
        assertFalse(h.verify(pubOf(v, v.slots), vm.parseJsonUintArray(vm.readFile("test/vectors/stark-v4.json"), ".proof")), "a v4 proof");
    }

    // ------------------------------------------------------------ debtor signatures

    function test_honestEpochEveryDebtorSigned() public {
        uint256 g = gasleft();
        attestAll(v, address(0));
        emit log_named_uint("attestLeaves gas, 64 debtor signatures", g - gasleft());
        bytes32 h = proveV(v, address(0));
        (bool ok,, uint64 e, uint32 n,) = nv.proven(h);
        assertTrue(ok);
        assertEq(e, v.epoch);
        assertEq(n, 64);
        assertEq(mk.epochFloor(address(c10)), v.epoch, "the proven epoch is MemberKeys' floor");
        (,,,, bytes32 lh) = nv.provenDetail(h);
        assertEq(lh, keccak256(abi.encode(v.slots.leaves, v.slots.debtors)));
    }

    function test_smallEpoch() public {
        Vec memory s = load("test/vectors/stark-v5-small.json");
        for (uint256 i = 0; i < 8; i++) if (s.members[i] != address(0)) c10.depositMargin{value: 1 ether}(s.members[i]);
        assertEq(s.count, 8);
        attestAll(s, address(0));
        proveV(s, address(0));
        (bool ok,,,,) = nv.proven(s.statementHash);
        assertTrue(ok);
    }

    /// Every slot attested by its debtor but slot `skip`.
    function attestExcept(Vec memory x, uint256 skip) internal {
        uint256 n = x.count - 1;
        address[] memory dbs = new address[](n);
        uint256[] memory ls = new uint256[](n);
        bytes[] memory ss = new bytes[](n);
        uint256 k;
        for (uint256 i = 0; i < 64; i++) {
            if (i == skip || x.slots.debtors[i] == 0) continue;
            dbs[k] = debtorOf(x, i);
            ls[k] = x.slots.leaves[i];
            ss[k] = sign(dbs[k], ds.leafMessage(x.epoch, ls[k]));
            k++;
        }
        ds.attestLeaves(x.epoch, dbs, ls, ss);
    }

    function test_refusesAMissingDebtorSignature() public {
        attestExcept(v, 17);
        bytes[8] memory cs = cosigs(v, address(0));
        bytes memory op = sign(operator, v.statement);
        bytes32 id = stageV(v);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV5.MissingDebtorSignature.selector, 17, debtorOf(v, 17)));
        nv.proveStaged(v.statement, v.members, v.nets, v.commitment, op, cs, v.slots, id);
    }

    function test_refusesWrongDebtorKey() public {
        address d = debtorOf(v, 5);
        address other = v.members[(v.slots.debtors[5]) % 8]; // another member
        uint256 leaf = v.slots.leaves[5];
        // signed by another member's key, claimed as the debtor's: refused at attestation
        bytes memory forged = sign(other, ds.leafMessage(v.epoch, leaf));
        vm.expectRevert(abi.encodeWithSelector(DebtorSignatures.BadDebtorSignature.selector, d, leaf));
        ds.attestLeaves(v.epoch, one(d), single(leaf), sigList(forged));
        // the other member's valid signature of the leaf is recorded for the other member only: the slot's debtor is
        // proven by the STARK, so the proof still lacks the debtor's signature
        attestExcept(v, 5);
        Vec memory x = v;
        ds.attestLeaves(v.epoch, one(other), single(leaf), sigList(sign(other, ds.leafMessage(v.epoch, leaf))));
        bytes[8] memory cs = cosigs(x, address(0));
        bytes memory op = sign(operator, x.statement);
        bytes32 id = stageV(x);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV5.MissingDebtorSignature.selector, 5, d));
        nv.proveStaged(x.statement, x.members, x.nets, x.commitment, op, cs, x.slots, id);
    }

    function test_refusesASignatureOverAnotherLeaf() public {
        address d = debtorOf(v, 9);
        uint256 leaf = v.slots.leaves[9];
        bytes memory overOther = sign(d, ds.leafMessage(v.epoch, v.slots.leaves[10]));
        vm.expectRevert(abi.encodeWithSelector(DebtorSignatures.BadDebtorSignature.selector, d, leaf));
        ds.attestLeaves(v.epoch, one(d), single(leaf), sigList(overOther));
        // and over the right leaf for another epoch
        bytes memory otherEpoch = sign(d, ds.leafMessage(v.epoch + 1, leaf));
        vm.expectRevert(abi.encodeWithSelector(DebtorSignatures.BadDebtorSignature.selector, d, leaf));
        ds.attestLeaves(v.epoch, one(d), single(leaf), sigList(otherEpoch));
    }

    function test_refusesADuplicatedLeaf() public {
        attestAll(v, address(0));
        Vec memory x = v;
        x.slots.leaves[1] = x.slots.leaves[0];
        x.slots.debtors[1] = x.slots.debtors[0];
        bytes[8] memory cs = cosigs(x, address(0));
        bytes memory op = sign(operator, x.statement);
        bytes32 id = stageV(x);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV5.DuplicateLeaf.selector, 1));
        nv.proveStaged(x.statement, x.members, x.nets, x.commitment, op, cs, x.slots, id);
    }

    function test_refusesSlotsNotMatchingTheStark() public {
        attestAll(v, address(0));
        Vec memory x = v;
        // a leaf attested by its debtor but not the one the proof's trace holds: the STARK refuses
        uint256 fake = 12345;
        address d = debtorOf(x, 2);
        ds.attestLeaves(x.epoch, one(d), single(fake), sigList(sign(d, ds.leafMessage(x.epoch, fake))));
        x.slots.leaves[2] = fake;
        bytes[8] memory cs = cosigs(x, address(0));
        bytes memory op = sign(operator, x.statement);
        bytes32 id = stageV(x);
        vm.expectRevert(NettingVerifierV5.InvalidProof.selector);
        nv.proveStaged(x.statement, x.members, x.nets, x.commitment, op, cs, x.slots, id);
    }

    // ------------------------------------------------------------ rotation (MemberKeys)

    function test_rotatedKeyAcceptedOldKeyRefused() public {
        address d = debtorOf(v, 0);
        rotate(d, v.epoch);
        uint256 leaf = v.slots.leaves[0];
        // the old key no longer signs for this epoch
        bytes memory oldSig = signWith(keyGen(d, 0), ds.leafMessage(v.epoch, leaf));
        vm.expectRevert(abi.encodeWithSelector(DebtorSignatures.BadDebtorSignature.selector, d, leaf));
        ds.attestLeaves(v.epoch, one(d), single(leaf), sigList(oldSig));
        // its old cosign3 is refused too
        attestAll(v, d);
        bytes[8] memory old = cosigs(v, address(0));
        bytes memory op = sign(operator, v.statement);
        bytes32 id = stageV(v);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV5.BadMemberSignature.selector, d));
        nv.proveStaged(v.statement, v.members, v.nets, v.commitment, op, old, v.slots, id);
        // the new key's signatures prove the epoch
        proveV(v, d);
        (bool ok,,,,) = nv.proven(v.statementHash);
        assertTrue(ok);
    }

    function test_attestationUnderARotatedOutKeyIsStale() public {
        attestAll(v, address(0));
        address d = debtorOf(v, 0);
        rotate(d, v.epoch);
        bytes[8] memory cs = cosigs(v, d);
        bytes memory op = sign(operator, v.statement);
        bytes32 id = stageV(v);
        uint256 first;
        for (uint256 i = 0; i < 64; i++) {
            if (debtorOf(v, i) == d) {
                first = i;
                break;
            }
        }
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV5.DebtorKeyRotated.selector, first, d));
        nv.proveStaged(v.statement, v.members, v.nets, v.commitment, op, cs, v.slots, id);
    }

    // ------------------------------------------------------------ court v10

    function paymentDebtor() internal view returns (address) {
        // the first payment's debtor in the vector statement: the lowest address with a negative net
        address best;
        for (uint256 i = 0; i < 8; i++) {
            if (v.nets[i] < 0 && (best == address(0) || uint160(v.members[i]) < uint160(best))) best = v.members[i];
        }
        return best;
    }

    function test_courtRefusesBeforeTheProofWithAVisibleReason() public {
        address d = paymentDebtor();
        bytes memory cosig = sign(d, nv.cosignMessage(v.statementHash, v.commitment, v.members));
        bytes memory data = abi.encodeCall(ClearingCourtV10.lock, (v.statement, sign(operator, v.statement), cosig, 0));
        vm.recordLogs();
        (bool ok, bytes memory ret) = probeC.probe(address(c10), data, 1_000_000);
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(ClearingCourtV10.NettingNotProven.selector, v.statementHash));
        attestAll(v, address(0));
        proveV(v, address(0));
        c10.lock(v.statement, sign(operator, v.statement), cosig, 0);
    }

    function test_courtEnforcesRotation() public {
        attestAll(v, address(0));
        proveV(v, address(0));
        address d = paymentDebtor();
        bytes memory m = nv.cosignMessageOf(v.statementHash);
        // rotation from the next epoch: this epoch stays judged against the old key, which the registry no longer
        // returns, so the court reads it from the verifier's key store
        rotate(d, v.epoch + 1);
        bytes memory op = sign(operator, v.statement);
        bytes memory oldSig = signWith(keyGen(d, 0), m);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourtV10.KeyChanged.selector, d));
        c10.lock(v.statement, op, oldSig, 0);
        ds.rememberKey(keyGen(d, 0));
        vm.expectRevert(ClearingCourtV10.BadCosignature.selector);
        c10.lock(v.statement, op, signWith(keyGen(d, 1), m), 0);
        c10.lock(v.statement, op, oldSig, 0);
        // a withdrawal (no epoch) is judged against the rotated key
        bytes memory w = abi.encodePacked("x");
        w;
        assertEq(mk.keyHashFor(address(c10), d, type(uint64).max, 0), keccak256(keyGen(d, 1)));
    }

    function test_courtJudgesANewEpochWithTheRotatedKey() public {
        address d = paymentDebtor();
        rotate(d, v.epoch);
        attestAll(v, d);
        proveV(v, d);
        bytes memory m = nv.cosignMessageOf(v.statementHash);
        bytes memory op = sign(operator, v.statement);
        bytes32 id = stageV(v);
        vm.expectRevert(ClearingCourtV10.BadCosignature.selector);
        c10.lock(v.statement, op, signWith(keyGen(d, 0), m), 0);
        c10.lock(v.statement, op, signWith(keyGen(d, 1), m), 0);
    }

    // ------------------------------------------------------------ staging (the on-chain path)

    function test_proveStagedFromDataContracts() public {
        attestAll(v, address(0));
        bytes32 id = v.statementHash;
        uint256 g = gasleft();
        for (uint256 i = 0; i < v.proof.length; i += 1534) {
            uint256 end = i + 1534 > v.proof.length ? v.proof.length : i + 1534;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = v.proof[j];
            nv.stage(id, part);
        }
        emit log_named_uint("staging gas, whole v5 proof", g - gasleft());
        bytes[8] memory cs = cosigs(v, address(0));
        bytes memory op = sign(operator, v.statement);
        bytes memory cd = abi.encodeCall(NettingVerifierV5.proveStaged, (v.statement, v.members, v.nets, v.commitment, op, cs, v.slots, id));
        emit log_named_uint("v5 proveStaged calldata bytes", cd.length);
        assertLt(cd.length, 60_000);
        // a probe submitting the relayer's staged proof records the reason of a refusal (here: another statement)
        g = gasleft();
        nv.proveStaged(v.statement, v.members, v.nets, v.commitment, op, cs, v.slots, id);
        uint256 used = g - gasleft();
        emit log_named_uint("v5 proveStaged() gas (8 members, 64 leaves)", used);
        assertLt(used, 30_000_000);
    }

    function test_probeRecordsAMissingSignatureOnAStagedProof() public {
        bytes32 id = v.statementHash;
        nv.stage(id, v.proof);
        bytes[8] memory cs = cosigs(v, address(0));
        bytes memory op = sign(operator, v.statement);
        bytes memory data = abi.encodeCall(NettingVerifierV5.proveStagedFrom, (address(this), v.statement, v.members, v.nets, v.commitment, op, cs, v.slots, id));
        (bool ok, bytes memory ret) = probeC.probe(address(nv), data, 1_000_000);
        assertFalse(ok);
        assertEq(bytes4(ret), NettingVerifierV5.MissingDebtorSignature.selector);
    }

    // ------------------------------------------------------------ helpers

    function single(uint256 x) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = x;
    }

    function sigList(bytes memory s) internal pure returns (bytes[] memory a) {
        a = new bytes[](1);
        a[0] = s;
    }
}

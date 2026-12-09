// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {Base} from "../../test/Base.sol";
import {NettingVerifierV7} from "../src/NettingVerifierV7.sol";
import {NettingStarkV7} from "../src/NettingStarkV7.sol";
import {NettingStarkV6} from "../../src/NettingStarkV6.sol";
import {DebtorSignatures, IMemberKeysWrite} from "../../src/DebtorSignatures.sol";
import {ClearingCourtV10} from "../../src/ClearingCourtV10.sol";
import {MemberKeys} from "../../src/MemberKeys.sol";

/// @dev The V6 STARK and the V7 split of it, side by side, placed by the tests at the vectors' verifier address.
contract NettingStarkV7Harness {
    function verify(NettingStarkV7.Public calldata pub, uint256[] calldata proof) external view returns (bool) {
        return NettingStarkV7.verify(pub, proof);
    }

    function verifyV6(NettingStarkV6.Public calldata pub, uint256[] calldata proof) external view returns (bool) {
        return NettingStarkV6.verify(pub, proof);
    }
}

/// NettingVerifierV7 (docs/V7-DESIGN.md) on the V6 vectors (core/scripts/stark-vectors-v6.ts, bound to VERIFIER on chain
/// 31337: V7 checks the same proofs), with court v12 = ClearingCourtV10's code deployed against it. The proof is
/// verified in `begin` + `queries` transactions, each under the chain's 16,777,216-gas cap.
contract NettingVerifierV7Test is Base {
    address internal constant VERIFIER = 0x7e57000000000000000000000000000000000006;
    address internal constant COURT_AT = 0x7e5700000000000000000000000000000000000B;
    string internal constant FULL = "test/vectors/stark-v6.json";
    string internal constant SMALL = "test/vectors/stark-v6-small.json";
    string internal constant FORGED = "test/vectors/stark-v6-wrong-member.json";
    /// The chain's per-transaction cap since 8 Dec, and what each step must stay under here (pqcVerify is mocked in
    /// Foundry; on chain the 9 signature checks of `begin` add about 0.25M each).
    uint256 internal constant TX_CAP = 16_777_216;
    uint256 internal constant STEP_BUDGET = 12_000_000;
    uint256 internal constant BATCH = 40;
    NettingVerifierV7 internal nv;
    DebtorSignatures internal ds;
    ClearingCourtV10 internal c12;
    MemberKeys internal mk;
    bytes32 internal imageId;

    struct Vec {
        bytes statement;
        bytes32 statementHash;
        address[8] members;
        int256[8] nets;
        uint256[2] c;
        uint256 count;
        uint64 epoch;
        uint256[16] roots;
        uint256[] proof;
    }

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
        x.c[0] = vm.parseJsonUint(json, ".commitment");
        x.c[1] = vm.parseJsonUint(json, ".commitment1");
        x.count = vm.parseJsonUint(json, ".count");
        x.epoch = uint64(vm.parseJsonUint(json, ".epoch"));
        uint256[] memory rs = vm.parseJsonUintArray(json, ".roots");
        for (uint256 i = 0; i < 16; i++) x.roots[i] = rs[i];
        x.proof = vm.parseJsonUintArray(json, ".proof");
    }

    function setUp() public override {
        super.setUp();
        string[5] memory more = ["dave", "erin", "frank", "grace", "heidi"];
        for (uint256 i = 0; i < 5; i++) register(makeAddr(more[i]));
        imageId = vm.parseJsonBytes32(vm.readFile(FULL), ".imageId");
        mk = new MemberKeys();
        ds = new DebtorSignatures(CHAIN, ROLLUP, COURT_AT, IMemberKeysWrite(address(mk)));
        deployCodeTo("NettingVerifierV7.sol:NettingVerifierV7", abi.encode(CHAIN, ROLLUP, operator, imageId, COURT_AT, address(ds)), VERIFIER);
        nv = NettingVerifierV7(VERIFIER);
        // court v12: ClearingCourtV10's code, unchanged, against V7
        deployCodeTo(
            "ClearingCourtV10.sol:ClearingCourtV10",
            abi.encode(CHAIN, ROLLUP, operator, watchtowerSet(), uint8(2), DISPUTE, DELAY, CLAIM_WINDOW, uint64(0), address(nv), address(mk)),
            COURT_AT
        );
        c12 = ClearingCourtV10(payable(COURT_AT));
        vm.deal(address(this), 1_000 ether);
        address[] memory ms = vm.parseJsonAddressArray(vm.readFile(FULL), ".members");
        for (uint256 i = 0; i < 8; i++) c12.depositMargin{value: 10 ether}(ms[i]);
    }

    // ------------------------------------------------------------ helpers

    function cosigs(Vec memory x) internal view returns (bytes[8] memory s) {
        bytes memory m = nv.cosignMessage(x.statementHash, x.c, x.members, x.roots);
        for (uint256 i = 0; i < 8; i++) if (x.members[i] != address(0)) s[i] = sign(x.members[i], m);
    }

    /// Stages in calls of 1534 words (two data contracts each), as ops/src/stark-onchain.ts does.
    function stageV(Vec memory x) internal returns (bytes32 id) {
        id = keccak256(abi.encode(x.statementHash, x.proof[0], x.proof[x.proof.length - 1]));
        if (nv.stagedLength(address(this), id) == x.proof.length) return id;
        for (uint256 i = 0; i < x.proof.length; i += 1534) {
            uint256 end = i + 1534 > x.proof.length ? x.proof.length : i + 1534;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = x.proof[j];
            nv.stage(id, part);
        }
    }

    function beginV(Vec memory x, bytes32 id) internal returns (uint256 used) {
        bytes[8] memory cs = cosigs(x);
        bytes memory op = sign(operator, x.statement);
        uint256 g = gasleft();
        nv.begin(x.statement, x.members, x.nets, x.c, op, cs, x.roots, id);
        used = g - gasleft();
    }

    function proveV(Vec memory x) internal returns (bytes32 id) {
        id = stageV(x);
        beginV(x, id);
        for (uint256 q = 0; q < 120; q += BATCH) nv.queries(id, q, q + BATCH);
    }

    function pubOf(Vec memory x) internal pure returns (NettingStarkV7.Public memory) {
        return NettingStarkV7.Public(x.statementHash, x.c[0], x.c[1], x.count, x.nets, x.members, x.roots);
    }

    function pubV6(Vec memory x) internal pure returns (NettingStarkV6.Public memory) {
        return NettingStarkV6.Public(x.statementHash, x.c[0], x.c[1], x.count, x.nets, x.members, x.roots);
    }

    /// The two verifiers at the vectors' verifier address (the seed binds address(this)); V7's code is replaced there.
    function harness() internal returns (NettingStarkV7Harness) {
        vm.etch(VERIFIER, type(NettingStarkV7Harness).runtimeCode);
        return NettingStarkV7Harness(VERIFIER);
    }

    // ------------------------------------------------------------ the split is V6's verify

    function test_splitAcceptsExactlyWhatV6Accepts() public {
        Vec memory v = load(FULL);
        Vec memory s = load(SMALL);
        Vec memory f = load(FORGED);
        NettingStarkV7Harness h = harness();
        assertTrue(h.verifyV6(pubV6(v), v.proof));
        assertTrue(h.verify(pubOf(v), v.proof), "honest, full");
        assertTrue(h.verify(pubOf(s), s.proof), "honest, small");
        assertFalse(h.verifyV6(pubV6(f), f.proof));
        assertFalse(h.verify(pubOf(f), f.proof), "the wrong-member forgery");
        // header words, the first query's salt and row, a path word, the last FRI layer of the last query
        uint256[8] memory at = [uint256(0), 12, 156, 189, 190, 190 + 13, 190 + 257 * 77 + 200, 190 + 257 * 119 + 256];
        for (uint256 i = 0; i < at.length; i++) {
            uint256 old = v.proof[at[i]];
            v.proof[at[i]] = addmod(old, 1, NettingStarkV6.P);
            assertFalse(h.verifyV6(pubV6(v), v.proof));
            assertFalse(h.verify(pubOf(v), v.proof), "a changed proof word");
            v.proof[at[i]] = old;
        }
        NettingStarkV7.Public memory pub = pubOf(v);
        pub.roots[3] = addmod(pub.roots[3], 1, NettingStarkV6.P);
        assertFalse(h.verify(pub, v.proof), "a root element");
    }

    // ------------------------------------------------------------ honest, gas per transaction

    function test_honestEpochEveryStepUnderTheCap() public {
        Vec memory v = load(FULL);
        assertEq(nv.VERSION(), 7);
        emit log_named_uint("NettingVerifierV7 runtime bytes (limit 24576)", VERIFIER.code.length);
        assertLe(VERIFIER.code.length, 24_576);
        bytes32 id = stageV(v);
        uint256 g = beginV(v, id);
        emit log_named_uint("v7 begin() gas (8 members, 8 cosign6 + operator, pqcVerify mocked)", g);
        assertLt(g, STEP_BUDGET);
        (bytes32 h, uint256 next, bool open) = nv.sessionOf(address(this), id);
        assertEq(h, v.statementHash);
        assertEq(next, 0);
        assertTrue(open);
        uint256[120] memory idx = nv.queryIndices(address(this), id);
        for (uint256 i = 0; i < 120; i++) {
            assertLt(idx[i], 1 << 18);
            for (uint256 j = 0; j < i; j++) assertTrue(idx[i] != idx[j], "distinct indices");
        }
        for (uint256 q = 0; q < 120; q += BATCH) {
            (bool before,,,,) = nv.proven(v.statementHash);
            assertFalse(before, "no record before the last query");
            uint256 g0 = gasleft();
            bool done = nv.queries(id, q, q + BATCH);
            uint256 used = g0 - gasleft();
            emit log_named_uint(string.concat("v7 queries(", vm.toString(q), ", ", vm.toString(q + BATCH), ") gas"), used);
            assertLt(used, STEP_BUDGET);
            assertEq(done, q + BATCH == 120);
        }
        (bool ok, uint256 c0, uint64 e, uint32 n,) = nv.proven(v.statementHash);
        assertTrue(ok);
        assertEq(c0, v.c[0]);
        assertEq(e, v.epoch);
        assertEq(n, 64);
        (uint256 a, uint256 b) = nv.commitmentOf(v.statementHash);
        assertEq(a, v.c[0]);
        assertEq(b, v.c[1]);
        assertEq(keccak256(abi.encode(nv.rootsOf(v.statementHash))), keccak256(abi.encode(v.roots)));
        (address[8] memory ms, bytes32 mnh, address up, bytes32 sid) = nv.provenDetail(v.statementHash);
        assertEq(keccak256(abi.encode(ms)), keccak256(abi.encode(v.members)));
        assertEq(mnh, keccak256(abi.encode(v.members, v.nets)));
        assertEq(up, address(this));
        assertEq(sid, id);
        assertEq(nv.provenCount(), 1);
        assertEq(mk.epochFloor(address(c12)), v.epoch, "the proven epoch is MemberKeys' floor");
        (,, open) = nv.sessionOf(address(this), id);
        assertFalse(open, "the session is closed");
        // the same statement again: refused at begin
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.AlreadyProven.selector, v.statementHash));
        nv.begin(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.AlreadyProven.selector, id));
        nv.unstage(id);
    }

    /// The largest batch that stays under the budget here, and the whole query phase in one call for reference.
    function test_queryBatchGas() public {
        Vec memory v = load(FULL);
        bytes32 id = stageV(v);
        beginV(v, id);
        uint256 g = gasleft();
        nv.queries(id, 0, 1);
        emit log_named_uint("v7 queries(0, 1) gas", g - gasleft());
        g = gasleft();
        nv.queries(id, 1, 61);
        uint256 used = g - gasleft();
        emit log_named_uint("v7 queries(1, 61) gas (60 queries)", used);
        assertLt(used, TX_CAP);
        g = gasleft();
        nv.queries(id, 61, 120);
        emit log_named_uint("v7 queries(61, 120) gas (59 queries, record written)", g - gasleft());
    }

    function test_smallEpoch() public {
        Vec memory s = load(SMALL);
        assertEq(s.count, 8);
        proveV(s);
        (bool ok,,,,) = nv.proven(s.statementHash);
        assertTrue(ok);
    }

    // ------------------------------------------------------------ refusals

    /// The tamper drill: one trace value of the first query flipped. `begin` passes (the header is honest), the
    /// first `queries` refuses with InvalidProof, and the session cannot get past that query.
    function test_tamperedQueryWordRefusedByQueries() public {
        Vec memory v = load(FULL);
        v.proof[190 + 13] ^= 1;
        bytes32 id = stageV(v);
        beginV(v, id);
        vm.expectRevert(NettingVerifierV7.InvalidProof.selector);
        nv.queries(id, 0, BATCH);
        vm.expectRevert(NettingVerifierV7.InvalidProof.selector);
        nv.queries(id, 0, 1);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.QueryOutOfOrder.selector, 0, 1, 2));
        nv.queries(id, 1, 2);
        (bool ok,,,,) = nv.proven(v.statementHash);
        assertFalse(ok);
    }

    /// A word of query 77 changed: queries 0..76 pass, the batch holding 77 is refused, nothing is recorded.
    function test_tamperedLaterQueryRefused() public {
        Vec memory v = load(FULL);
        v.proof[190 + 257 * 77 + 200] = addmod(v.proof[190 + 257 * 77 + 200], 1, NettingStarkV6.P);
        bytes32 id = stageV(v);
        beginV(v, id);
        nv.queries(id, 0, 77);
        vm.expectRevert(NettingVerifierV7.InvalidProof.selector);
        nv.queries(id, 77, 120);
        vm.expectRevert(NettingVerifierV7.InvalidProof.selector);
        nv.queries(id, 77, 78);
        (, uint256 next, bool open) = nv.sessionOf(address(this), id);
        assertEq(next, 77);
        assertTrue(open);
        (bool ok,,,,) = nv.proven(v.statementHash);
        assertFalse(ok);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.NotProven.selector, v.statementHash));
        nv.cosignMessageOf(v.statementHash);
    }

    function test_tamperedHeaderRefusedAtBegin() public {
        uint256[4] memory at = [uint256(0), 12, 156, 189];
        for (uint256 i = 0; i < at.length; i++) {
            Vec memory v = load(FULL);
            v.proof[at[i]] = addmod(v.proof[at[i]], 1, NettingStarkV6.P);
            bytes32 id = stageV(v);
            bytes[8] memory cs = cosigs(v);
            bytes memory op = sign(operator, v.statement);
            vm.expectRevert(NettingVerifierV7.InvalidProof.selector);
            nv.begin(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
        }
    }

    /// Members 0 and 1 swap their debt-set roots, every member co-signing the swap: refused.
    function test_swappedMemberSetsRefused() public {
        Vec memory x = load(FULL);
        (x.roots[0], x.roots[1], x.roots[2], x.roots[3]) = (x.roots[2], x.roots[3], x.roots[0], x.roots[1]);
        bytes32 id = stageV(x);
        bytes[8] memory cs = cosigs(x);
        bytes memory op = sign(operator, x.statement);
        vm.expectRevert(NettingVerifierV7.InvalidProof.selector);
        nv.begin(x.statement, x.members, x.nets, x.c, op, cs, x.roots, id);
    }

    /// The malicious prover's wrong-member proof (stark-v6-wrong-member.json): refused at begin or by a query.
    function test_slotInAnotherMembersSetRefused() public {
        Vec memory f = load(FORGED);
        bytes32 id = stageV(f);
        bytes[8] memory cs = cosigs(f);
        bytes memory op = sign(operator, f.statement);
        try nv.begin(f.statement, f.members, f.nets, f.c, op, cs, f.roots, id) {
            vm.expectRevert(NettingVerifierV7.InvalidProof.selector);
            nv.queries(id, 0, 120);
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), NettingVerifierV7.InvalidProof.selector);
        }
        (bool ok,,,,) = nv.proven(f.statementHash);
        assertFalse(ok);
    }

    function test_rootNotCosignedRefused() public {
        Vec memory v = load(FULL);
        bytes32 id = stageV(v);
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        v.roots[4] = addmod(v.roots[4], 1, NettingStarkV6.P);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.BadMemberSignature.selector, v.members[0]));
        nv.begin(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
    }

    // ------------------------------------------------------------ the session

    function test_stagedWordsFrozenOnceBegun() public {
        Vec memory v = load(FULL);
        bytes32 id = stageV(v);
        beginV(v, id);
        uint256[] memory none = new uint256[](0);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.SessionOpen.selector, address(this), id));
        nv.stage(id, none);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.SessionOpen.selector, address(this), id));
        nv.unstage(id);
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.SessionOpen.selector, address(this), id));
        nv.begin(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
        // only the uploader can abandon its session; then the id can be unstaged
        vm.prank(makeAddr("someone"));
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.NoSession.selector, makeAddr("someone"), id));
        nv.abandon(id);
        nv.queries(id, 0, 10);
        nv.abandon(id);
        nv.unstage(id);
        assertEq(nv.stagedLength(address(this), id), 0);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.NoSession.selector, address(this), id));
        nv.queries(id, 10, 20);
    }

    function test_queriesInOrderOnly() public {
        Vec memory v = load(FULL);
        bytes32 id = stageV(v);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.NoSession.selector, address(this), id));
        nv.queries(id, 0, 10);
        beginV(v, id);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.QueryOutOfOrder.selector, 0, 1, 10));
        nv.queries(id, 1, 10);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.QueryOutOfOrder.selector, 0, 0, 0));
        nv.queries(id, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.QueryOutOfOrder.selector, 0, 0, 121));
        nv.queries(id, 0, 121);
        nv.queries(id, 0, 50);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.QueryOutOfOrder.selector, 50, 0, 50));
        nv.queries(id, 0, 50);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.QueryOutOfOrder.selector, 50, 51, 120));
        nv.queries(id, 51, 120);
        assertTrue(nv.queries(id, 50, 120));
    }

    function test_beginNeedsTheWholeProof() public {
        Vec memory v = load(FULL);
        bytes32 id = keccak256("partial");
        uint256[] memory part = new uint256[](1534);
        for (uint256 j = 0; j < 1534; j++) part[j] = v.proof[j];
        nv.stage(id, part);
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV7.NotFullyStaged.selector, 1534));
        nv.begin(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
        // a stage call that leaves a partial data contract ends the staging of the id
        uint256[] memory odd = new uint256[](5);
        nv.stage(keccak256("odd"), odd);
        vm.expectRevert(NettingVerifierV7.StagedUnaligned.selector);
        nv.stage(keccak256("odd"), odd);
    }

    /// Anyone may drive another uploader's verification (V6's proveStagedFrom); the record names the uploader.
    function test_beginFromAndQueriesFrom() public {
        Vec memory v = load(FULL);
        bytes32 id = stageV(v);
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        address other = makeAddr("relayer2");
        vm.startPrank(other);
        nv.beginFrom(address(this), v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
        nv.queriesFrom(address(this), id, 0, 60);
        vm.recordLogs();
        nv.queriesFrom(address(this), id, 60, 120);
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool proven;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == VERIFIER && logs[i].topics[0] == NettingVerifierV7.NettingProven.selector) proven = true;
        }
        assertTrue(proven, "NettingProven in the last queries transaction");
        (,, address up, bytes32 sid) = nv.provenDetail(v.statementHash);
        assertEq(up, address(this));
        assertEq(sid, id);
    }

    // ------------------------------------------------------------ court v12 (ClearingCourtV10's code)

    function test_courtV12LocksAfterTheV7Proof() public {
        Vec memory v = load(FULL);
        address d;
        for (uint256 i = 0; i < 8; i++) {
            if (v.nets[i] < 0 && (d == address(0) || uint160(v.members[i]) < uint160(d))) d = v.members[i];
        }
        bytes memory m = nv.cosignMessage(v.statementHash, v.c, v.members, v.roots);
        bytes memory op = sign(operator, v.statement);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourtV10.NettingNotProven.selector, v.statementHash));
        c12.lock(v.statement, op, sign(d, m), 0);
        bytes32 id = stageV(v);
        beginV(v, id);
        nv.queries(id, 0, 119);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourtV10.NettingNotProven.selector, v.statementHash));
        c12.lock(v.statement, op, sign(d, m), 0);
        nv.queries(id, 119, 120);
        assertEq(keccak256(nv.cosignMessageOf(v.statementHash)), keccak256(m));
        c12.lock(v.statement, op, sign(d, m), 0);
    }
}

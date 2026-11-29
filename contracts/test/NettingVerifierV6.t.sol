// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {Base} from "./Base.sol";
import {NettingVerifierV6} from "../src/NettingVerifierV6.sol";
import {NettingStarkV6} from "../src/NettingStarkV6.sol";
import {DebtorSignatures, IMemberKeysWrite} from "../src/DebtorSignatures.sol";
import {ClearingCourtV10} from "../src/ClearingCourtV10.sol";
import {MemberKeys} from "../src/MemberKeys.sol";
import {NettingStarkV6Harness} from "./NettingStarkV6Harness.sol";

/// PROTOTYPE (docs/V6-DESIGN.md): NettingVerifierV6 on the TypeScript prover's PARAMS_V6 vectors
/// (core/scripts/stark-vectors-v6.ts, bound to VERIFIER on chain 31337), with court v11 = ClearingCourtV10's code
/// deployed against it. No obligation's debtor is an input: one debt-set root per member slot is, and every member's
/// one cosign6 signature covers C and the roots. Vectors are kept in memory (a 31,030-word proof in storage would cost
/// the test contract 65M gas per read).
contract NettingVerifierV6Test is Base {
    address internal constant VERIFIER = 0x7e57000000000000000000000000000000000006;
    address internal constant COURT_AT = 0x7e5700000000000000000000000000000000000B;
    string internal constant FULL = "test/vectors/stark-v6.json";
    string internal constant SMALL = "test/vectors/stark-v6-small.json";
    string internal constant FORGED = "test/vectors/stark-v6-wrong-member.json";
    NettingVerifierV6 internal nv;
    DebtorSignatures internal ds;
    ClearingCourtV10 internal c11;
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
        useVerifier();
        // court v11: ClearingCourtV10's code, unchanged, against V6
        deployCodeTo(
            "ClearingCourtV10.sol:ClearingCourtV10",
            abi.encode(CHAIN, ROLLUP, operator, watchtowerSet(), uint8(2), DISPUTE, DELAY, CLAIM_WINDOW, uint64(0), address(nv), address(mk)),
            COURT_AT
        );
        c11 = ClearingCourtV10(payable(COURT_AT));
        vm.deal(address(this), 1_000 ether);
        address[] memory ms = vm.parseJsonAddressArray(vm.readFile(FULL), ".members");
        for (uint256 i = 0; i < 8; i++) c11.depositMargin{value: 10 ether}(ms[i]);
    }

    // ------------------------------------------------------------ helpers

    /// The verifier's code at VERIFIER (its storage, staged proofs included, is kept across swaps).
    function useVerifier() internal {
        deployCodeTo("NettingVerifierV6.sol:NettingVerifierV6", abi.encode(CHAIN, ROLLUP, operator, imageId, COURT_AT, address(ds)), VERIFIER);
        nv = NettingVerifierV6(VERIFIER);
    }

    /// The STARK alone at VERIFIER (the seed binds address(this)).
    function harness() internal returns (NettingStarkV6Harness) {
        vm.etch(VERIFIER, type(NettingStarkV6Harness).runtimeCode);
        return NettingStarkV6Harness(VERIFIER);
    }

    function cosigs(Vec memory x) internal view returns (bytes[8] memory s) {
        bytes memory m = nv.cosignMessage(x.statementHash, x.c, x.members, x.roots);
        for (uint256 i = 0; i < 8; i++) if (x.members[i] != address(0)) s[i] = sign(x.members[i], m);
    }

    function stageV(Vec memory x) internal returns (bytes32 id) {
        id = keccak256(abi.encode(x.statementHash, x.proof[0], x.proof[x.proof.length - 1]));
        if (nv.stagedLength(address(this), id) == x.proof.length) return id;
        for (uint256 i = 0; i < x.proof.length; i += 7670) {
            uint256 end = i + 7670 > x.proof.length ? x.proof.length : i + 7670;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = x.proof[j];
            nv.stage(id, part);
        }
    }

    function proveV(Vec memory x) internal returns (bytes32) {
        bytes32 id = stageV(x);
        return nv.proveStaged(x.statement, x.members, x.nets, x.c, sign(operator, x.statement), cosigs(x), x.roots, id);
    }

    function expectRefusedOnChain(Vec memory x, bytes memory reason) internal {
        bytes32 id = stageV(x);
        bytes[8] memory cs = cosigs(x);
        bytes memory op = sign(operator, x.statement);
        vm.expectRevert(reason);
        nv.proveStaged(x.statement, x.members, x.nets, x.c, op, cs, x.roots, id);
    }

    function pubOf(Vec memory x) internal pure returns (NettingStarkV6.Public memory) {
        return NettingStarkV6.Public(x.statementHash, x.c[0], x.c[1], x.count, x.nets, x.members, x.roots);
    }

    // ------------------------------------------------------------ shape, size, gas

    function test_parametersVectorShapeAndSize() public {
        Vec memory v = load(FULL);
        assertEq(NettingStarkV6.WIDTH, 72);
        assertEq(NettingStarkV6.PROOF_WORDS, 190 + 120 * 257);
        assertEq(v.proof.length, NettingStarkV6.PROOF_WORDS);
        assertEq(v.count, 64);
        assertEq(nv.VERSION(), 6);
        uint256 size = VERIFIER.code.length;
        emit log_named_uint("NettingVerifierV6 runtime bytes (limit 24576)", size);
        assertLe(size, 24_576);
        assertEq(nv.cosignMessage(v.statementHash, v.c, v.members, v.roots).length, 16 + 20 + 32 + 64 + 160 + 512 + 32);
    }

    function test_starkAloneHonestAndGas() public {
        Vec memory v = load(FULL);
        NettingStarkV6.Public memory pub = pubOf(v);
        assertTrue(harness().verify(pub, v.proof));
        assertTrue(harness().verify(pubOf(load(SMALL)), load(SMALL).proof), "the small vector");
    }

    function test_honestEpochAndProveStagedGas() public {
        Vec memory v = load(FULL);
        bytes32 id = v.statementHash;
        uint256 staging;
        uint256 calls;
        for (uint256 i = 0; i < v.proof.length; i += 1534) {
            uint256 end = i + 1534 > v.proof.length ? v.proof.length : i + 1534;
            uint256[] memory part = new uint256[](end - i);
            for (uint256 j = i; j < end; j++) part[j - i] = v.proof[j];
            uint256 g0 = gasleft();
            nv.stage(id, part);
            staging += g0 - gasleft();
            calls++;
        }
        // execution only (an on-chain stage transaction also pays 21,000 and its ≈ 49 KB of calldata)
        emit log_named_uint("staging gas (stage calls only), whole v6 proof", staging);
        emit log_named_uint("stage transactions of 1534 words", calls);
        uint256 g;
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        bytes memory cd = abi.encodeCall(NettingVerifierV6.proveStaged, (v.statement, v.members, v.nets, v.c, op, cs, v.roots, id));
        emit log_named_uint("v6 proveStaged calldata bytes", cd.length);
        g = gasleft();
        nv.proveStaged(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
        uint256 used = g - gasleft();
        emit log_named_uint("v6 proveStaged() gas (8 members, 64 obligations, 8 cosign6)", used);
        assertLt(used, 30_000_000);
        (bool ok, uint256 c0, uint64 e, uint32 n,) = nv.proven(v.statementHash);
        assertTrue(ok);
        assertEq(c0, v.c[0]);
        assertEq(e, v.epoch);
        assertEq(n, 64);
        (uint256 a, uint256 b) = nv.commitmentOf(v.statementHash);
        assertEq(a, v.c[0]);
        assertEq(b, v.c[1]);
        assertEq(keccak256(abi.encode(nv.rootsOf(v.statementHash))), keccak256(abi.encode(v.roots)));
        assertEq(mk.epochFloor(address(c11)), v.epoch, "the proven epoch is MemberKeys' floor");
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV6.AlreadyProven.selector, v.statementHash));
        nv.proveStaged(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
    }

    function test_smallEpoch() public {
        Vec memory s = load(SMALL);
        assertEq(s.count, 8);
        uint256 g = gasleft();
        proveV(s);
        emit log_named_uint("v6 stage + proveStaged gas, 3 members, 8 obligations", g - gasleft());
        (bool ok,,,,) = nv.proven(s.statementHash);
        assertTrue(ok);
    }

    // ------------------------------------------------------------ tampered

    function test_tamperedProofRefused() public {
        Vec memory v = load(FULL);
        NettingStarkV6.Public memory pub = pubOf(v);
        NettingStarkV6Harness h = harness();
        uint256[6] memory at = [uint256(0), 12, 156, 189, 190 + 5, 190 + 257 * 77 + 200];
        for (uint256 i = 0; i < at.length; i++) {
            uint256 old = v.proof[at[i]];
            v.proof[at[i]] = addmod(old, 1, NettingStarkV6.P);
            assertFalse(h.verify(pub, v.proof), "a changed proof word");
            v.proof[at[i]] = old;
        }
        assertTrue(h.verify(pub, v.proof));
        // and on chain, with a valid quorum of signatures
        useVerifier();
        v.proof[190 + 5] = addmod(v.proof[190 + 5], 1, NettingStarkV6.P);
        expectRefusedOnChain(v, abi.encodeWithSelector(NettingVerifierV6.InvalidProof.selector));
    }

    function test_tamperedPublicInputsRefused() public {
        Vec memory v = load(FULL);
        NettingStarkV6Harness h = harness();
        NettingStarkV6.Public memory pub = pubOf(v);
        pub.commitment1 = addmod(v.c[1], 1, NettingStarkV6.P);
        assertFalse(h.verify(pub, v.proof), "C1");
        pub.commitment1 = v.c[1];
        pub.commitment = addmod(v.c[0], 1, NettingStarkV6.P);
        assertFalse(h.verify(pub, v.proof), "C0");
        pub.commitment = v.c[0];
        // (pub's arrays alias v's in memory: restore from saved values)
        for (uint256 i = 0; i < 16; i++) {
            uint256 old = pub.roots[i];
            pub.roots[i] = addmod(old, 1, NettingStarkV6.P);
            assertFalse(h.verify(pub, v.proof), "a root element");
            pub.roots[i] = old;
        }
        pub.count = 63;
        assertFalse(h.verify(pub, v.proof), "count");
        pub.count = 64;
        pub.nets[0] += 1;
        pub.nets[1] -= 1;
        assertFalse(h.verify(pub, v.proof), "nets");
        pub.nets[0] -= 1;
        pub.nets[1] += 1;
        assertTrue(h.verify(pub, v.proof));
    }

    /// Every member co-signs the tampered C1 (a colluding quorum): the STARK still refuses.
    function test_tamperedCommitmentRefusedEvenIfCosigned() public {
        Vec memory x = load(FULL);
        x.c[1] = addmod(x.c[1], 1, NettingStarkV6.P);
        expectRefusedOnChain(x, abi.encodeWithSelector(NettingVerifierV6.InvalidProof.selector));
    }

    /// The members co-signed the honest roots; a submitter that changes one is refused at the co-signatures.
    function test_rootNotCosignedRefused() public {
        Vec memory v = load(FULL);
        bytes32 id = stageV(v);
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        v.roots[4] = addmod(v.roots[4], 1, NettingStarkV6.P);
        vm.expectRevert(abi.encodeWithSelector(NettingVerifierV6.BadMemberSignature.selector, v.members[0]));
        nv.proveStaged(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
    }

    // ------------------------------------------------------------ wrong-member set

    /// Members 0 and 1 swap their debt-set roots (each claims the other's set), every member co-signing the swap.
    function test_swappedMemberSetsRefused() public {
        Vec memory x = load(FULL);
        (x.roots[0], x.roots[1], x.roots[2], x.roots[3]) = (x.roots[2], x.roots[3], x.roots[0], x.roots[1]);
        assertFalse(harness().verify(pubOf(x), x.proof), "the STARK alone");
        useVerifier();
        expectRefusedOnChain(x, abi.encodeWithSelector(NettingVerifierV6.InvalidProof.selector));
    }

    /// A malicious prover's proof whose trace charges slot 5's debt to another member's set, with the honest roots and
    /// nets as public inputs (stark-v6-wrong-member.json, a low-degree forgery): refused.
    function test_slotInAnotherMembersSetRefused() public {
        Vec memory f = load(FORGED);
        Vec memory v = load(FULL);
        assertEq(keccak256(abi.encode(f.roots)), keccak256(abi.encode(v.roots)), "the honest roots");
        assertEq(keccak256(abi.encode(f.nets)), keccak256(abi.encode(v.nets)), "the honest nets");
        assertFalse(harness().verify(pubOf(f), f.proof), "the STARK alone");
        useVerifier();
        expectRefusedOnChain(f, abi.encodeWithSelector(NettingVerifierV6.InvalidProof.selector));
    }

    // ------------------------------------------------------------ leaked mapping

    /// Nothing the chain receives or records is per obligation slot: the calldata of proveStaged has the same size for
    /// 64 obligations and for 8 (signatures and statement aside), the verifier's logs are the fixed-size NettingProven
    /// and ProofArchived (no LeafAttested, no debtor), and V5's per-leaf view does not exist.
    function test_noPerSlotDataOnChain() public {
        Vec memory v = load(FULL);
        Vec memory s = load(SMALL);
        bytes[8] memory none;
        bytes memory full = abi.encodeCall(NettingVerifierV6.proveStaged, ("", v.members, v.nets, v.c, "", none, v.roots, bytes32(0)));
        bytes memory small = abi.encodeCall(NettingVerifierV6.proveStaged, ("", s.members, s.nets, s.c, "", none, s.roots, bytes32(0)));
        assertEq(full.length, small.length);
        bytes32 id = stageV(v);
        bytes[8] memory cs = cosigs(v);
        bytes memory op = sign(operator, v.statement);
        vm.recordLogs();
        nv.proveStaged(v.statement, v.members, v.nets, v.c, op, cs, v.roots, id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 mine;
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(logs[i].topics[0] != DebtorSignatures.LeafAttested.selector, "no leaf attestation");
            if (logs[i].emitter != VERIFIER) continue;
            mine++;
            assertLe(logs[i].data.length, 4 * 32, "fixed-size logs");
        }
        assertEq(mine, 2, "NettingProven and ProofArchived");
        (bool ok,) = VERIFIER.call(abi.encodeWithSignature("attestation(uint64,address,uint256)", v.epoch, v.members[0], v.roots[0]));
        assertFalse(ok, "no per-leaf view on the verifier");
    }

    // ------------------------------------------------------------ court v11 (ClearingCourtV10's code)

    function test_courtV11LocksAfterTheV6Proof() public {
        Vec memory v = load(FULL);
        address d;
        for (uint256 i = 0; i < 8; i++) {
            if (v.nets[i] < 0 && (d == address(0) || uint160(v.members[i]) < uint160(d))) d = v.members[i];
        }
        bytes memory m = nv.cosignMessage(v.statementHash, v.c, v.members, v.roots);
        bytes memory op = sign(operator, v.statement);
        vm.expectRevert(abi.encodeWithSelector(ClearingCourtV10.NettingNotProven.selector, v.statementHash));
        c11.lock(v.statement, op, sign(d, m), 0);
        proveV(v);
        assertEq(keccak256(nv.cosignMessageOf(v.statementHash)), keccak256(m));
        c11.lock(v.statement, op, sign(d, m), 0);
    }
}

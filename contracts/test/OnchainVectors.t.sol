// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.sol";
import {NettingVerifier} from "../src/NettingVerifier.sol";
import {NettingStark} from "../src/NettingStark.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// The netting STARKs NettingVerifier accepted on qorechain-diana (epochs 19, 20 and 25), rebuilt from the chain's
/// calldata alone by ops/src/stark-onchain-vectors.ts: each must verify here, and fail with one word changed.
contract OnchainVectorsTest is Base {
    NettingVerifier internal nv;

    function setUp() public override {
        super.setUp();
        // verifyStark does not use the operator key or the image ID.
        nv = new NettingVerifier(CHAIN, ROLLUP, operator, bytes32(0));
    }

    function load(uint256 epoch)
        internal
        view
        returns (bytes32 h, uint256 c, uint256 count, int256[4] memory nets, address[4] memory members, uint256[] memory proof)
    {
        string memory json = vm.readFile(string.concat("test/vectors/onchain-epoch-", vm.toString(epoch), ".json"));
        bytes memory statement = vm.parseJsonBytes(json, ".statement");
        h = vm.parseJsonBytes32(json, ".statementHash");
        assertEq(sha256(statement), h, "statement hash");
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        assertEq(st.epoch, epoch, "epoch");
        count = st.count;
        assertEq(count, vm.parseJsonUint(json, ".count"), "count");
        c = vm.parseJsonUint(json, ".commitment");
        address[] memory ms = vm.parseJsonAddressArray(json, ".members");
        int256[] memory ns = vm.parseJsonIntArray(json, ".nets");
        for (uint256 i = 0; i < 4; i++) {
            members[i] = ms[i];
            nets[i] = ns[i];
        }
        proof = vm.parseJsonUintArray(json, ".proof");
        assertEq(proof.length, NettingStark.PROOF_WORDS, "proof length");
    }

    function check(uint256 epoch) internal view {
        (bytes32 h, uint256 c, uint256 count, int256[4] memory nets, address[4] memory members, uint256[] memory proof) = load(epoch);
        assertTrue(nv.verifyStark(h, c, count, nets, members, proof), "the on-chain proof verifies");
        proof[NettingStark.Q0 + 12] ^= 1;
        assertFalse(nv.verifyStark(h, c, count, nets, members, proof), "one word changed fails");
    }

    function test_epoch19() public view {
        check(19);
    }

    function test_epoch20() public view {
        check(20);
    }

    function test_epoch25() public view {
        check(25);
    }
}

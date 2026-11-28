// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

/// Messages encoded by the TypeScript core (core/scripts/vectors.ts) must parse and re-encode identically here.
contract VectorsTest is Test {
    string internal json;

    function setUp() public {
        json = vm.readFile("../core/test/vectors/protocol.json");
    }

    function test_statementFromCoreParses() public view {
        bytes memory s = vm.parseJsonBytes(json, ".statement");
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(s);
        assertEq(string(st.chainId), "qorechain-diana");
        assertEq(string(st.rollupId), "setoff-1");
        assertEq(st.epoch, vm.parseJsonUint(json, ".epoch"));
        assertEq(st.settleBy, vm.parseJsonUint(json, ".settleBy"));
        assertEq(st.count, vm.parseJsonUint(json, ".count"));
        assertEq(st.payments.length, 2);
        assertEq(st.payments[0].debtor, vm.parseJsonAddress(json, ".payment0.debtor"));
        assertEq(st.payments[0].creditor, vm.parseJsonAddress(json, ".payment0.creditor"));
        assertEq(st.payments[0].amount, vm.parseJsonUint(json, ".payment0.amount"));
        assertEq(st.payments[1].debtor, vm.parseJsonAddress(json, ".payment1.debtor"));
        assertEq(st.payments[1].amount, vm.parseJsonUint(json, ".payment1.amount"));
        assertEq(SetoffCodec.h(s), vm.parseJsonBytes32(json, ".statementHash"));
        assertEq(keccak256(SetoffCodec.encodeStatement(st)), keccak256(s));
    }

    function test_cosignPaidWithdrawBondoutMatchCore() public view {
        bytes32 h = vm.parseJsonBytes32(json, ".statementHash");
        assertEq(
            keccak256(SetoffCodec.cosignMessage(vm.parseJsonAddress(json, ".court"), h)),
            keccak256(vm.parseJsonBytes(json, ".cosign"))
        );
        bytes memory paid = vm.parseJsonBytes(json, ".paid");
        SetoffCodec.Paid memory pd = SetoffCodec.parsePaid(paid);
        assertEq(pd.statementHash, h);
        assertEq(pd.index, 1);
        assertEq(pd.batchIndex, 3);
        assertEq(keccak256(SetoffCodec.encodePaid(pd)), keccak256(paid));
        address court = vm.parseJsonAddress(json, ".court");
        address member = vm.parseJsonAddress(json, ".member");
        assertEq(
            keccak256(SetoffCodec.withdrawMessage("qorechain-diana", "setoff-1", court, member, 40 ether, 2)),
            keccak256(vm.parseJsonBytes(json, ".withdraw"))
        );
        assertEq(
            keccak256(SetoffCodec.bondOutMessage("qorechain-diana", "setoff-1", court, 300 ether, 0)),
            keccak256(vm.parseJsonBytes(json, ".bondout"))
        );
    }
}

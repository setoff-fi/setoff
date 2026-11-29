// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Base} from "./Base.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";

interface ISigner {
    function signFor(address who, bytes memory message) external pure returns (bytes memory);
}

/// Drives random deposits, withdrawals, bonds, claims and executions against the court.
contract CourtHandler is Test {
    ClearingCourt internal court;
    address internal operator;
    address[3] internal members;
    bytes32[] internal openIds;
    uint64 internal nextEpoch = 1;
    ISigner internal base;

    constructor(ClearingCourt court_, address operator_, address[3] memory members_, ISigner base_) {
        court = court_;
        operator = operator_;
        members = members_;
        base = base_;
    }

    function deposit(uint256 who, uint256 amount) external {
        address m = members[who % 3];
        amount = bound(amount, 1, 100 ether);
        vm.deal(m, m.balance + amount);
        vm.prank(m);
        court.depositMargin{value: amount}(m);
    }

    function bond(uint256 amount) external {
        amount = bound(amount, 1, 100 ether);
        vm.deal(operator, operator.balance + amount);
        vm.prank(operator);
        court.bondOperator{value: amount}();
    }

    function requestAndWithdrawBond(uint256 amount) external {
        uint256 b = court.bond();
        if (b == 0) return;
        amount = bound(amount, 1, b);
        uint64 nonce = court.bondNonce();
        bytes memory message =
            SetoffCodec.bondOutMessage(bytes("qorechain-diana"), bytes("setoff-1"), address(court), amount, nonce);
        court.requestBondWithdrawal(amount, nonce, base.signFor(operator, message));
        vm.warp(block.timestamp + court.withdrawalDelay());
        court.withdrawBond();
    }

    function requestAndWithdraw(uint256 who, uint256 amount) external {
        address m = members[who % 3];
        uint256 margin = court.marginOf(m);
        if (margin == 0 || court.openClaimsOf(m) != 0) return;
        amount = bound(amount, 1, margin);
        uint64 nonce = court.withdrawNonce(m);
        bytes memory message =
            SetoffCodec.withdrawMessage(bytes("qorechain-diana"), bytes("setoff-1"), address(court), m, amount, nonce);
        court.requestWithdrawal(m, amount, nonce, base.signFor(m, message));
        vm.warp(block.timestamp + court.withdrawalDelay());
        court.withdrawMargin(m);
    }

    function claim(uint256 debtorSeed, uint64 amount) external {
        address debtor = members[debtorSeed % 3];
        address creditor = members[(debtorSeed + 1) % 3];
        amount = uint64(bound(amount, 1, 200_000_000));
        SetoffCodec.Payment[] memory pays = new SetoffCodec.Payment[](1);
        pays[0] = SetoffCodec.Payment(debtor, creditor, amount);
        uint64 settleBy = uint64(block.timestamp);
        bytes memory stmt = SetoffCodec.encodeStatement(
            SetoffCodec.Statement(bytes("qorechain-diana"), bytes("setoff-1"), nextEpoch++, settleBy, bytes32(0), 1, pays)
        );
        bytes memory opSig = base.signFor(operator, stmt);
        address[4] memory none;
        bytes memory co = base.signFor(debtor, SetoffCodec.cosign2Message(address(court), sha256(stmt), 1, none, court.imageId()));
        vm.warp(block.timestamp + 1);
        vm.prank(creditor);
        openIds.push(court.claim(stmt, opSig, co, 0));
    }

    function executeOldest() external {
        if (openIds.length == 0) return;
        bytes32 id = openIds[0];
        openIds[0] = openIds[openIds.length - 1];
        openIds.pop();
        vm.warp(block.timestamp + court.disputeWindow());
        court.execute(id);
    }
}

contract InvariantTest is Base {
    CourtHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new CourtHandler(court, operator, [alice, bob, carol], ISigner(address(this)));
        targetContract(address(handler));
    }

    function signFor(address who, bytes memory message) external pure returns (bytes memory) {
        return sign(who, message);
    }

    function invariant_balanceCoversMarginAndBond() public view {
        assertEq(address(court).balance, court.totalMargin() + court.bond() + court.totalOwed());
    }

    function invariant_totalMarginIsSumOfMembers() public view {
        assertEq(court.totalMargin(), court.marginOf(alice) + court.marginOf(bob) + court.marginOf(carol));
    }
}

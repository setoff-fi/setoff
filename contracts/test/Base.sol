// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ClearingCourt} from "../src/ClearingCourt.sol";
import {SetoffCodec} from "../src/SetoffCodec.sol";
import {Pqc} from "../src/Pqc.sol";
import {INettingVerifier, INettingVerifierV2} from "../src/INettingVerifier.sol";

/// @dev Stand-in for the `pqcKeyStatus` precompile: a registry the test fills.
contract MockKeyStatus {
    struct Entry {
        bool registered;
        uint8 algorithmId;
        bytes pubkey;
        bool possessionProven;
    }

    mapping(address => Entry) internal entries;

    function setKey(address account, bytes calldata pubkey, uint8 algorithmId, bool proven) external {
        entries[account] = Entry(true, algorithmId, pubkey, proven);
    }

    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool) {
        Entry storage e = entries[account];
        return (e.registered, e.algorithmId, e.pubkey, e.possessionProven);
    }
}

/// @dev Stand-in for the `pqcVerify` precompile. A "signature" is valid when its first 32 bytes are
///      keccak256(pubkey, message); the test's `sign` builds exactly that.
contract MockVerify {
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        pure
        returns (bool)
    {
        if (signature.length != 4627) return false;
        return bytes32(signature[:32]) == keccak256(abi.encodePacked(pubkey, message));
    }
}

/// @dev Stand-in for NettingVerifierV2's views (court v7). Open by default (every statement proven, commitment 1) so
///      the v2-v6 rule tests run unchanged; `setStrict(true)` makes only the statements marked with `setProven` proven.
///      `court()` names whoever asks, so any court constructed with it accepts it.
contract MockNettingVerifier is INettingVerifierV2 {
    bytes32 public constant imageId = keccak256("mock image");
    uint256 public constant COMMITMENT = 1;
    address public operator;
    string public chainId = "qorechain-diana";
    string public rollupId = "setoff-1";

    constructor(address operator_) {
        operator = operator_;
    }

    function setOperator(address o) external {
        operator = o;
    }

    function court() external view override returns (address) {
        return msg.sender;
    }

    /// cosign2 with C = 1 and no member slots, naming the caller (the court).
    function cosignMessageOf(bytes32 statementHash) external view override returns (bytes memory) {
        return SetoffCodec.cosign2Message(msg.sender, statementHash, COMMITMENT, [address(0), address(0), address(0), address(0)], imageId);
    }

    bool public strict;
    mapping(bytes32 => bool) public marked;

    function setStrict(bool s) external {
        strict = s;
    }

    function setProven(bytes32 statementHash, bool ok) external {
        marked[statementHash] = ok;
    }

    function proven(bytes32 statementHash) external view override returns (bool, uint256, uint64, uint32, uint64) {
        bool ok = !strict || marked[statementHash];
        return (ok, COMMITMENT, 0, 0, ok ? 1 : 0);
    }
}

abstract contract Base is Test {
    string internal constant CHAIN = "qorechain-diana";
    string internal constant ROLLUP = "setoff-1";
    uint64 internal constant DISPUTE = 1 hours;
    uint64 internal constant DELAY = 1 days;
    uint64 internal constant CLAIM_WINDOW = 3 days;

    address internal constant VERIFY = 0x0000000000000000000000000000000000000a01;
    address internal constant KEY_STATUS = 0x0000000000000000000000000000000000000a02;

    ClearingCourt internal court;
    MockNettingVerifier internal proofs;
    address internal operator = makeAddr("operator");
    address internal watchtower = makeAddr("watchtower");
    address internal watchtower2 = makeAddr("watchtower2");
    address internal watchtower3 = makeAddr("watchtower3");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal mallory = makeAddr("mallory");

    function setUp() public virtual {
        vm.etch(KEY_STATUS, address(new MockKeyStatus()).code);
        vm.etch(VERIFY, address(new MockVerify()).code);
        register(operator);
        register(watchtower);
        register(watchtower2);
        register(watchtower3);
        register(alice);
        register(bob);
        register(carol);
        register(mallory);
        proofs = new MockNettingVerifier(operator);
        court =new ClearingCourt(CHAIN, ROLLUP, operator, watchtowerSet(), 2, DISPUTE, DELAY, CLAIM_WINDOW, 0, proofs);
        vm.deal(operator, 1_000 ether);
        vm.deal(alice, 1_000 ether);
        vm.deal(bob, 1_000 ether);
        vm.deal(carol, 1_000 ether);
        vm.deal(mallory, 1_000 ether);
    }

    /// The default court binds three watchtowers with a quorum of two.
    function watchtowerSet() internal view returns (address[] memory ws) {
        ws = new address[](3);
        ws[0] = watchtower;
        ws[1] = watchtower2;
        ws[2] = watchtower3;
    }

    function one(address a) internal pure returns (address[] memory xs) {
        xs = new address[](1);
        xs[0] = a;
    }

    function two(address a, address b) internal pure returns (address[] memory xs) {
        xs = new address[](2);
        xs[0] = a;
        xs[1] = b;
    }

    /// Each listed watchtower signs the same `paid` bytes.
    function attest(address[] memory signers, bytes memory paid) internal pure returns (bytes[] memory sigs) {
        sigs = new bytes[](signers.length);
        for (uint256 i = 0; i < signers.length; i++) {
            sigs[i] = sign(signers[i], paid);
        }
    }

    // ------------------------------------------------------------ keys and signatures

    function pubkeyOf(address who) internal pure returns (bytes memory pk) {
        pk = new bytes(Pqc.PUBLIC_KEY_LENGTH);
        bytes32 seed = keccak256(abi.encodePacked("pk", who));
        for (uint256 i = 0; i < 32; i++) {
            pk[i] = seed[i];
        }
    }

    function register(address who) internal {
        MockKeyStatus(KEY_STATUS).setKey(who, pubkeyOf(who), 1, true);
    }

    function sign(address who, bytes memory message) internal pure returns (bytes memory sig) {
        sig = new bytes(Pqc.SIGNATURE_LENGTH);
        bytes32 tag = keccak256(abi.encodePacked(pubkeyOf(who), message));
        for (uint256 i = 0; i < 32; i++) {
            sig[i] = tag[i];
        }
    }

    // ------------------------------------------------------------ messages

    function payment(address debtor, address creditor, uint64 amount)
        internal
        pure
        returns (SetoffCodec.Payment memory)
    {
        return SetoffCodec.Payment(debtor, creditor, amount);
    }

    /// One plan: alice pays bob 5 QOR, carol pays bob 2 QOR.
    function defaultPlan() internal view returns (SetoffCodec.Payment[] memory pays) {
        pays = new SetoffCodec.Payment[](2);
        pays[0] = payment(alice, bob, 5_000_000);
        pays[1] = payment(carol, bob, 2_000_000);
    }

    function statementFor(uint64 epoch, uint64 settleBy, SetoffCodec.Payment[] memory pays)
        internal
        pure
        returns (bytes memory)
    {
        return statementFor(CHAIN, ROLLUP, epoch, settleBy, bytes32(uint256(0xab)), pays);
    }

    function statementFor(
        string memory chain,
        string memory rollup,
        uint64 epoch,
        uint64 settleBy,
        bytes32 obligationsHash,
        SetoffCodec.Payment[] memory pays
    ) internal pure returns (bytes memory) {
        return SetoffCodec.encodeStatement(
            SetoffCodec.Statement(bytes(chain), bytes(rollup), epoch, settleBy, obligationsHash, 7, pays)
        );
    }

    /// The debtor's co-signature court v7 checks: cosign2 over the commitment and image ID of the court's verifier.
    function cosign(address who, bytes memory statement) internal view returns (bytes memory) {
        return cosignFor(court, who, statement);
    }

    /// With the mock verifier: C = 1, no member slots (MockNettingVerifier.cosignMessageOf as `c` reads it).
    function cosignFor(ClearingCourt c, address who, bytes memory statement) internal view returns (bytes memory) {
        address[4] memory none;
        return sign(who, SetoffCodec.cosign2Message(address(c), sha256(statement), 1, none, c.imageId()));
    }

    function paidFor(bytes memory statement, uint8 index, uint64 batchIndex) internal pure returns (bytes memory) {
        return SetoffCodec.encodePaid(SetoffCodec.Paid(sha256(statement), index, batchIndex));
    }

    function deposit(address who, uint256 amount) internal {
        vm.prank(who);
        court.depositMargin{value: amount}(who);
    }

    function withdrawMessage(address member, uint256 amountWei, uint64 nonce) internal view returns (bytes memory) {
        return SetoffCodec.withdrawMessage(bytes(CHAIN), bytes(ROLLUP), address(court), member, amountWei, nonce);
    }

    /// The member signs; any EVM account (here `mallory`) relays it.
    function requestWithdrawalFor(address member, uint256 amountWei) internal {
        uint64 nonce = court.withdrawNonce(member);
        bytes memory sig = sign(member, withdrawMessage(member, amountWei, nonce));
        vm.prank(mallory);
        court.requestWithdrawal(member, amountWei, nonce, sig);
    }

    function bondOutMessage(uint256 amountWei, uint64 nonce) internal view returns (bytes memory) {
        return SetoffCodec.bondOutMessage(bytes(CHAIN), bytes(ROLLUP), address(court), amountWei, nonce);
    }
}

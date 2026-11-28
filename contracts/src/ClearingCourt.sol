// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pqc} from "./Pqc.sol";
import {SetoffCodec} from "./SetoffCodec.sol";

/// @title ClearingCourt
/// @notice Margin and disputes for one Setoff clearing rollup (docs/PROTOCOL.md §5).
/// @dev The court never sees an obligation. It acts only on ML-DSA-87 signatures, checked with the
///      `pqcVerify` precompile against the keys `pqcKeyStatus` returns (registered, proven by possession):
///      the operator's statement, the debtor's co-signature, a quorum of watchtowers' payment attestations, and the
///      members' and operator's withdrawal requests. Members are native (coin-type 118) accounts that cannot send
///      EVM transactions, so no action depends on `msg.sender`: any relayer submits, and money only ever leaves to
///      the member's or operator's own address (the same 20 bytes as its `qor1` address).
contract ClearingCourt {
    using SetoffCodec for bytes;

    /// @notice uqor (6 decimals, statement amounts) to wei (18 decimals, EVM value).
    uint256 public constant UQOR_TO_WEI = 1e12;

    enum ClaimStatus {
        None,
        Open,
        Cancelled,
        Executed
    }

    struct Claim {
        bytes32 statementHash;
        uint8 index;
        uint64 epoch;
        address debtor;
        address creditor;
        uint256 amountWei;
        uint64 unlockAt;
        ClaimStatus status;
        uint256 paidWei;
    }

    struct PendingWithdrawal {
        uint256 amount;
        uint64 readyAt;
    }

    bytes public chainId;
    bytes public rollupId;
    bytes32 private immutable chainIdHash;
    bytes32 private immutable rollupIdHash;
    address public immutable operator;
    /// @notice Most watchtowers a court can bind.
    uint256 public constant MAX_WATCHTOWERS = 8;
    address[] private watchtowerList;
    mapping(address => bool) public isWatchtower;
    /// @notice Distinct watchtower attestations needed to disprove a claim.
    uint8 public immutable quorum;
    uint64 public immutable disputeWindow;
    uint64 public immutable withdrawalDelay;

    uint256 public bond;
    uint256 public totalMargin;
    mapping(address => uint256) public marginOf;
    mapping(address => PendingWithdrawal) public pendingWithdrawalOf;
    mapping(address => uint256) public openClaimsOf;
    mapping(address => uint64) public withdrawNonce;
    uint64 public bondNonce;
    PendingWithdrawal public pendingBondWithdrawal;
    mapping(bytes32 => Claim) private claims;

    uint256 private locked = 1;

    event MarginDeposited(address indexed member, address indexed from, uint256 amount, uint256 margin);
    event WithdrawalRequested(address indexed member, uint256 amount, uint64 readyAt);
    event MarginWithdrawn(address indexed member, uint256 amount, uint256 margin);
    event OperatorBonded(address indexed from, uint256 amount, uint256 bond);
    event BondWithdrawalRequested(uint256 amount, uint64 readyAt);
    event BondWithdrawn(uint256 amount, uint256 bond);
    event EquivocationSlashed(uint64 indexed epoch, bytes32 statementA, bytes32 statementB, address indexed reporter, uint256 amount);
    event ClaimOpened(
        bytes32 indexed claimId,
        bytes32 indexed statementHash,
        uint8 index,
        uint64 epoch,
        address indexed debtor,
        address creditor,
        uint256 amountWei,
        uint64 unlockAt
    );
    event ClaimDisproved(bytes32 indexed claimId, uint64 batchIndex, address by);
    event ClaimExecuted(bytes32 indexed claimId, address indexed creditor, uint256 paidWei, uint256 shortfallWei);

    error WrongChain();
    error WrongRollup();
    error ZeroAmount();
    error InsufficientMargin();
    error NoPendingWithdrawal();
    error WithdrawalNotReady(uint64 readyAt);
    error OpenClaims(uint256 count);
    error NotEquivocation();
    error NoBond();
    error BadOperatorSignature();
    error BadCosignature();
    error BadAttestation(address signer);
    error NotWatchtower(address signer);
    error DuplicateSigner(address signer);
    error QuorumNotMet(uint256 signers, uint8 quorum);
    error LengthMismatch();
    error BadWatchtowerSet();
    error BadQuorum();
    error IndexOutOfRange();
    error BadMemberSignature();
    error BadNonce(uint64 expected);
    error InsufficientBond();
    error TooEarly(uint64 settleBy);
    error ClaimExists(bytes32 claimId);
    error ClaimNotOpen(bytes32 claimId);
    error AttestationMismatch();
    error DisputeWindowOpen(uint64 unlockAt);
    error TransferFailed();
    error Reentrancy();
    error DirectTransfer();

    modifier nonReentrant() {
        if (locked != 1) revert Reentrancy();
        locked = 2;
        _;
        locked = 1;
    }

    constructor(
        string memory chainId_,
        string memory rollupId_,
        address operator_,
        address[] memory watchtowers_,
        uint8 quorum_,
        uint64 disputeWindow_,
        uint64 withdrawalDelay_
    ) {
        chainId = bytes(chainId_);
        rollupId = bytes(rollupId_);
        chainIdHash = keccak256(bytes(chainId_));
        rollupIdHash = keccak256(bytes(rollupId_));
        operator = operator_;
        uint256 n = watchtowers_.length;
        if (n == 0 || n > MAX_WATCHTOWERS) revert BadWatchtowerSet();
        for (uint256 i = 0; i < n; i++) {
            address w = watchtowers_[i];
            if (w == address(0) || isWatchtower[w]) revert BadWatchtowerSet();
            isWatchtower[w] = true;
            watchtowerList.push(w);
        }
        if (quorum_ == 0 || quorum_ > n) revert BadQuorum();
        quorum = quorum_;
        disputeWindow = disputeWindow_;
        withdrawalDelay = withdrawalDelay_;
    }

    receive() external payable {
        revert DirectTransfer();
    }

    // ---------------------------------------------------------------- margin

    /// @notice Adds `msg.value` to `member`'s margin. Anyone may fund it.
    function depositMargin(address member) external payable {
        if (msg.value == 0) revert ZeroAmount();
        marginOf[member] += msg.value;
        totalMargin += msg.value;
        emit MarginDeposited(member, msg.sender, msg.value, marginOf[member]);
    }

    /// @notice Starts the delay after which `amountWei` of `member`'s margin can leave. Replaces an earlier request.
    /// @param sig The member's ML-DSA-87 signature over `SetoffCodec.withdrawMessage` (§3.8) with `nonce`.
    function requestWithdrawal(address member, uint256 amountWei, uint64 nonce, bytes calldata sig) external {
        if (amountWei == 0) revert ZeroAmount();
        if (amountWei > marginOf[member]) revert InsufficientMargin();
        uint64 expected = withdrawNonce[member];
        if (nonce != expected) revert BadNonce(expected);
        bytes memory message = SetoffCodec.withdrawMessage(chainId, rollupId, address(this), member, amountWei, nonce);
        if (!Pqc.verifyBy(member, sig, message)) revert BadMemberSignature();
        withdrawNonce[member] = expected + 1;
        uint64 readyAt = uint64(block.timestamp) + withdrawalDelay;
        pendingWithdrawalOf[member] = PendingWithdrawal(amountWei, readyAt);
        emit WithdrawalRequested(member, amountWei, readyAt);
    }

    /// @notice Pays `member` its requested margin once the delay has passed and no claim against it is open.
    ///         Anyone may trigger it; the money goes to `member`.
    function withdrawMargin(address member) external nonReentrant {
        PendingWithdrawal memory w = pendingWithdrawalOf[member];
        if (w.amount == 0) revert NoPendingWithdrawal();
        if (block.timestamp < w.readyAt) revert WithdrawalNotReady(w.readyAt);
        uint256 open = openClaimsOf[member];
        if (open != 0) revert OpenClaims(open);
        uint256 amount = w.amount < marginOf[member] ? w.amount : marginOf[member];
        delete pendingWithdrawalOf[member];
        marginOf[member] -= amount;
        totalMargin -= amount;
        emit MarginWithdrawn(member, amount, marginOf[member]);
        _send(member, amount);
    }

    // ---------------------------------------------------------------- operator bond

    /// @notice Adds `msg.value` to the operator's bond, forfeited to whoever proves an equivocation. Anyone may fund it.
    function bondOperator() external payable {
        if (msg.value == 0) revert ZeroAmount();
        bond += msg.value;
        emit OperatorBonded(msg.sender, msg.value, bond);
    }

    /// @notice Starts the delay after which `amountWei` of bond can return to the operator. The bond stays slashable
    ///         in full until it has left.
    /// @param sig The operator's ML-DSA-87 signature over `SetoffCodec.bondOutMessage` (§3.8) with `nonce`.
    function requestBondWithdrawal(uint256 amountWei, uint64 nonce, bytes calldata sig) external {
        if (amountWei == 0) revert ZeroAmount();
        if (amountWei > bond) revert InsufficientBond();
        uint64 expected = bondNonce;
        if (nonce != expected) revert BadNonce(expected);
        bytes memory message = SetoffCodec.bondOutMessage(chainId, rollupId, address(this), amountWei, nonce);
        if (!Pqc.verifyBy(operator, sig, message)) revert BadOperatorSignature();
        bondNonce = expected + 1;
        uint64 readyAt = uint64(block.timestamp) + withdrawalDelay;
        pendingBondWithdrawal = PendingWithdrawal(amountWei, readyAt);
        emit BondWithdrawalRequested(amountWei, readyAt);
    }

    /// @notice Returns the requested bond to the operator after the delay. Anyone may trigger it.
    function withdrawBond() external nonReentrant {
        PendingWithdrawal memory w = pendingBondWithdrawal;
        if (w.amount == 0) revert NoPendingWithdrawal();
        if (block.timestamp < w.readyAt) revert WithdrawalNotReady(w.readyAt);
        uint256 amount = w.amount < bond ? w.amount : bond;
        delete pendingBondWithdrawal;
        bond -= amount;
        emit BondWithdrawn(amount, bond);
        if (amount != 0) _send(operator, amount);
    }

    /// @notice Two different statements signed by the operator for the same chain, rollup and epoch.
    function slashEquivocation(bytes calldata statementA, bytes calldata sigA, bytes calldata statementB, bytes calldata sigB)
        external
        nonReentrant
    {
        SetoffCodec.Statement memory a = SetoffCodec.parseStatement(statementA);
        SetoffCodec.Statement memory b = SetoffCodec.parseStatement(statementB);
        _checkScope(a);
        _checkScope(b);
        bytes32 hashA = sha256(statementA);
        bytes32 hashB = sha256(statementB);
        if (a.epoch != b.epoch || hashA == hashB) revert NotEquivocation();
        uint256 amount = bond;
        if (amount == 0) revert NoBond();
        bytes memory key = Pqc.keyOf(operator);
        if (!Pqc.verify(key, sigA, statementA) || !Pqc.verify(key, sigB, statementB)) revert BadOperatorSignature();
        bond = 0;
        delete pendingBondWithdrawal;
        emit EquivocationSlashed(a.epoch, hashA, hashB, msg.sender, amount);
        _send(msg.sender, amount);
    }

    // ---------------------------------------------------------------- claims

    /// @notice Opens a claim for payment `index` on the debtor's margin after `settleBy`. Anyone may submit it
    ///         (members cannot send EVM transactions); the payout always goes to the payment's creditor.
    function claim(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        external
        returns (bytes32 claimId)
    {
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        _checkScope(st);
        if (index >= st.payments.length) revert IndexOutOfRange();
        SetoffCodec.Payment memory pay = st.payments[index];
        if (block.timestamp <= st.settleBy) revert TooEarly(st.settleBy);

        bytes32 statementHash = sha256(statement);
        claimId = claimIdOf(statementHash, index);
        if (claims[claimId].status != ClaimStatus.None) revert ClaimExists(claimId);

        if (!Pqc.verifyBy(operator, operatorSig, statement)) revert BadOperatorSignature();
        if (!Pqc.verifyBy(pay.debtor, debtorCosig, SetoffCodec.cosignMessage(statementHash))) revert BadCosignature();

        uint64 unlockAt = uint64(block.timestamp) + disputeWindow;
        uint256 amountWei = uint256(pay.amount) * UQOR_TO_WEI;
        claims[claimId] = Claim({
            statementHash: statementHash,
            index: index,
            epoch: st.epoch,
            debtor: pay.debtor,
            creditor: pay.creditor,
            amountWei: amountWei,
            unlockAt: unlockAt,
            status: ClaimStatus.Open,
            paidWei: 0
        });
        openClaimsOf[pay.debtor] += 1;
        emit ClaimOpened(claimId, statementHash, index, st.epoch, pay.debtor, pay.creditor, amountWei, unlockAt);
    }

    /// @notice Cancels a claim with `quorum` distinct watchtowers' attestations that the payment settled on the
    ///         ledger: each signs the same `paid` bytes (§3.6). Any invalid signature, non-watchtower or repeated
    ///         signer reverts.
    function disprove(bytes32 claimId, bytes calldata paid, address[] calldata signers, bytes[] calldata sigs) external {
        Claim storage c = claims[claimId];
        if (c.status != ClaimStatus.Open) revert ClaimNotOpen(claimId);
        if (signers.length != sigs.length) revert LengthMismatch();
        if (signers.length < quorum) revert QuorumNotMet(signers.length, quorum);
        SetoffCodec.Paid memory pd = SetoffCodec.parsePaid(paid);
        if (pd.statementHash != c.statementHash || pd.index != c.index) revert AttestationMismatch();
        for (uint256 i = 0; i < signers.length; i++) {
            address s = signers[i];
            if (!isWatchtower[s]) revert NotWatchtower(s);
            for (uint256 j = 0; j < i; j++) {
                if (signers[j] == s) revert DuplicateSigner(s);
            }
            if (!Pqc.verifyBy(s, sigs[i], paid)) revert BadAttestation(s);
        }
        c.status = ClaimStatus.Cancelled;
        openClaimsOf[c.debtor] -= 1;
        emit ClaimDisproved(claimId, pd.batchIndex, msg.sender);
    }

    /// @notice Pays an undisputed claim from the debtor's margin, up to the amount.
    function execute(bytes32 claimId) external nonReentrant {
        Claim storage c = claims[claimId];
        if (c.status != ClaimStatus.Open) revert ClaimNotOpen(claimId);
        if (block.timestamp < c.unlockAt) revert DisputeWindowOpen(c.unlockAt);
        uint256 available = marginOf[c.debtor];
        uint256 pay = c.amountWei < available ? c.amountWei : available;
        c.status = ClaimStatus.Executed;
        c.paidWei = pay;
        openClaimsOf[c.debtor] -= 1;
        marginOf[c.debtor] = available - pay;
        totalMargin -= pay;
        emit ClaimExecuted(claimId, c.creditor, pay, c.amountWei - pay);
        if (pay != 0) _send(c.creditor, pay);
    }

    // ---------------------------------------------------------------- views

    function claimIdOf(bytes32 statementHash, uint8 index) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(statementHash, index));
    }

    /// @notice The watchtowers whose attestations count, in constructor order.
    function watchtowers() external view returns (address[] memory) {
        return watchtowerList;
    }

    function getClaim(bytes32 claimId) external view returns (Claim memory) {
        return claims[claimId];
    }

    // ---------------------------------------------------------------- internal

    function _checkScope(SetoffCodec.Statement memory st) private view {
        if (keccak256(st.chainId) != chainIdHash) revert WrongChain();
        if (keccak256(st.rollupId) != rollupIdHash) revert WrongRollup();
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

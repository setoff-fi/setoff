// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pqc} from "./Pqc.sol";
import {SetoffCodec} from "./SetoffCodec.sol";
import {INettingVerifierV2} from "./INettingVerifier.sol";
import {IMemberKeys} from "./MemberKeys.sol";

/// @notice What court v10 reads from NettingVerifierV5 beyond V2's views: its MemberKeys and its key store.
interface INettingVerifierV5 is INettingVerifierV2 {
    function memberKeys() external view returns (address);

    function keyOfHash(bytes32 keyHash) external view returns (bytes memory);

    function signatures() external view returns (address);
}

/// @notice What court v10 checks of the verifier's DebtorSignatures: it judges keys for this court, chain and rollup.
interface IDebtorSignaturesScope {
    function court() external view returns (address);

    function chainId() external view returns (string memory);

    function rollupId() external view returns (string memory);
}

/// @title ClearingCourtV10
/// @notice Margin and disputes for one Setoff clearing rollup (docs/PROTOCOL.md §5): ClearingCourt (v7–v9) with keys
///         judged by MemberKeys instead of pinned forever. Every signature this court checks (the operator's statement
///         and bond-out, a debtor's cosign3, a member's withdrawal, a watchtower's payment attestation) is judged
///         against `MemberKeys.keyHashFor(this court, account, epoch, provenAt)`: the account's first key here (pinned
///         on first use, as before, and read by MemberKeys as its base) until a rotation recorded in MemberKeys takes
///         effect, the rotated key from its effective epoch on. A statement's signatures are judged for its epoch and,
///         once proven, for the time it was proven, so a rotation cannot void what the old key signed; requests without
///         an epoch (withdrawals, bond-out) use the latest key. A key the registry no longer returns is read from the
///         verifier's key store (NettingVerifierV5.keyOfHash). The verifier is NettingVerifierV5 (every obligation's
///         debtor signature checked on chain) and must use the same MemberKeys.
/// @dev The court never sees an obligation. It acts only on ML-DSA-87 signatures, checked with the
///      `pqcVerify` precompile against the keys `pqcKeyStatus` returns (registered, proven by possession):
///      the operator's statement, the debtor's co-signature, a quorum of watchtowers' payment attestations, and the
///      members' and operator's withdrawal requests. Members are native (coin-type 118) accounts that cannot send
///      EVM transactions, so no action depends on `msg.sender`: any relayer submits, and money only ever leaves to
///      the member's or operator's own address (the same 20 bytes as its `qor1` address).
///      v4 (after the 28 Nov red-team round): keys are pinned on first use (a later key rotation cannot void a
///      claim or a slash), a debtor's margin can be locked until its claim window closes, claims expire, the
///      co-signature names this court, an equivocation slash burns 90%, and creditors pull their payouts.
///      v6: `lock` and `claim` require the statement's netting to be proven on chain: the NettingVerifier fixed at
///      deployment must have verified the epoch's netting STARK for exactly these statement bytes (§3.13).
///      v7: the verifier is NettingVerifierV2, which proves a statement only with every listed member's cosign2
///      (§3.5) over the commitment C and the ordered member list; the debtor's co-signature this court checks is that
///      same cosign2 (the verifier's `cosignMessageOf`, built from the proven record), so the v4 form is refused. The
///      constructor requires the verifier to name this court and to have this court's operator, chain and rollup.
contract ClearingCourtV10 {
    using SetoffCodec for bytes;

    /// @notice uqor (6 decimals, statement amounts) to wei (18 decimals, EVM value).
    uint256 public constant UQOR_TO_WEI = 1e12;
    /// @notice Where 90% of a slashed bond goes, so an operator gains nothing by reporting its own equivocation.
    address public constant BURN = 0x000000000000000000000000000000000000dEaD;
    /// @notice The reporter's share of a slashed bond, in percent.
    uint256 public constant REPORTER_SHARE_PERCENT = 10;

    enum ClaimStatus {
        None,
        Open,
        Cancelled,
        Executed
    }

    struct Lock {
        address debtor;
        uint256 amountWei;
        uint64 until;
        bool released;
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
    /// @notice A payment can be claimed only in (settleBy, settleBy + claimWindow].
    uint64 public immutable claimWindow;
    /// @notice The first epoch this court accepts (v5). Statements of earlier epochs, signed before the court existed,
    ///         can neither be claimed nor slash its bond: old evidence cannot be replayed against a new bond.
    uint64 public immutable firstEpoch;
    /// @notice The verifier whose `proven` record `lock` and `claim` require (v6; NettingVerifierV2 since v7).
    INettingVerifierV5 public immutable nettingVerifier;
    /// @notice The key registry every signature here is judged by (docs/PROTOCOL.md §3.14).
    IMemberKeys public immutable memberKeys;
    /// @notice The epoch argument for requests that have none (withdrawals, bond-out): the latest key.
    uint64 internal constant NOW_EPOCH = type(uint64).max;
    /// @notice The RISC Zero image ID the co-signatures name (read from the verifier at deployment, v7).
    bytes32 public immutable imageId;

    uint256 public bond;
    uint256 public totalMargin;
    mapping(address => uint256) public marginOf;
    mapping(address => PendingWithdrawal) public pendingWithdrawalOf;
    mapping(address => uint256) public openClaimsOf;
    mapping(address => uint64) public withdrawNonce;
    uint64 public bondNonce;
    PendingWithdrawal public pendingBondWithdrawal;
    mapping(bytes32 => Claim) private claims;
    /// @notice keccak256 of the ML-DSA-87 key each account signs with here, pinned on first use.
    mapping(address => bytes32) public keyHashOf;
    /// @notice Margin cannot leave before this time (set by `lock`).
    mapping(address => uint64) public lockedUntil;
    /// @notice Margin locked by co-signed payments that may still be claimed (v5): only this much is frozen, the rest
    ///         of the margin can leave.
    mapping(address => uint256) public lockedAmountOf;
    /// @dev Per payment (claim id): the amount it locks and until when. Released with `release`.
    mapping(bytes32 => Lock) public lockOf;
    /// @notice Epochs whose equivocation was already slashed (v5): an epoch's evidence slashes once.
    mapping(uint64 => bool) public equivocationSlashed;
    /// @notice Executed claims credited to creditors, paid out by `withdrawOwed`.
    mapping(address => uint256) public owed;
    uint256 public totalOwed;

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
    event KeyPinned(address indexed account, bytes32 keyHash);
    event MarginLocked(address indexed debtor, bytes32 indexed statementHash, uint8 index, uint64 until);
    event OwedWithdrawn(address indexed creditor, uint256 amount);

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
    error KeyChanged(address account);
    error ClaimWindowClosed(uint64 deadline);
    error MarginIsLocked(uint64 until);
    error NothingOwed();
    error EpochBeforeCourt(uint64 epoch, uint64 firstEpoch);
    error AlreadySlashed(uint64 epoch);
    error LockActive(uint64 until);
    error NoLock(bytes32 claimId);
    error NettingNotProven(bytes32 statementHash);
    error NoNettingVerifier();
    error VerifierNamesAnotherCourt(address court);
    error VerifierConfigMismatch();
    error MemberKeysMismatch();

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
        uint64 withdrawalDelay_,
        uint64 claimWindow_,
        uint64 firstEpoch_,
        INettingVerifierV5 nettingVerifier_,
        IMemberKeys memberKeys_
    ) {
        if (address(nettingVerifier_) == address(0)) revert NoNettingVerifier();
        nettingVerifier = nettingVerifier_;
        if (nettingVerifier_.memberKeys() != address(memberKeys_)) revert MemberKeysMismatch();
        {
            IDebtorSignaturesScope s = IDebtorSignaturesScope(nettingVerifier_.signatures());
            if (s.court() != address(this) || keccak256(bytes(s.chainId())) != keccak256(bytes(chainId_)) || keccak256(bytes(s.rollupId())) != keccak256(bytes(rollupId_))) {
                revert MemberKeysMismatch();
            }
        }
        memberKeys = memberKeys_;
        imageId = nettingVerifier_.imageId();
        chainId = bytes(chainId_);
        rollupId = bytes(rollupId_);
        chainIdHash = keccak256(bytes(chainId_));
        rollupIdHash = keccak256(bytes(rollupId_));
        operator = operator_;
        _pin(operator_);
        uint256 n = watchtowers_.length;
        if (n == 0 || n > MAX_WATCHTOWERS) revert BadWatchtowerSet();
        for (uint256 i = 0; i < n; i++) {
            address w = watchtowers_[i];
            if (w == address(0) || isWatchtower[w]) revert BadWatchtowerSet();
            isWatchtower[w] = true;
            watchtowerList.push(w);
            _pin(w);
        }
        if (quorum_ == 0 || quorum_ > n) revert BadQuorum();
        // v7: the verifier is this court's (audit L-2)
        address named = nettingVerifier_.court();
        if (named != address(this)) revert VerifierNamesAnotherCourt(named);
        if (
            nettingVerifier_.operator() != operator_ || keccak256(bytes(nettingVerifier_.chainId())) != keccak256(bytes(chainId_))
                || keccak256(bytes(nettingVerifier_.rollupId())) != keccak256(bytes(rollupId_))
        ) revert VerifierConfigMismatch();
        quorum = quorum_;
        disputeWindow = disputeWindow_;
        withdrawalDelay = withdrawalDelay_;
        claimWindow = claimWindow_;
        firstEpoch = firstEpoch_;
    }

    receive() external payable {
        revert DirectTransfer();
    }

    // ---------------------------------------------------------------- margin

    /// @notice Adds `msg.value` to `member`'s margin. Anyone may fund it.
    function depositMargin(address member) external payable {
        if (msg.value == 0) revert ZeroAmount();
        if (keyHashOf[member] == bytes32(0)) _pin(member);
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
        if (!_verifyAt(member, NOW_EPOCH, 0, sig, message)) revert BadMemberSignature();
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
        // v5: only the margin locked by co-signed payments stays; the rest of the request is paid.
        uint256 m = marginOf[member];
        uint256 lockedAmt = lockedAmountOf[member];
        uint256 free = m > lockedAmt ? m - lockedAmt : 0;
        uint256 amount = w.amount < free ? w.amount : free;
        if (amount == 0) revert MarginIsLocked(lockedUntil[member]);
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
        if (!_verifyAt(operator, NOW_EPOCH, 0, sig, message)) revert BadOperatorSignature();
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

    /// @notice Two different statements signed by the operator for the same chain, rollup and epoch. The reporter
    ///         gets 10% of the bond and 90% is burned, so the operator gains nothing by reporting itself.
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
        if (equivocationSlashed[a.epoch]) revert AlreadySlashed(a.epoch);
        uint256 amount = bond;
        if (amount == 0) revert NoBond();
        if (!_verifyAt(operator, a.epoch, 0, sigA, statementA) || !_verifyAt(operator, b.epoch, 0, sigB, statementB)) revert BadOperatorSignature();
        bond = 0;
        equivocationSlashed[a.epoch] = true;
        delete pendingBondWithdrawal;
        uint256 reward = (amount * REPORTER_SHARE_PERCENT) / 100;
        emit EquivocationSlashed(a.epoch, hashA, hashB, msg.sender, amount);
        _send(msg.sender, reward);
        _send(BURN, amount - reward);
    }

    // ---------------------------------------------------------------- claims

    /// @notice Locks the debtor's margin until the payment's claim window closes, so it cannot leave before a
    ///         creditor is able to claim. Anyone may call it once the debtor has co-signed (creditors or the
    ///         watchtowers do it right after the co-signatures).
    function lock(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        external
        returns (uint64 until)
    {
        (SetoffCodec.Statement memory st, SetoffCodec.Payment memory pay, bytes32 statementHash) =
            _checkPayment(statement, operatorSig, debtorCosig, index);
        until = st.settleBy + claimWindow;
        if (block.timestamp > until) revert ClaimWindowClosed(until);
        bytes32 id = claimIdOf(statementHash, index);
        if (lockOf[id].until == 0) {
            uint256 amountWei = uint256(pay.amount) * UQOR_TO_WEI;
            lockOf[id] = Lock(pay.debtor, amountWei, until, false);
            lockedAmountOf[pay.debtor] += amountWei;
        }
        if (until > lockedUntil[pay.debtor]) lockedUntil[pay.debtor] = until;
        emit MarginLocked(pay.debtor, statementHash, index, until);
    }

    /// @notice Releases a payment's lock once its claim window has closed with no claim open, or once its claim was
    ///         cancelled or executed. Anyone may call it.
    function release(bytes32 claimId) external {
        Lock storage l = lockOf[claimId];
        if (l.until == 0 || l.released) revert NoLock(claimId);
        ClaimStatus s = claims[claimId].status;
        if (s == ClaimStatus.Open || (s == ClaimStatus.None && block.timestamp <= l.until)) revert LockActive(l.until);
        l.released = true;
        lockedAmountOf[l.debtor] -= l.amountWei;
    }

    /// @notice Opens a claim for payment `index` on the debtor's margin, in (settleBy, settleBy + claimWindow].
    ///         Anyone may submit it (members cannot send EVM transactions); the payout is credited to the creditor.
    function claim(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        external
        returns (bytes32 claimId)
    {
        (SetoffCodec.Statement memory st, SetoffCodec.Payment memory pay, bytes32 statementHash) =
            _checkPayment(statement, operatorSig, debtorCosig, index);
        if (block.timestamp <= st.settleBy) revert TooEarly(st.settleBy);
        uint64 deadline = st.settleBy + claimWindow;
        if (block.timestamp > deadline) revert ClaimWindowClosed(deadline);

        claimId = claimIdOf(statementHash, index);
        if (claims[claimId].status != ClaimStatus.None) revert ClaimExists(claimId);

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
            if (!_verifyAt(s, c.epoch, 0, sigs[i], paid)) revert BadAttestation(s);
        }
        c.status = ClaimStatus.Cancelled;
        openClaimsOf[c.debtor] -= 1;
        emit ClaimDisproved(claimId, pd.batchIndex, msg.sender);
    }

    /// @notice Settles an undisputed claim from the debtor's margin, up to the amount, crediting the creditor's
    ///         `owed` balance (pulled with `withdrawOwed`, so a creditor that cannot receive never blocks it).
    function execute(bytes32 claimId) external {
        Claim storage c = claims[claimId];
        if (c.status != ClaimStatus.Open) revert ClaimNotOpen(claimId);
        if (block.timestamp < c.unlockAt) revert DisputeWindowOpen(c.unlockAt);
        Lock storage l = lockOf[claimId];
        if (l.until != 0 && !l.released) {
            l.released = true;
            lockedAmountOf[c.debtor] -= l.amountWei;
        }
        uint256 available = marginOf[c.debtor];
        uint256 pay = c.amountWei < available ? c.amountWei : available;
        c.status = ClaimStatus.Executed;
        c.paidWei = pay;
        openClaimsOf[c.debtor] -= 1;
        marginOf[c.debtor] = available - pay;
        totalMargin -= pay;
        owed[c.creditor] += pay;
        totalOwed += pay;
        emit ClaimExecuted(claimId, c.creditor, pay, c.amountWei - pay);
    }

    /// @notice Pays `creditor` everything executed claims credited to it. Anyone may trigger it.
    function withdrawOwed(address creditor) external nonReentrant {
        uint256 amount = owed[creditor];
        if (amount == 0) revert NothingOwed();
        owed[creditor] = 0;
        totalOwed -= amount;
        emit OwedWithdrawn(creditor, amount);
        _send(creditor, amount);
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

    /// @dev Parses `statement`, checks its scope and payment `index`, that its netting is proven on chain (v6), then
    ///      the operator's signature and the debtor's cosign2 for this court over the proven C (v7), against pinned keys.
    function _checkPayment(bytes calldata statement, bytes calldata operatorSig, bytes calldata debtorCosig, uint8 index)
        private
        returns (SetoffCodec.Statement memory st, SetoffCodec.Payment memory pay, bytes32 statementHash)
    {
        st = SetoffCodec.parseStatement(statement);
        _checkScope(st);
        if (index >= st.payments.length) revert IndexOutOfRange();
        pay = st.payments[index];
        statementHash = sha256(statement);
        (bool proven,,,, uint64 provenAt) = nettingVerifier.proven(statementHash);
        if (!proven) revert NettingNotProven(statementHash);
        if (!_verifyAt(operator, st.epoch, provenAt, operatorSig, statement)) revert BadOperatorSignature();
        if (!_verifyAt(pay.debtor, st.epoch, provenAt, debtorCosig, nettingVerifier.cosignMessageOf(statementHash))) {
            revert BadCosignature();
        }
    }

    /// @dev Pins `account`'s current registered key.
    function _pin(address account) private {
        bytes32 h = keccak256(Pqc.keyOf(account));
        keyHashOf[account] = h;
        emit KeyPinned(account, h);
    }

    /// @dev The key `account` signs with for `epoch` (statement proven at `provenAt`, 0 = judged now), per MemberKeys:
    ///      the first key pinned here (on first use) until a rotation recorded in MemberKeys applies, then the rotated
    ///      key. The key bytes are the registry's when it still returns that key, else the verifier's key store's; a key
    ///      known to neither reverts KeyChanged.
    function _verifyAt(address account, uint64 epoch, uint64 provenAt, bytes memory sig, bytes memory message) private returns (bool) {
        bytes32 h = memberKeys.keyHashFor(address(this), account, epoch, provenAt);
        if (h == bytes32(0)) {
            _pin(account);
            h = keyHashOf[account];
        }
        bytes memory key = Pqc.keyOf(account);
        if (keccak256(key) != h) {
            key = nettingVerifier.keyOfHash(h);
            if (key.length == 0) revert KeyChanged(account);
        }
        return Pqc.verify(key, sig, message);
    }

    function _checkScope(SetoffCodec.Statement memory st) private view {
        if (keccak256(st.chainId) != chainIdHash) revert WrongChain();
        if (keccak256(st.rollupId) != rollupIdHash) revert WrongRollup();
        if (st.epoch < firstEpoch) revert EpochBeforeCourt(st.epoch, firstEpoch);
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

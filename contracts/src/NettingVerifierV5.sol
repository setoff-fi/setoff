// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NettingStarkV5} from "./NettingStarkV5.sol";
import {Pqc} from "./Pqc.sol";
import {SetoffCodec} from "./SetoffCodec.sol";
import {DebtorSignatures, IMemberKeysWrite} from "./DebtorSignatures.sol";

/// @title NettingVerifierV5
/// @notice NettingVerifierV4 (8 trading members, 64 obligations, cosign3, salted leaves, distinct queries, the proof
///         bound to this deployment) on NettingStarkV5, for court v10, with two additions:
///         1. **Every obligation's debtor signature is checked on chain.** The STARK exposes, per obligation slot, the
///            obligation's leaf L = hades(v, x, 0)[0] (v its packed amount and parties, x a hash of its signed body and
///            a blind from the epoch key; docs/PROTOCOL.md §3.2) and its debtor's member slot. A v2 obligation's debtor
///            signs "SETOFF/v2/leaf" | str8 chainId | str8 rollupId | epoch u64 | L with ML-DSA-87; anyone relays those
///            signatures to DebtorSignatures.attestLeaves, which checks each with pqcVerify (0x0a01, through
///            MemberKeys.verifyAt) against the debtor's key for that epoch, and records it. A proof then requires, for every active slot, the
///            attestation of exactly (epoch, debtor of the slot, L of the slot) under the debtor's current key for the
///            epoch, and every active leaf distinct (one signed obligation cannot fill two slots). The obligation itself
///            stays sealed: the chain sees L (hiding without the epoch key) and who the debtor of each slot is.
///         2. **Keys come from MemberKeys** (0x7ea0…6759, docs/PROTOCOL.md §3.14) instead of pins on first use: the
///            operator's, every member's and every debtor's key for an epoch is `keyHashFor(court, account, epoch, 0)`
///            (an account MemberKeys does not know yet is enrolled there first), so a key rotated with
///            MemberKeys.rotate is accepted from its effective epoch and the old one refused from then on. A proven
///            epoch raises the court's MemberKeys epoch floor (`noteEpoch`), so no rotation can take effect at or before
///            it. A key the registry no longer returns (an old key, for an earlier epoch) is read from
///            DebtorSignatures.keyOfHash, filled by anyone with `rememberKey`.
///         What the chain then proves: the netting of the obligations that every member attested to, each obligation
///         signed by its debtor with ML-DSA-87 under the key MemberKeys assigns for the epoch, is correct. Not proven:
///         that the operator relayed every obligation it received (inclusion).
/// @dev Proofs (29,241 words) are staged as data contracts as in V4 and proven with `proveStaged` only (a proof does
///      not fit a transaction's calldata). Debtor signatures (4,627 bytes each) are checked in DebtorSignatures
///      `attestLeaves` transactions (about ten per transaction under the RPC's request size), before `proveStaged`. Every
///      signature is judged in DebtorSignatures (MemberKeys), which keeps this contract under the EVM code-size limit.
contract NettingVerifierV5 {
    uint256 public constant VERSION = 5;
    uint256 public constant MEMBERS = 8;
    uint256 public constant SLOTS = 64;
    uint256 public constant WORDS_PER_CHUNK = 767;

    struct Record {
        uint256 commitment;
        uint64 epoch;
        uint32 count;
        uint64 provenAt;
        bytes32 membersNetsHash;
        address uploader;
        bytes32 stagedId;
        address[8] members;
        /// keccak256(abi.encode(leaves, debtors)) of the proof
        bytes32 leavesHash;
    }

    /// @notice Per obligation slot: its leaf and its debtor's member slot + 1 (both 0 for an inactive slot).
    struct Slots {
        uint256[64] leaves;
        uint256[64] debtors;
    }

    string public chainId;
    string public rollupId;
    address public immutable operator;
    bytes32 public immutable imageId;
    address public immutable court;
    IMemberKeysWrite public immutable memberKeys;
    /// @notice Where every signature is judged and the debtors' leaf signatures are recorded.
    DebtorSignatures public immutable signatures;

    mapping(bytes32 => Record) internal records;
    uint256 public provenCount;

    event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter);

    error WrongScope();
    error AlreadyProven(bytes32 statementHash);
    error PlanMismatch();
    error BadMembers();
    error BadOperatorSignature();
    error NotProven(bytes32 statementHash);
    error MissingMemberSignature(address member);
    error BadMemberSignature(address member);
    error UnexpectedSignature(uint256 slot);
    error InvalidProof();
    error MissingDebtorSignature(uint256 slot, address debtor);
    error DebtorKeyRotated(uint256 slot, address debtor);
    error DuplicateLeaf(uint256 slot);
    error BadSlots(uint256 slot);

    constructor(string memory chainId_, string memory rollupId_, address operator_, bytes32 imageId_, address court_, DebtorSignatures signatures_) {
        imageId = imageId_;
        chainId = chainId_;
        rollupId = rollupId_;
        operator = operator_;
        court = court_;
        signatures = signatures_;
        memberKeys = signatures_.memberKeys();
    }

    // ------------------------------------------------------------ messages

    /// @notice "SETOFF/v1/cosign3" | court | H(statement) | C | members[8] | imageId: what every listed member signs.
    function cosignMessage(bytes32 statementHash, uint256 commitment, address[8] memory members) public view returns (bytes memory) {
        return SetoffCodec.cosign3Message(court, statementHash, commitment, members, imageId);
    }

    function cosignMessageOf(bytes32 statementHash) external view returns (bytes memory) {
        Record storage r = records[statementHash];
        if (r.provenAt == 0) revert NotProven(statementHash);
        return cosignMessage(statementHash, r.commitment, r.members);
    }

    // ------------------------------------------------------------ records

    function proven(bytes32 statementHash) external view returns (bool, uint256 commitment, uint64 epoch, uint32 count, uint64 provenAt) {
        Record storage r = records[statementHash];
        return (r.provenAt != 0, r.commitment, r.epoch, r.count, r.provenAt);
    }

    function provenDetail(bytes32 statementHash)
        external
        view
        returns (address[8] memory members, bytes32 membersNetsHash, address uploader, bytes32 stagedId, bytes32 leavesHash)
    {
        Record storage r = records[statementHash];
        return (r.members, r.membersNetsHash, r.uploader, r.stagedId, r.leavesHash);
    }

    /// @notice A stored key by hash (DebtorSignatures.keyOfHash), for court v10.
    function keyOfHash(bytes32 h) external view returns (bytes memory) {
        return signatures.keyOfHash(h);
    }

    function _verifyAt(address account, uint64 epoch, bytes calldata sig, bytes memory message) internal returns (bool ok) {
        (ok,) = signatures.verifyAt(account, epoch, sig, message);
    }

    // ------------------------------------------------------------ proving

    mapping(address => mapping(bytes32 => address[])) internal chunks;
    mapping(address => mapping(bytes32 => uint256)) public stagedLength;
    mapping(address => mapping(bytes32 => bool)) internal provenFrom;

    event ProofStaged(address indexed uploader, bytes32 indexed id, uint256 length);
    event ProofArchived(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id);
    event ProofUnstaged(address indexed uploader, bytes32 indexed id);

    error StagedFull();
    error CreateFailed();

    function unstage(bytes32 id) external {
        if (provenFrom[msg.sender][id]) revert AlreadyProven(id);
        delete chunks[msg.sender][id];
        stagedLength[msg.sender][id] = 0;
        emit ProofUnstaged(msg.sender, id);
    }

    function stage(bytes32 id, uint256[] calldata words) external {
        uint256 total = stagedLength[msg.sender][id] + words.length;
        if (total > NettingStarkV5.PROOF_WORDS) revert StagedFull();
        address[] storage list = chunks[msg.sender][id];
        for (uint256 i = 0; i < words.length; i += WORDS_PER_CHUNK) {
            uint256 end = i + WORDS_PER_CHUNK < words.length ? i + WORDS_PER_CHUNK : words.length;
            list.push(_write(abi.encodePacked(words[i:end])));
        }
        stagedLength[msg.sender][id] = total;
        emit ProofStaged(msg.sender, id, total);
    }

    function stagedProof(address uploader, bytes32 id) public view returns (uint256[] memory proof) {
        address[] storage list = chunks[uploader][id];
        proof = new uint256[](stagedLength[uploader][id]);
        uint256 dest;
        assembly {
            dest := add(proof, 32)
        }
        for (uint256 i = 0; i < list.length; i++) {
            address a = list[i];
            assembly {
                let size := sub(extcodesize(a), 1)
                extcodecopy(a, dest, 1, size)
                dest := add(dest, size)
            }
        }
    }

    /// @notice `prove` with the proof the caller staged under `id`.
    function proveStaged(
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        Slots calldata slots,
        bytes32 id
    ) external returns (bytes32) {
        return _proveStaged(msg.sender, statement, members, nets, commitment, operatorSignature, memberSigs, slots, id);
    }

    /// @notice `prove` with the proof `uploader` staged under `id` (anyone may submit someone's staged proof: it is
    ///         verified all the same; a probe uses it to record a refusal without staging the proof again).
    function proveStagedFrom(
        address uploader,
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        Slots calldata slots,
        bytes32 id
    ) external returns (bytes32) {
        return _proveStaged(uploader, statement, members, nets, commitment, operatorSignature, memberSigs, slots, id);
    }

    function _proveStaged(
        address uploader,
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        Slots calldata slots,
        bytes32 id
    ) internal returns (bytes32 statementHash) {
        statementHash = _prove(statement, members, nets, commitment, operatorSignature, memberSigs, slots, stagedProof(uploader, id), uploader, id);
        provenFrom[uploader][id] = true;
        emit ProofArchived(statementHash, uploader, id);
    }

    function _write(bytes memory data) private returns (address a) {
        uint256 size = data.length + 1;
        bytes memory init = abi.encodePacked(hex"61", uint16(size), hex"80600a3d393df3", hex"00", data);
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
        if (a == address(0)) revert CreateFailed();
    }

    // ------------------------------------------------------------ the checks

    function _prove(
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        Slots calldata slots,
        uint256[] memory proof,
        address uploader,
        bytes32 stagedId
    ) internal returns (bytes32 statementHash) {
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        if (keccak256(st.chainId) != keccak256(bytes(chainId)) || keccak256(st.rollupId) != keccak256(bytes(rollupId))) {
            revert WrongScope();
        }
        statementHash = sha256(statement);
        if (records[statementHash].provenAt != 0) revert AlreadyProven(statementHash);
        _checkMembers(members, nets);
        _checkPlan(st.payments, members, nets);
        _checkLeaves(st.epoch, st.count, members, slots);
        if (!_verifyAt(operator, st.epoch, operatorSignature, statement)) revert BadOperatorSignature();
        _checkCosignatures(st.epoch, statementHash, commitment, members, memberSigs);
        if (!NettingStarkV5.verify(NettingStarkV5.Public(statementHash, commitment, st.count, nets, members, slots.leaves, slots.debtors), proof)) {
            revert InvalidProof();
        }
        records[statementHash] = Record(
            commitment,
            st.epoch,
            st.count,
            uint64(block.timestamp),
            keccak256(abi.encode(members, nets)),
            uploader,
            stagedId,
            members,
            keccak256(abi.encode(slots.leaves, slots.debtors))
        );
        provenCount++;
        emit NettingProven(statementHash, st.epoch, commitment, st.count, msg.sender);
        // no rotation can take effect at or before a proven epoch
        memberKeys.noteEpoch(court, statementHash);
    }

    /// Every active slot (debtor ≠ 0) names a listed member, carries a leaf no other slot has, and that member's
    /// signature over (epoch, leaf) was attested under its current key for the epoch; `count` slots are active.
    function _checkLeaves(uint64 epoch, uint32 count, address[8] calldata members, Slots calldata slots) internal returns (uint256 active) {
        for (uint256 i = 0; i < SLOTS; i++) {
            uint256 d = slots.debtors[i];
            uint256 leaf = slots.leaves[i];
            if (d == 0) {
                if (leaf != 0) revert BadSlots(i);
                continue;
            }
            if (d > MEMBERS || members[d - 1] == address(0)) revert BadSlots(i);
            for (uint256 j = 0; j < i; j++) {
                if (slots.debtors[j] != 0 && slots.leaves[j] == leaf) revert DuplicateLeaf(i);
            }
            address m = members[d - 1];
            (bytes32 at, bytes32 current) = signatures.attestation(epoch, m, leaf);
            if (at == bytes32(0)) revert MissingDebtorSignature(i, m);
            if (at != current) revert DebtorKeyRotated(i, m);
            active++;
        }
        if (active != count) revert BadSlots(SLOTS);
    }

    function _checkCosignatures(uint64 epoch, bytes32 statementHash, uint256 commitment, address[8] calldata members, bytes[8] calldata sigs) internal {
        bytes memory message = cosignMessage(statementHash, commitment, members);
        for (uint256 i = 0; i < MEMBERS; i++) {
            address m = members[i];
            if (m == address(0)) {
                if (sigs[i].length != 0) revert UnexpectedSignature(i);
                continue;
            }
            if (sigs[i].length == 0) revert MissingMemberSignature(m);
            if (!_verifyAt(m, epoch, sigs[i], message)) revert BadMemberSignature(m);
        }
    }

    function _checkMembers(address[8] calldata members, int256[8] calldata nets) internal pure {
        for (uint256 i = 0; i < MEMBERS; i++) {
            if (nets[i] > int256(uint256(type(uint64).max)) || nets[i] < -int256(uint256(type(uint64).max))) revert BadMembers();
            if (members[i] == address(0)) {
                if (nets[i] != 0) revert BadMembers();
                continue;
            }
            for (uint256 j = 0; j < i; j++) {
                if (members[j] == members[i]) revert BadMembers();
            }
        }
    }

    function _checkPlan(SetoffCodec.Payment[] memory pays, address[8] calldata members, int256[8] calldata nets) internal pure {
        address[8] memory dAddr;
        uint256[8] memory dLeft;
        address[8] memory cAddr;
        uint256[8] memory cLeft;
        uint256 nd;
        uint256 nc;
        for (uint256 i = 0; i < MEMBERS; i++) {
            if (nets[i] < 0) {
                (dAddr[nd], dLeft[nd]) = (members[i], uint256(-nets[i]));
                nd++;
            } else if (nets[i] > 0) {
                (cAddr[nc], cLeft[nc]) = (members[i], uint256(nets[i]));
                nc++;
            }
        }
        _sort(dAddr, dLeft, nd);
        _sort(cAddr, cLeft, nc);
        uint256 i;
        uint256 j;
        uint256 k;
        while (i < nd && j < nc) {
            uint256 amount = dLeft[i] < cLeft[j] ? dLeft[i] : cLeft[j];
            if (k >= pays.length) revert PlanMismatch();
            SetoffCodec.Payment memory pay = pays[k++];
            if (pay.debtor != dAddr[i] || pay.creditor != cAddr[j] || pay.amount != amount) revert PlanMismatch();
            dLeft[i] -= amount;
            cLeft[j] -= amount;
            if (dLeft[i] == 0) i++;
            if (cLeft[j] == 0) j++;
        }
        if (k != pays.length || i != nd || j != nc) revert PlanMismatch();
    }

    function _sort(address[8] memory a, uint256[8] memory v, uint256 n) private pure {
        for (uint256 i = 1; i < n; i++) {
            for (uint256 j = i; j > 0 && uint160(a[j - 1]) > uint160(a[j]); j--) {
                (a[j - 1], a[j]) = (a[j], a[j - 1]);
                (v[j - 1], v[j]) = (v[j], v[j - 1]);
            }
        }
    }
}

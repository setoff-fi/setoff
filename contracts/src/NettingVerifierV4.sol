// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NettingStarkV4} from "./NettingStarkV4.sol";
import {Pqc} from "./Pqc.sol";
import {SetoffCodec} from "./SetoffCodec.sol";

/// @title NettingVerifierV4
/// @notice NettingVerifierV3 (up to 8 trading members and 64 obligations per epoch) on NettingStarkV4: salted Merkle
///         leaves, distinct query positions, and the chain id and this contract's address in the Fiat–Shamir seed
///         (court v9). The members' co-signature is cosign3, naming court v9. It marks a
///         Setoff statement as "netting proven" (docs/PROTOCOL.md §3.13) once all of these hold:
///         1. EVERY listed member co-signed `"SETOFF/v1/cosign3" | court | H(statement) | C | members[8] | imageId`
///            with its ML-DSA-87 key (pqcVerify, key pinned on first use here). A member signs only the C it recomputed
///            itself from the obligations it opened (it holds the epoch key, hence the salt) and only the member list
///            of the opening (its trading members in opening order), so the slots of C mean exactly these addresses; a
///            missing, forged, other-C or relabelled co-signature reverts. The signer set is the non-zero `members`,
///            the same list the STARK and the plan are checked against;
///         2. the operator signed the statement bytes themselves (ML-DSA-87, key pinned at deployment): the signature
///            every member and creditor already holds from the inbox, so anyone can submit the proof;
///         3. the statement's payment plan is exactly the deterministic plan of `nets` (§3.3) and its `count` is the
///            proven count;
///         4. a zero-knowledge STARK (NettingStarkV4: 120 distinct queries, 26 bits of proof of work, 8 member and 64
///            obligation slots, salted leaves, bound to this deployment) shows that `count` obligations, each between two distinct listed members with
///            1 ≤ amount ≤ 10^15 uqor, whose salted Poseidon commitment is C, have per-member nets `nets`. For
///            count ≤ 16, C is the same 16-slot commitment as v1/v2 (and the RISC Zero guest's, §3.12).
///         So what the chain proves is: the netting of the obligations that every member attested to with ML-DSA-87
///         is correct. It does not prove that the operator relayed every obligation it received (inclusion), nor the
///         debtors' signatures on each obligation (members check those).
/// @dev Proofs (27,045 words: 165 + 120 queries × 224) are staged as data contracts (code = 0x00 ‖ words, at most 767 words each) and read back
///      with EXTCODECOPY. The co-signatures (8 × 4,627 bytes at most) travel in proveStaged's calldata.
contract NettingVerifierV4 {
    /// @notice The verifier generation (cosign3 and NettingStarkV4).
    uint256 public constant VERSION = 4;
    uint256 public constant MEMBERS = 8;
    uint256 public constant SLOTS = 64;
    bytes internal constant NETPROOF_PREFIX = "SETOFF/v1/netproof";
    /// @notice Words per staged data contract: 1 + 767·32 = 24,545 bytes of code, under the 24,576-byte limit.
    uint256 public constant WORDS_PER_CHUNK = 767;

    struct Record {
        uint256 commitment;
        uint64 epoch;
        uint32 count;
        uint64 provenAt;
        /// keccak256(abi.encode(members, nets)) of the proof
        bytes32 membersNetsHash;
        /// who staged the proof and under which id (stagedProof(uploader, stagedId) reads it back; 0 for `prove`)
        address uploader;
        bytes32 stagedId;
        address[8] members;
    }

    string public chainId;
    string public rollupId;
    address public immutable operator;
    bytes32 public immutable operatorKeyHash;
    /// @notice The RISC Zero guest image (prover/IMAGE_ID) the netproof and cosign3 signatures name.
    bytes32 public immutable imageId;
    /// @notice The ClearingCourt the members' cosign3 signatures name (court v9, whose constructor checks this).
    address public immutable court;

    /// @notice keccak256 of the ML-DSA-87 key each account signs with here: the operator's at deployment, a member's
    ///         on first use. A rotated key is refused (KeyChanged).
    mapping(address => bytes32) public keyHashOf;
    mapping(bytes32 => Record) internal records;
    uint256 public provenCount;

    event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter);
    event KeyPinned(address indexed account, bytes32 keyHash);

    error WrongScope();
    error AlreadyProven(bytes32 statementHash);
    error PlanMismatch();
    error BadMembers();
    error KeyChanged(address account);
    error BadOperatorSignature();
    error NotProven(bytes32 statementHash);
    error MissingMemberSignature(address member);
    error BadMemberSignature(address member);
    error UnexpectedSignature(uint256 slot);
    error InvalidProof();

    constructor(string memory chainId_, string memory rollupId_, address operator_, bytes32 imageId_, address court_) {
        imageId = imageId_;
        chainId = chainId_;
        rollupId = rollupId_;
        operator = operator_;
        court = court_;
        bytes32 h = keccak256(Pqc.keyOf(operator_));
        operatorKeyHash = h;
        keyHashOf[operator_] = h;
        emit KeyPinned(operator_, h);
    }

    /// @notice "SETOFF/v1/netproof" | H(statement) | C | imageId: the operator's announcement of C (inbox post kind 11),
    ///         which members compare with their own C before co-signing. Not required here (audit M-2).
    function netproofMessage(bytes32 statementHash, uint256 commitment) public view returns (bytes memory) {
        return abi.encodePacked(NETPROOF_PREFIX, statementHash, commitment, imageId);
    }

    /// @notice "SETOFF/v1/cosign3" | court | H(statement) | C | members[8] | imageId: what every listed member signs.
    function cosignMessage(bytes32 statementHash, uint256 commitment, address[8] memory members) public view returns (bytes memory) {
        return SetoffCodec.cosign3Message(court, statementHash, commitment, members, imageId);
    }

    /// @notice The cosign3 message of a proven statement (its C and member list as proven): what court v9 checks the
    ///         debtor's co-signature against.
    function cosignMessageOf(bytes32 statementHash) external view returns (bytes memory) {
        Record storage r = records[statementHash];
        if (r.provenAt == 0) revert NotProven(statementHash);
        return cosignMessage(statementHash, r.commitment, r.members);
    }

    /// @notice Whether the statement with this hash has been proven, and with which commitment.
    function proven(bytes32 statementHash) external view returns (bool, uint256 commitment, uint64 epoch, uint32 count, uint64 provenAt) {
        Record storage r = records[statementHash];
        return (r.provenAt != 0, r.commitment, r.epoch, r.count, r.provenAt);
    }

    /// @notice The rest of a proven statement's record: the member list, H(members, nets), and where its proof is staged.
    function provenDetail(bytes32 statementHash)
        external
        view
        returns (address[8] memory members, bytes32 membersNetsHash, address uploader, bytes32 stagedId)
    {
        Record storage r = records[statementHash];
        return (r.members, r.membersNetsHash, r.uploader, r.stagedId);
    }

    /// @notice The STARK alone (no statement, no signature): for eth_call checks and tests.
    function verifyStark(
        bytes32 statementHash,
        uint256 commitment,
        uint256 count,
        int256[8] calldata nets,
        address[8] calldata members,
        uint256[] calldata proof
    ) external view returns (bool) {
        return NettingStarkV4.verify(NettingStarkV4.Public(statementHash, commitment, count, nets, members), proof);
    }

    /// @notice Verifies everything and records the statement as netting-proven. Anyone may submit.
    /// @param operatorSignature the operator's ML-DSA-87 signature over `statement` (as posted in the inbox).
    /// @param memberSigs one cosign3 signature per member slot, empty for an unused slot.
    function prove(
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        uint256[] calldata proof
    ) external returns (bytes32) {
        return _prove(statement, members, nets, commitment, operatorSignature, memberSigs, proof, address(0), bytes32(0));
    }

    // ------------------------------------------------------------ staged proofs (data contracts)

    mapping(address => mapping(bytes32 => address[])) internal chunks;
    mapping(address => mapping(bytes32 => uint256)) public stagedLength;
    mapping(address => mapping(bytes32 => bool)) internal provenFrom;

    event ProofStaged(address indexed uploader, bytes32 indexed id, uint256 length);
    event ProofArchived(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id);
    event ProofUnstaged(address indexed uploader, bytes32 indexed id);

    error StagedFull();
    error CreateFailed();

    /// @notice Forgets the caller's staged proof `id` (a botched upload can be redone under the same id; audit L-4). The
    ///         data contracts stay on chain; a proof already proven keeps its record, and unstaging it is refused.
    function unstage(bytes32 id) external {
        if (provenFrom[msg.sender][id]) revert AlreadyProven(id);
        delete chunks[msg.sender][id];
        stagedLength[msg.sender][id] = 0;
        emit ProofUnstaged(msg.sender, id);
    }

    /// @notice Appends `words` to the caller's staged proof `id`, as data contracts of at most WORDS_PER_CHUNK words.
    function stage(bytes32 id, uint256[] calldata words) external {
        uint256 total = stagedLength[msg.sender][id] + words.length;
        if (total > NettingStarkV4.PROOF_WORDS) revert StagedFull();
        address[] storage list = chunks[msg.sender][id];
        for (uint256 i = 0; i < words.length; i += WORDS_PER_CHUNK) {
            uint256 end = i + WORDS_PER_CHUNK < words.length ? i + WORDS_PER_CHUNK : words.length;
            list.push(_write(abi.encodePacked(words[i:end])));
        }
        stagedLength[msg.sender][id] = total;
        emit ProofStaged(msg.sender, id, total);
    }

    /// @notice The data contracts holding the caller's staged proof, in order (anyone can eth_getCode them).
    function stagedChunks(address uploader, bytes32 id) external view returns (address[] memory) {
        return chunks[uploader][id];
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
        bytes32 id
    ) external returns (bytes32 statementHash) {
        statementHash = _prove(statement, members, nets, commitment, operatorSignature, memberSigs, stagedProof(msg.sender, id), msg.sender, id);
        provenFrom[msg.sender][id] = true;
        emit ProofArchived(statementHash, msg.sender, id);
    }

    /// Creates a contract whose code is 0x00 ‖ data (the leading STOP makes it inert if called).
    function _write(bytes memory data) private returns (address a) {
        uint256 size = data.length + 1;
        // PUSH2 size, DUP1, PUSH1 10, RETURNDATASIZE, CODECOPY, RETURNDATASIZE, RETURN, then the code itself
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
        bytes memory key = Pqc.keyOf(operator);
        if (keccak256(key) != operatorKeyHash) revert KeyChanged(operator);
        if (!Pqc.verify(key, operatorSignature, statement)) revert BadOperatorSignature();
        _checkCosignatures(statementHash, commitment, members, memberSigs);
        if (!NettingStarkV4.verify(NettingStarkV4.Public(statementHash, commitment, st.count, nets, members), proof)) {
            revert InvalidProof();
        }
        records[statementHash] = Record(
            commitment, st.epoch, st.count, uint64(block.timestamp), keccak256(abi.encode(members, nets)), uploader, stagedId, members
        );
        provenCount++;
        emit NettingProven(statementHash, st.epoch, commitment, st.count, msg.sender);
    }

    /// Every listed member's cosign3 over (court, H(statement), C, members, imageId), against its pinned key; no signature
    /// for an unused slot.
    function _checkCosignatures(bytes32 statementHash, uint256 commitment, address[8] calldata members, bytes[8] calldata sigs) internal {
        bytes memory message = cosignMessage(statementHash, commitment, members);
        for (uint256 i = 0; i < MEMBERS; i++) {
            address m = members[i];
            if (m == address(0)) {
                if (sigs[i].length != 0) revert UnexpectedSignature(i);
                continue;
            }
            if (sigs[i].length == 0) revert MissingMemberSignature(m);
            if (sigs[i].length != Pqc.SIGNATURE_LENGTH || !Pqc.verify(_pinnedKey(m), sigs[i], message)) revert BadMemberSignature(m);
        }
    }

    function _pinnedKey(address account) private returns (bytes memory key) {
        key = Pqc.keyOf(account);
        bytes32 h = keccak256(key);
        bytes32 pinned = keyHashOf[account];
        if (pinned == bytes32(0)) {
            keyHashOf[account] = h;
            emit KeyPinned(account, h);
        } else if (pinned != h) {
            revert KeyChanged(account);
        }
    }

    /// Listed members are distinct; an unused slot (address 0) has a zero net; every |net| fits the statement's u64.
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

    /// The deterministic plan of §3.3 (as in v1 and v2): debtors and creditors by address ascending, pay
    /// min(debt, credit) from the first debtor still owing to the first creditor still owed.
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

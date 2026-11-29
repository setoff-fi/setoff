// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NettingStark} from "./NettingStark.sol";
import {Pqc} from "./Pqc.sol";
import {SetoffCodec} from "./SetoffCodec.sol";

/// @title NettingVerifier
/// @notice Marks a Setoff statement as "netting proven" (docs/PROTOCOL.md §3.13) once three things hold:
///         1. a zero-knowledge STARK (NettingStark) shows that there are `count` obligations, each between two distinct
///            listed members with 1 ≤ amount ≤ 10^15 uqor, whose per-member nets are `nets`, and whose salted Poseidon
///            commitment is `commitment`;
///         2. the statement's payment plan is exactly the deterministic plan of `nets` (§3.3) and its `count` is the
///            proven count, so the plan on chain is the netting of the committed obligations;
///         3. the operator signed `"SETOFF/v1/netproof" | H(statement) | commitment | imageId` with its ML-DSA-87 key
///            (pinned at deployment, checked with pqcVerify), `imageId` being the RISC Zero guest pinned here.
///         What the chain therefore proves: SOME at most 16 well-formed obligations, committed to by `commitment`, net to
///         the public plan. It does not prove that they are the real, debtor-signed obligations behind obligationsHash:
///         that link rests on the operator's ML-DSA-87 signature over the commitment (a wrong one is a signed,
///         attributable lie), on every member recomputing the commitment from the obligations it opened (it holds the
///         epoch key, hence the salt), and on the RISC Zero receipt of §3.12 where one is published (epoch 19: its
///         journal's C equals the one proven here; it binds C to obligationsHash and the plan, not the debtors'
///         signatures). v1 is court v6's; court v7 uses NettingVerifierV2, where every member co-signs C (cosign2).
///         The obligations themselves never reach the chain: the proof reveals nothing about them beyond the nets.
contract NettingVerifier {
    bytes internal constant NETPROOF_PREFIX = "SETOFF/v1/netproof";

    struct Record {
        uint256 commitment;
        uint64 epoch;
        uint32 count;
        uint64 provenAt;
    }

    string public chainId;
    string public rollupId;
    address public immutable operator;
    bytes32 public immutable operatorKeyHash;
    /// @notice The RISC Zero guest image (prover/IMAGE_ID) the operator's netproof signature names.
    bytes32 public immutable imageId;

    mapping(bytes32 => Record) internal records;
    uint256 public provenCount;

    event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint32 count, address submitter);

    error WrongScope();
    error AlreadyProven(bytes32 statementHash);
    error PlanMismatch();
    error BadMembers();
    error KeyChanged();
    error BadOperatorSignature();
    error InvalidProof();

    constructor(string memory chainId_, string memory rollupId_, address operator_, bytes32 imageId_) {
        imageId = imageId_;
        chainId = chainId_;
        rollupId = rollupId_;
        operator = operator_;
        operatorKeyHash = keccak256(Pqc.keyOf(operator_));
    }

    /// @notice The bytes the operator signs to stand behind a commitment:
    ///         "SETOFF/v1/netproof" | H(statement) | C | imageId.
    function netproofMessage(bytes32 statementHash, uint256 commitment) public view returns (bytes memory) {
        return abi.encodePacked(NETPROOF_PREFIX, statementHash, commitment, imageId);
    }

    /// @notice Whether the statement with this hash has been proven, and with which commitment.
    function proven(bytes32 statementHash) external view returns (bool, uint256 commitment, uint64 epoch, uint32 count, uint64 provenAt) {
        Record storage r = records[statementHash];
        return (r.provenAt != 0, r.commitment, r.epoch, r.count, r.provenAt);
    }

    /// @notice The STARK alone (no statement, no signature): for eth_call checks and tests.
    function verifyStark(
        bytes32 statementHash,
        uint256 commitment,
        uint256 count,
        int256[4] calldata nets,
        address[4] calldata members,
        uint256[] calldata proof
    ) external view returns (bool) {
        return NettingStark.verify(NettingStark.Public(statementHash, commitment, count, nets, members), proof);
    }

    /// @notice Verifies everything and records the statement as netting-proven. Anyone may submit.
    function prove(
        bytes calldata statement,
        address[4] calldata members,
        int256[4] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        uint256[] calldata proof
    ) external returns (bytes32) {
        return _prove(statement, members, nets, commitment, operatorSignature, proof);
    }

    // ------------------------------------------------------------ staged proofs
    // A proof is about 150 KB, more than one transaction can carry through the public RPC, so it can be uploaded in
    // chunks first. The chunks stay in storage under (uploader, id): the proof a statement was proven with remains
    // readable on chain (`stagedProof`), so anyone can re-run `verifyStark` on it later.

    mapping(address => mapping(bytes32 => uint256[])) internal staged;

    event ProofStaged(address indexed uploader, bytes32 indexed id, uint256 length);
    event ProofArchived(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id);

    error StagedFull();

    /// @notice Appends `words` to the caller's staged proof `id`.
    function stage(bytes32 id, uint256[] calldata words) external {
        uint256[] storage s = staged[msg.sender][id];
        if (s.length + words.length > NettingStark.PROOF_WORDS) revert StagedFull();
        for (uint256 i = 0; i < words.length; i++) s.push(words[i]);
        emit ProofStaged(msg.sender, id, s.length);
    }

    function stagedProof(address uploader, bytes32 id) external view returns (uint256[] memory) {
        return staged[uploader][id];
    }

    function stagedLength(address uploader, bytes32 id) external view returns (uint256) {
        return staged[uploader][id].length;
    }

    /// @notice `prove` with the proof the caller staged under `id`.
    function proveStaged(
        bytes calldata statement,
        address[4] calldata members,
        int256[4] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        bytes32 id
    ) external returns (bytes32 statementHash) {
        statementHash = _prove(statement, members, nets, commitment, operatorSignature, staged[msg.sender][id]);
        emit ProofArchived(statementHash, msg.sender, id);
    }

    function _prove(
        bytes calldata statement,
        address[4] calldata members,
        int256[4] calldata nets,
        uint256 commitment,
        bytes calldata operatorSignature,
        uint256[] memory proof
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
        if (keccak256(key) != operatorKeyHash) revert KeyChanged();
        if (!Pqc.verify(key, operatorSignature, netproofMessage(statementHash, commitment))) revert BadOperatorSignature();
        if (!NettingStark.verify(NettingStark.Public(statementHash, commitment, st.count, nets, members), proof)) {
            revert InvalidProof();
        }
        records[statementHash] = Record(commitment, st.epoch, st.count, uint64(block.timestamp));
        provenCount++;
        emit NettingProven(statementHash, st.epoch, commitment, st.count, msg.sender);
    }

    /// Listed members are distinct; an unused slot (address 0) has a zero net; every |net| fits the statement's u64.
    function _checkMembers(address[4] calldata members, int256[4] calldata nets) internal pure {
        for (uint256 i = 0; i < 4; i++) {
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

    /// The deterministic plan of §3.3: debtors and creditors by address ascending, pay min(debt, credit) from the first
    /// debtor still owing to the first creditor still owed. It must equal the statement's payments exactly.
    function _checkPlan(SetoffCodec.Payment[] memory pays, address[4] calldata members, int256[4] calldata nets) internal pure {
        address[4] memory dAddr;
        uint256[4] memory dLeft;
        address[4] memory cAddr;
        uint256[4] memory cLeft;
        uint256 nd;
        uint256 nc;
        for (uint256 i = 0; i < 4; i++) {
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

    function _sort(address[4] memory a, uint256[4] memory v, uint256 n) private pure {
        for (uint256 i = 1; i < n; i++) {
            for (uint256 j = i; j > 0 && uint160(a[j - 1]) > uint160(a[j]); j--) {
                (a[j - 1], a[j]) = (a[j], a[j - 1]);
                (v[j - 1], v[j]) = (v[j], v[j - 1]);
            }
        }
    }
}

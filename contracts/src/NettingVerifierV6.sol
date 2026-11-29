// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NettingStarkV6} from "./NettingStarkV6.sol";
import {SetoffCodec} from "./SetoffCodec.sol";
import {DebtorSignatures, IMemberKeysWrite} from "./DebtorSignatures.sol";

/// @title NettingVerifierV6 (PROTOTYPE, not deployed; docs/V6-DESIGN.md)
/// @notice NettingVerifierV5's checks (8 trading members, 64 obligations, the operator's statement signature, keys from
///         MemberKeys through DebtorSignatures, staged proofs bound to this deployment) on NettingStarkV6, with:
///         1. **No obligation's debtor is public.** V5 took, per obligation slot, its leaf and its debtor, and required
///            the debtor's attested ML-DSA-87 signature over that leaf. V6 takes instead one debt-set root per member
///            slot, R_m (two Stark252 elements): a salted rate-1 Poseidon sponge over the member's own obligations in
///            slot order. The STARK proves that every active slot's value is absorbed into its debtor's root and into
///            no other, without saying which slot is whose. Every listed member signs, with ML-DSA-87, one cosign6
///            message carrying C and all eight roots, so the chain checks one signature per member, covering that
///            member's debt set (no `attestLeaves` transactions).
///         2. **C is two field elements** (rate-1, capacity-2 sponge), so neither C nor a root binds below Keccak-256.
///         The court reads the same views as from V5 (`proven`, `cosignMessageOf`, `memberKeys`, `signatures`,
///         `keyOfHash`), so court v11 is ClearingCourtV10's code deployed against this verifier.
contract NettingVerifierV6 {
    uint256 public constant VERSION = 6;
    uint256 public constant MEMBERS = 8;
    uint256 public constant SLOTS = 64;
    uint256 public constant WORDS_PER_CHUNK = 767;
    bytes internal constant COSIGN6_PREFIX = "SETOFF/v6/cosign";

    struct Record {
        uint256 commitment;
        uint256 commitment1;
        uint64 epoch;
        uint32 count;
        uint64 provenAt;
        bytes32 membersNetsHash;
        address uploader;
        bytes32 stagedId;
        address[8] members;
        uint256[16] roots;
    }

    string public chainId;
    string public rollupId;
    address public immutable operator;
    bytes32 public immutable imageId;
    address public immutable court;
    IMemberKeysWrite public immutable memberKeys;
    /// @notice Where every signature is judged (DebtorSignatures, reused as is; its attestLeaves is unused by V6).
    DebtorSignatures public immutable signatures;

    mapping(bytes32 => Record) internal records;
    uint256 public provenCount;

    event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint256 commitment1, uint32 count, address submitter);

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
    error StagedFull();
    error CreateFailed();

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

    /// @notice "SETOFF/v6/cosign" | court | H(statement) | C0 | C1 | members[8] | roots[16] | imageId (796 bytes):
    ///         what every listed member signs; it covers the member's own debt-set root and C.
    function cosignMessage(bytes32 statementHash, uint256[2] memory c, address[8] memory members, uint256[16] memory roots)
        public
        view
        returns (bytes memory)
    {
        bytes memory ms = abi.encodePacked(members[0], members[1], members[2], members[3]);
        ms = abi.encodePacked(ms, members[4], members[5], members[6], members[7]);
        return abi.encodePacked(COSIGN6_PREFIX, court, statementHash, c[0], c[1], ms, roots, imageId);
    }

    function cosignMessageOf(bytes32 statementHash) external view returns (bytes memory) {
        Record storage r = records[statementHash];
        if (r.provenAt == 0) revert NotProven(statementHash);
        return cosignMessage(statementHash, [r.commitment, r.commitment1], r.members, r.roots);
    }

    // ------------------------------------------------------------ records

    /// @notice V5's view (court v10 reads it): `commitment` is C0; `commitmentOf` gives both elements.
    function proven(bytes32 statementHash) external view returns (bool, uint256 commitment, uint64 epoch, uint32 count, uint64 provenAt) {
        Record storage r = records[statementHash];
        return (r.provenAt != 0, r.commitment, r.epoch, r.count, r.provenAt);
    }

    function commitmentOf(bytes32 statementHash) external view returns (uint256, uint256) {
        Record storage r = records[statementHash];
        return (r.commitment, r.commitment1);
    }

    function rootsOf(bytes32 statementHash) external view returns (uint256[16] memory) {
        return records[statementHash].roots;
    }

    function provenDetail(bytes32 statementHash)
        external
        view
        returns (address[8] memory members, bytes32 membersNetsHash, address uploader, bytes32 stagedId)
    {
        Record storage r = records[statementHash];
        return (r.members, r.membersNetsHash, r.uploader, r.stagedId);
    }

    function keyOfHash(bytes32 h) external view returns (bytes memory) {
        return signatures.keyOfHash(h);
    }

    // ------------------------------------------------------------ staging

    mapping(address => mapping(bytes32 => address[])) internal chunks;
    mapping(address => mapping(bytes32 => uint256)) public stagedLength;
    mapping(address => mapping(bytes32 => bool)) internal provenFrom;

    event ProofStaged(address indexed uploader, bytes32 indexed id, uint256 length);
    event ProofArchived(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id);
    event ProofUnstaged(address indexed uploader, bytes32 indexed id);

    function unstage(bytes32 id) external {
        if (provenFrom[msg.sender][id]) revert AlreadyProven(id);
        delete chunks[msg.sender][id];
        stagedLength[msg.sender][id] = 0;
        emit ProofUnstaged(msg.sender, id);
    }

    function stage(bytes32 id, uint256[] calldata words) external {
        uint256 total = stagedLength[msg.sender][id] + words.length;
        if (total > NettingStarkV6.PROOF_WORDS) revert StagedFull();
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

    function _write(bytes memory data) private returns (address a) {
        uint256 size = data.length + 1;
        bytes memory init = abi.encodePacked(hex"61", uint16(size), hex"80600a3d393df3", hex"00", data);
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
        if (a == address(0)) revert CreateFailed();
    }

    // ------------------------------------------------------------ proving

    /// @notice Proves the netting of `statement` with the proof the caller staged under `id`.
    function proveStaged(
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256[2] calldata commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        uint256[16] calldata roots,
        bytes32 id
    ) external returns (bytes32) {
        return _proveStaged(msg.sender, statement, members, nets, commitment, operatorSignature, memberSigs, roots, id);
    }

    /// @notice The same with the proof `uploader` staged (a probe uses it to record a refusal).
    function proveStagedFrom(
        address uploader,
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256[2] calldata commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        uint256[16] calldata roots,
        bytes32 id
    ) external returns (bytes32) {
        return _proveStaged(uploader, statement, members, nets, commitment, operatorSignature, memberSigs, roots, id);
    }

    function _proveStaged(
        address uploader,
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256[2] calldata commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        uint256[16] calldata roots,
        bytes32 id
    ) internal returns (bytes32 statementHash) {
        SetoffCodec.Statement memory st = SetoffCodec.parseStatement(statement);
        if (keccak256(st.chainId) != keccak256(bytes(chainId)) || keccak256(st.rollupId) != keccak256(bytes(rollupId))) {
            revert WrongScope();
        }
        statementHash = sha256(statement);
        if (records[statementHash].provenAt != 0) revert AlreadyProven(statementHash);
        _checkMembers(members, nets);
        _checkPlan(st.payments, members, nets);
        if (!_verifyAt(operator, st.epoch, operatorSignature, statement)) revert BadOperatorSignature();
        _checkCosignatures(st.epoch, cosignMessage(statementHash, commitment, members, roots), members, memberSigs);
        NettingStarkV6.Public memory pub = NettingStarkV6.Public(statementHash, commitment[0], commitment[1], st.count, nets, members, roots);
        if (!NettingStarkV6.verify(pub, stagedProof(uploader, id))) revert InvalidProof();
        Record storage r = records[statementHash];
        r.commitment = commitment[0];
        r.commitment1 = commitment[1];
        r.epoch = st.epoch;
        r.count = st.count;
        r.provenAt = uint64(block.timestamp);
        r.membersNetsHash = keccak256(abi.encode(members, nets));
        r.uploader = uploader;
        r.stagedId = id;
        r.members = members;
        r.roots = roots;
        provenCount++;
        provenFrom[uploader][id] = true;
        emit NettingProven(statementHash, st.epoch, commitment[0], commitment[1], st.count, msg.sender);
        emit ProofArchived(statementHash, uploader, id);
        memberKeys.noteEpoch(court, statementHash);
    }

    // ------------------------------------------------------------ the checks

    function _verifyAt(address account, uint64 epoch, bytes calldata sig, bytes memory message) internal returns (bool ok) {
        (ok,) = signatures.verifyAt(account, epoch, sig, message);
    }

    /// Every listed member's ML-DSA-87 signature over the one cosign6 message (its own root is in it).
    function _checkCosignatures(uint64 epoch, bytes memory message, address[8] calldata members, bytes[8] calldata sigs) internal {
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

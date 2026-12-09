// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NettingStarkV7} from "./NettingStarkV7.sol";
import {SetoffCodec} from "../../src/SetoffCodec.sol";
import {DebtorSignatures, IMemberKeysWrite} from "../../src/DebtorSignatures.sol";

/// @title NettingVerifierV7 (court v12; docs/V7-DESIGN.md)
/// @notice NettingVerifierV6's checks on the same proof (AIR_V6, its transcript, its layout, its prover), verified over
///         several transactions instead of one. Since 8 Dec qorechain-diana refuses any transaction asking for more
///         than 16,777,216 gas; V6's `proveStaged` needs about 25.3M in one. V7 splits it:
///         1. `begin`: everything of V6's `proveStaged` but the 120 queries: scope, members and payment plan, the
///            operator's statement signature, every listed member's cosign6 (DebtorSignatures.verifyAt), the
///            transcript, the out-of-domain check, the FRI betas, the proof of work and the 120 distinct query
///            indices. It stores a session (uploader, id) with the record to write and what the queries need.
///         2. `queries(id, from, to)`: queries [from, to), in order from the session's next one, each read from the
///            staged data contracts (the header and that query's 257 words only). A failed query reverts the
///            transaction: the session cannot move past it.
///         3. The transaction that passes the 120th query writes the record, exactly as V6 does, and emits V6's events.
///         Once a session is open, the staged words under its id can neither be added to nor unstaged, so every query
///         is checked against the words the transcript was drawn from. Views and events are V6's, so court v12 is
///         ClearingCourtV10's bytecode, unchanged, deployed against this verifier.
contract NettingVerifierV7 {
    uint256 public constant VERSION = 7;
    uint256 public constant MEMBERS = 8;
    uint256 public constant SLOTS = 64;
    uint256 public constant WORDS_PER_CHUNK = 767;
    uint256 public constant QUERIES = 120;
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

    /// A verification in progress: the record it will write, and the transcript's challenges and query indices.
    struct Session {
        bytes32 statementHash;
        uint64 epoch;
        uint32 count;
        uint8 next; // the next query to check
        bool open;
        uint256 commitment;
        uint256 commitment1;
        bytes32 membersNetsHash;
        address[8] members;
        uint256[16] roots;
        uint256 z;
        uint256 gamma;
        uint256[10] betas;
        uint256[9] indices;
    }

    string public chainId;
    string public rollupId;
    address public immutable operator;
    bytes32 public immutable imageId;
    address public immutable court;
    IMemberKeysWrite public immutable memberKeys;
    /// @notice Where every signature is judged (DebtorSignatures, reused as is; its attestLeaves is unused).
    DebtorSignatures public immutable signatures;

    mapping(bytes32 => Record) internal records;
    uint256 public provenCount;

    event NettingProven(bytes32 indexed statementHash, uint64 indexed epoch, uint256 commitment, uint256 commitment1, uint32 count, address submitter);
    event VerificationBegun(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id, address submitter);
    event QueriesVerified(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id, uint256 from, uint256 to);
    event VerificationAbandoned(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id);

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
    error NotFullyStaged(uint256 length);
    error StagedUnaligned();
    error SessionOpen(address uploader, bytes32 id);
    error NoSession(address uploader, bytes32 id);
    error QueryOutOfOrder(uint256 next, uint256 from, uint256 to);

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

    /// @notice "SETOFF/v6/cosign" | court | H(statement) | C0 | C1 | members[8] | roots[16] | imageId (836 bytes):
    ///         V6's cosign6, naming this verifier's court.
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

    // ------------------------------------------------------------ records (V6's views)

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
    mapping(address => mapping(bytes32 => Session)) internal sessions;

    event ProofStaged(address indexed uploader, bytes32 indexed id, uint256 length);
    event ProofArchived(bytes32 indexed statementHash, address indexed uploader, bytes32 indexed id);
    event ProofUnstaged(address indexed uploader, bytes32 indexed id);

    function unstage(bytes32 id) external {
        if (provenFrom[msg.sender][id]) revert AlreadyProven(id);
        if (sessions[msg.sender][id].open) revert SessionOpen(msg.sender, id);
        delete chunks[msg.sender][id];
        stagedLength[msg.sender][id] = 0;
        emit ProofUnstaged(msg.sender, id);
    }

    /// @notice Appends words to the caller's proof `id`. Every call but the last must stage a multiple of 767 words, so
    ///         word w is in data contract w / 767.
    function stage(bytes32 id, uint256[] calldata words) external {
        if (sessions[msg.sender][id].open) revert SessionOpen(msg.sender, id);
        uint256 before = stagedLength[msg.sender][id];
        if (before % WORDS_PER_CHUNK != 0) revert StagedUnaligned();
        uint256 total = before + words.length;
        if (total > NettingStarkV7.PROOF_WORDS) revert StagedFull();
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

    /// Copies staged words [from, from + out.length) into `out`, from the data contracts that hold them.
    function _readInto(address[] storage list, uint256 from, uint256[] memory out) internal view {
        uint256 n = out.length;
        uint256 dest;
        assembly {
            dest := add(out, 32)
        }
        while (n > 0) {
            uint256 c = from / WORDS_PER_CHUNK;
            uint256 at = from % WORDS_PER_CHUNK;
            uint256 take = WORDS_PER_CHUNK - at < n ? WORDS_PER_CHUNK - at : n;
            address a = list[c];
            assembly {
                extcodecopy(a, dest, add(1, mul(at, 32)), mul(take, 32))
            }
            dest += take * 32;
            from += take;
            n -= take;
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

    // ------------------------------------------------------------ sessions

    /// @notice The verification of `uploader`'s proof `id` in progress: its statement, the next query to check, and
    ///         whether one is open.
    function sessionOf(address uploader, bytes32 id) external view returns (bytes32 statementHash, uint256 next, bool open) {
        Session storage s = sessions[uploader][id];
        return (s.statementHash, s.next, s.open);
    }

    /// @notice The 120 query indices drawn for the session (what `queries` checks, in order).
    function queryIndices(address uploader, bytes32 id) external view returns (uint256[120] memory out) {
        uint256[9] memory packed = sessions[uploader][id].indices;
        for (uint256 q = 0; q < QUERIES; q++) out[q] = NettingStarkV7.indexAt(packed, q);
    }

    /// @notice Closes the caller's own session (e.g. a proof whose query fails), so the id can be unstaged.
    function abandon(bytes32 id) external {
        Session storage s = sessions[msg.sender][id];
        if (!s.open) revert NoSession(msg.sender, id);
        emit VerificationAbandoned(s.statementHash, msg.sender, id);
        delete sessions[msg.sender][id];
    }

    // ------------------------------------------------------------ proving

    /// @notice Step 1 of proving the netting of `statement` with the proof the caller staged under `id`
    ///         (V6's `proveStaged` arguments).
    function begin(
        bytes calldata statement,
        address[8] calldata members,
        int256[8] calldata nets,
        uint256[2] calldata commitment,
        bytes calldata operatorSignature,
        bytes[8] calldata memberSigs,
        uint256[16] calldata roots,
        bytes32 id
    ) external returns (bytes32) {
        return _begin(msg.sender, statement, members, nets, commitment, operatorSignature, memberSigs, roots, id);
    }

    /// @notice The same with the proof `uploader` staged (as V6's `proveStagedFrom`).
    function beginFrom(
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
        return _begin(uploader, statement, members, nets, commitment, operatorSignature, memberSigs, roots, id);
    }

    /// @notice Step 2: checks queries [from, to) of the caller's session `id`; the 120th writes the record.
    function queries(bytes32 id, uint256 from, uint256 to) external returns (bool done) {
        return _queries(msg.sender, id, from, to);
    }

    /// @notice The same for `uploader`'s session.
    function queriesFrom(address uploader, bytes32 id, uint256 from, uint256 to) external returns (bool done) {
        return _queries(uploader, id, from, to);
    }

    function _begin(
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
        Session storage s = sessions[uploader][id];
        if (s.open) revert SessionOpen(uploader, id);
        uint256 len = stagedLength[uploader][id];
        if (len != NettingStarkV7.PROOF_WORDS) revert NotFullyStaged(len);
        _checkMembers(members, nets);
        _checkPlan(st.payments, members, nets);
        if (!_verifyAt(operator, st.epoch, operatorSignature, statement)) revert BadOperatorSignature();
        _checkCosignatures(st.epoch, cosignMessage(statementHash, commitment, members, roots), members, memberSigs);
        NettingStarkV7.Public memory pub = NettingStarkV7.Public(statementHash, commitment[0], commitment[1], st.count, nets, members, roots);
        uint256[] memory hdr = new uint256[](NettingStarkV7.HEADER);
        _readInto(chunks[uploader][id], 0, hdr);
        (bool ok, NettingStarkV7.Begun memory b) = NettingStarkV7.begin(pub, hdr);
        if (!ok) revert InvalidProof();
        s.statementHash = statementHash;
        s.epoch = st.epoch;
        s.count = st.count;
        s.next = 0;
        s.open = true;
        s.commitment = commitment[0];
        s.commitment1 = commitment[1];
        s.membersNetsHash = keccak256(abi.encode(members, nets));
        s.members = members;
        s.roots = roots;
        s.z = b.z;
        s.gamma = b.gamma;
        s.betas = b.betas;
        s.indices = b.indices;
        emit VerificationBegun(statementHash, uploader, id, msg.sender);
    }

    function _queries(address uploader, bytes32 id, uint256 from, uint256 to) internal returns (bool done) {
        Session storage s = sessions[uploader][id];
        if (!s.open) revert NoSession(uploader, id);
        if (from != s.next || to <= from || to > QUERIES) revert QueryOutOfOrder(s.next, from, to);
        address[] storage list = chunks[uploader][id];
        uint256[] memory hdr = new uint256[](NettingStarkV7.HEADER);
        _readInto(list, 0, hdr);
        NettingStarkV7.Challenges memory ch = NettingStarkV7.challenges(hdr, s.z, s.gamma, s.betas);
        uint256[9] memory indices = s.indices;
        uint256[] memory q = new uint256[](NettingStarkV7.Q_STRIDE);
        for (uint256 k = from; k < to; k++) {
            _readInto(list, NettingStarkV7.Q0 + k * NettingStarkV7.Q_STRIDE, q);
            if (!NettingStarkV7.query(hdr, q, NettingStarkV7.indexAt(indices, k), ch)) revert InvalidProof();
        }
        emit QueriesVerified(s.statementHash, uploader, id, from, to);
        if (to < QUERIES) {
            s.next = uint8(to);
            return false;
        }
        _record(uploader, id, s);
        return true;
    }

    /// Every query passed: V6's record, events and MemberKeys note.
    function _record(address uploader, bytes32 id, Session storage s) internal {
        bytes32 statementHash = s.statementHash;
        if (records[statementHash].provenAt != 0) revert AlreadyProven(statementHash);
        Record storage r = records[statementHash];
        r.commitment = s.commitment;
        r.commitment1 = s.commitment1;
        r.epoch = s.epoch;
        r.count = s.count;
        r.provenAt = uint64(block.timestamp);
        r.membersNetsHash = s.membersNetsHash;
        r.uploader = uploader;
        r.stagedId = id;
        r.members = s.members;
        r.roots = s.roots;
        provenCount++;
        provenFrom[uploader][id] = true;
        emit NettingProven(statementHash, s.epoch, s.commitment, s.commitment1, s.count, msg.sender);
        emit ProofArchived(statementHash, uploader, id);
        delete sessions[uploader][id];
        memberKeys.noteEpoch(court, statementHash);
    }

    // ------------------------------------------------------------ the checks (V6's)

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

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title NettingStarkV4
/// @notice NettingStarkV3 (8 trading members, 64 obligations per epoch) with three hardenings, for NettingVerifierV4
///         (court v9): (a) every trace and (H, R) leaf is keccak256(salt ‖ values) with a 256-bit salt opened only at
///         the queried positions, so the commitments hide every unopened row without idealising unsalted leaves;
///         (b) the 120 query positions are distinct (a repeated draw is redrawn from the transcript); (c) the seed binds
///         the EVM chain id and the address of the verifier contract running this code (block.chainid, address(this)),
///         so a proof is for one deployment only. It is the Solidity twin of core/src/stark/stark.ts with PARAMS_V4
///         (air.ts `AIR_V3`): DEEP-ALI + FRI over the Stark252 field
///         p = 2^251 + 17·2^192 + 1, Keccak-256 Merkle trees and Fiat–Shamir. No elliptic curve, no pairing, no trusted
///         setup: its soundness rests on Keccak-256 only. 120 distinct queries, 26 bits of proof of work, blowup 8:
///         FRI terms 386 conjectured / ≈ 205 proven bits classically, capped by Keccak-256 collision resistance at 128.
///         Quantum figures are a heuristic (the classical FRI terms halved, 193 / ≈ 102.5; no QROM bound is derived
///         here), capped at ≈ 85 by BHT collision search on Keccak-256. The binding of C is a separate cap: Poseidon
///         (Hades, Starknet parameters) at its ≈ 128-bit design level (a CICO problem, the salt in the capacity).
/// @dev The AIR: 32 blocks of 128 rows, two obligation slots per block (a, one-hot debtor d[8] and creditor c[8], two
///      50-bit decompositions), 8 running balances, the count, and one Poseidon (Hades) permutation per block absorbing
///      the two packed slot values v = 16·a + 4·(d mod 4) + (c mod 4) + 2^54·(2·⌊d/4⌋ + ⌊c/4⌋) (v2's packing for the
///      first four members). Two-length commitment: when count ≤ 16, C is the sponge state after block 7 (v1/v2's C,
///      also the RISC Zero guest's) and the first 16 slots hold every active slot; otherwise C is the state after block
///      31. Trace 8192 rows × 60 columns (4096 constrained rows interleaved with 4096 random ones), FRI degree bound
///      16384, LDE 131072 on the coset 3·⟨ω⟩, 9 folding layers (factor 2), remainder of degree < 32.
///
///      Proof layout (uint256 words): [0] trace root, [1] (H, R) root, [2..10] FRI layer roots, [11..70] T_k(z),
///      [71..130] T_k(ω·z), [131] H(z), [132..163] remainder coefficients, [164] nonce, then 120 queries of 224 words
///      (27,045 words in all): trace salt (1) + trace row (60) + path (17), (H, R) salt (1) + (H, R) (2) + path (17),
///      then per FRI layer l: pair (2) + path (16 − l).
library NettingStarkV4 {
    uint256 internal constant P = 0x0800000000000011000000000000000000000000000000000000000000000001;
    uint256 internal constant MASK_251 = (1 << 251) - 1;

    uint256 internal constant MEMBERS = 8;
    uint256 internal constant SLOTS = 64;
    uint256 internal constant SMALL_SLOTS = 16;
    uint256 internal constant SW = 21; // slot width: a, d[8], c[8], bx, by, ax, ay
    uint256 internal constant BAL = 42;
    uint256 internal constant CNT = 50;
    uint256 internal constant S0 = 51;
    uint256 internal constant Q0C = 54;
    uint256 internal constant W0C = 57;
    uint256 internal constant WIDTH = 60;
    uint256 internal constant LOG_TRACE = 13;
    uint256 internal constant LOG_BLOWUP = 3;
    uint256 internal constant LOG_LDE = 17;
    uint256 internal constant LDE = 1 << LOG_LDE;
    uint256 internal constant FRI_LAYERS = 9;
    uint256 internal constant REMAINDER = 32;
    uint256 internal constant QUERIES = 120;
    uint256 internal constant GRINDING_BITS = 26;
    uint256 internal constant ROWS = 4096;
    uint256 internal constant BLOCK = 128;
    uint256 internal constant ROUNDS = 91;
    uint256 internal constant AMOUNT_BITS = 50;
    uint256 internal constant MAX_AMOUNT = 1e15;
    uint256 internal constant TOP = 1 << 54;

    uint256 internal constant OOD = 2 + FRI_LAYERS; // 11
    uint256 internal constant REM = OOD + 2 * WIDTH + 1; // 132
    uint256 internal constant NONCE = REM + REMAINDER; // 164
    uint256 internal constant Q0 = NONCE + 1; // 165
    uint256 internal constant Q_STRIDE = 224;
    uint256 internal constant PROOF_WORDS = Q0 + QUERIES * Q_STRIDE;

    uint256 internal constant SHIFT = 3;
    uint256 internal constant OMEGA_LDE = 0x06a6f98dc9761a8a0eeadedd3109e6119ec8116ceb7aa1c1a7b1f98c2755bfac;
    uint256 internal constant OMEGA_LDE_INV = 0x063f5efaa33929b2e40a4a07b940adf4612806f6417e3754e8cde2cdaea51997;
    uint256 internal constant OMEGA_ROWS = 0x003d14df6ec477cfc061f4256749ae3ddb5375bc91ee171f9273dbbc7afd187f;
    uint256 internal constant ROW_LAST_POINT = 0x02d852a47dcde3c315d57a9fd511649fbb26f74e269130b496bc19dcfeccfccc;
    uint256 internal constant ROW_COMMIT_POINT = 0x05d68695d6e94491a265c3c6125a5b8c0bdbe73ff1902637f245e92ef7f578b5;
    uint256 internal constant ROW_SMALL_COMMIT_POINT = 0x073a69ff34b0b763225868ebd60e7955030892e4d685fbb5555bafc0e19abf90;
    uint256 internal constant ROW_SMALL_END_POINT = 0x03fe8888d6ddb6e28470cde696e8a7b07c497e69806393e59a2210751c18e43b;
    uint256 internal constant OMEGA_BLOCK = 0x000fcad19556f9b8587781ce1b03a097efa6682256f9ddbcfdab65dbdd4af20f;
    uint256 internal constant SHIFT_INV = 0x02aaaaaaaaaaaab0555555555555555555555555555555555555555555555556;
    uint256 internal constant REM_SHIFT = 0x014a332730b3fb20e8ccec5d7b6d7529e816412df89c667070e6d3ade3700cb2;
    uint256 internal constant OMEGA_REM = 0x00c92ecbfd121b58bc7924d5dd51a717c4d78992d0e87cd59f1bc8d7ff0cb347;
    uint256 internal constant INV_BLOCK = 0x07f0000000000010de0000000000000000000000000000000000000000000001;
    uint256 internal constant INV_2 = 0x0400000000000008800000000000000000000000000000000000000000000001;

    bytes internal constant SEED_TAG = "SETOFF/v4/stark-netting";

    /// Public inputs: the statement the proof is bound to and what it proves about it.
    struct Public {
        bytes32 statementHash;
        uint256 commitment; // salted Poseidon commitment C to the obligations
        uint256 count;
        int256[8] nets; // per member slot: Σ received − Σ paid
        address[8] members; // address(0) = unused slot
    }

    // ------------------------------------------------------------ field

    function _sub(uint256 a, uint256 b) private pure returns (uint256) {
        return addmod(a, P - b, P);
    }

    function _pow(uint256 b, uint256 e) private pure returns (uint256 r) {
        r = 1;
        while (e > 0) {
            if (e & 1 == 1) r = mulmod(r, b, P);
            b = mulmod(b, b, P);
            e >>= 1;
        }
    }

    /// a^(p−2) through the modexp precompile; a zero argument (unreachable for a Fiat–Shamir z or query point) reverts.
    function _inv(uint256 a) private view returns (uint256 r) {
        require(a != 0);
        assembly {
            let m := mload(0x40)
            mstore(m, 32)
            mstore(add(m, 32), 32)
            mstore(add(m, 64), 32)
            mstore(add(m, 96), a)
            mstore(add(m, 128), sub(P, 2))
            mstore(add(m, 160), P)
            if iszero(staticcall(gas(), 0x05, m, 192, m, 32)) { revert(0, 0) }
            r := mload(m)
        }
    }

    function _fe(int256 v) private pure returns (uint256) {
        return v >= 0 ? uint256(v) % P : P - (uint256(-v) % P);
    }

    // ------------------------------------------------------------ hashing

    function _hash2(bytes32 a, bytes32 b) private pure returns (bytes32 h) {
        assembly {
            mstore(0, a)
            mstore(32, b)
            h := keccak256(0, 64)
        }
    }

    /// keccak256 of `len` consecutive proof words starting at `start` (the caller keeps start + len ≤ pr.length).
    function _hashWords(uint256[] memory pr, uint256 start, uint256 len) private pure returns (bytes32 h) {
        assembly {
            h := keccak256(add(pr, mul(add(start, 1), 32)), mul(len, 32))
        }
    }

    /// keccak256(s ‖ `len` proof words from `start`), a transcript absorb: s is written over the word just before the
    /// slice, hashed in place, and that word restored.
    function _absorbWords(bytes32 s, uint256[] memory pr, uint256 start, uint256 len) private pure returns (bytes32 h) {
        assembly {
            let at := add(pr, mul(start, 32))
            let saved := mload(at)
            mstore(at, s)
            h := keccak256(at, add(32, mul(len, 32)))
            mstore(at, saved)
        }
    }

    function _merkle(uint256[] memory pr, uint256 pathStart, uint256 depth, bytes32 leaf, uint256 index)
        private
        pure
        returns (bytes32 h)
    {
        h = leaf;
        for (uint256 i = 0; i < depth; i++) {
            bytes32 sib = bytes32(pr[pathStart + i]);
            h = index & 1 == 1 ? _hash2(sib, h) : _hash2(h, sib);
            index >>= 1;
        }
    }

    function _draw(bytes32 s) private pure returns (bytes32) {
        bytes32 h;
        assembly {
            mstore(0, s)
            h := keccak256(0, 32)
        }
        return h;
    }

    // ------------------------------------------------------------ the AIR

    /// Round constant i of Starknet's Poseidon: SHA-256("Hades" ‖ decimal i) mod p.
    function _roundConstant(uint256 i) private pure returns (uint256) {
        bytes memory d;
        if (i < 10) d = abi.encodePacked(bytes1(uint8(48 + i)));
        else if (i < 100) d = abi.encodePacked(bytes1(uint8(48 + i / 10)), bytes1(uint8(48 + (i % 10))));
        else d = abi.encodePacked(bytes1(uint8(48 + i / 100)), bytes1(uint8(48 + ((i / 10) % 10))), bytes1(uint8(48 + (i % 10))));
        return uint256(sha256(abi.encodePacked("Hades", d))) % P;
    }

    /// The 10 periodic columns at z (k0, k1, k2, rf, rp, idle, last, start, acc, chk): Lagrange on ⟨ω_128⟩ at z^32.
    function _periodic(uint256 z) private view returns (uint256[10] memory per) {
        uint256 y = _pow(z, ROWS / BLOCK);
        uint256[] memory roots = new uint256[](BLOCK);
        uint256[] memory pre = new uint256[](BLOCK);
        uint256 acc = 1;
        uint256 w = 1;
        for (uint256 r = 0; r < BLOCK; r++) {
            roots[r] = w;
            pre[r] = acc;
            acc = mulmod(acc, _sub(y, w), P);
            w = mulmod(w, OMEGA_BLOCK, P);
        }
        uint256 t = _inv(acc);
        uint256 scale = mulmod(_sub(_pow(y, BLOCK), 1), INV_BLOCK, P);
        for (uint256 i = BLOCK; i > 0; i--) {
            uint256 r = i - 1;
            uint256 invR = mulmod(t, pre[r], P);
            t = mulmod(t, _sub(y, roots[r]), P);
            uint256 l = mulmod(scale, mulmod(roots[r], invR, P), P);
            if (r < ROUNDS) {
                per[0] = addmod(per[0], mulmod(_roundConstant(3 * r), l, P), P);
                per[1] = addmod(per[1], mulmod(_roundConstant(3 * r + 1), l, P), P);
                per[2] = addmod(per[2], mulmod(_roundConstant(3 * r + 2), l, P), P);
                if (r < 4 || r >= 87) per[3] = addmod(per[3], l, P);
                else per[4] = addmod(per[4], l, P);
            } else if (r < BLOCK - 1) {
                per[5] = addmod(per[5], l, P);
            } else {
                per[6] = l;
            }
            if (r == 0) per[7] = l;
            if (r < AMOUNT_BITS - 1) per[8] = addmod(per[8], l, P);
            if (r == AMOUNT_BITS - 1) per[9] = l;
        }
    }

    /// Running random linear combination Σ α^k C_k.
    struct Acc {
        uint256 sum;
        uint256 pow;
        uint256 alpha;
    }

    function _push(Acc memory a, uint256 v) private pure {
        a.sum = addmod(a.sum, mulmod(a.pow, v, P), P);
        a.pow = mulmod(a.pow, a.alpha, P);
    }

    function _bool(uint256 v) private pure returns (uint256) {
        return mulmod(v, _sub(v, 1), P);
    }

    /// Packing coefficients of member slot m as debtor and as creditor (air.ts dCoef / cCoef).
    function _dCoef(uint256 m) private pure returns (uint256) {
        return 4 * (m & 3) + 2 * TOP * (m >> 2);
    }

    function _cCoef(uint256 m) private pure returns (uint256) {
        return (m & 3) + TOP * (m >> 2);
    }

    function _packed(uint256[] memory r, uint256 x) private pure returns (uint256 v) {
        uint256 b = SW * x;
        v = mulmod(16, r[b], P);
        for (uint256 m = 0; m < MEMBERS; m++) {
            v = addmod(v, addmod(mulmod(_dCoef(m), r[b + 1 + m], P), mulmod(_cCoef(m), r[b + 1 + MEMBERS + m], P), P), P);
        }
    }

    function _active(uint256[] memory r, uint256 x) private pure returns (uint256 e) {
        uint256 b = SW * x + 1;
        for (uint256 m = 0; m < MEMBERS; m++) e = addmod(e, r[b + m], P);
    }

    function _balanceStep(uint256[] memory r, uint256 m) private pure returns (uint256) {
        uint256 s = addmod(
            mulmod(r[0], _sub(r[1 + MEMBERS + m], r[1 + m]), P),
            mulmod(r[SW], _sub(r[SW + 1 + MEMBERS + m], r[SW + 1 + m]), P),
            P
        );
        return mulmod(INV_BLOCK, s, P);
    }

    function _countStep(uint256[] memory r) private pure returns (uint256) {
        return mulmod(INV_BLOCK, addmod(_active(r, 0), _active(r, 1), P), P);
    }

    function _slotConstraints(Acc memory a, uint256[] memory c, uint256[] memory n, uint256[10] memory per, uint256 x, uint256[8] memory valid)
        private
        pure
    {
        uint256 b = SW * x;
        uint256 sd;
        uint256 sc;
        uint256 dc;
        uint256 invalid;
        for (uint256 m = 0; m < MEMBERS; m++) {
            uint256 d = c[b + 1 + m];
            uint256 cr = c[b + 1 + MEMBERS + m];
            _push(a, _bool(d));
            _push(a, _bool(cr));
            sd = addmod(sd, d, P);
            sc = addmod(sc, cr, P);
            dc = addmod(dc, mulmod(d, cr, P), P);
            invalid = addmod(invalid, mulmod(_sub(1, valid[m]), addmod(d, cr, P), P), P);
        }
        _push(a, _bool(sd));
        _push(a, _sub(sc, sd));
        _push(a, dc);
        _push(a, invalid);
        uint256 amt = c[b];
        uint256 bx = b + 1 + 2 * MEMBERS;
        _push(a, _bool(c[bx]));
        _push(a, _bool(c[bx + 1]));
        _push(a, mulmod(per[7], _sub(c[bx + 2], c[bx]), P));
        _push(a, mulmod(per[7], _sub(c[bx + 3], c[bx + 1]), P));
        _push(a, mulmod(per[8], _sub(n[bx + 2], addmod(mulmod(2, c[bx + 2], P), n[bx], P)), P));
        _push(a, mulmod(per[8], _sub(n[bx + 3], addmod(mulmod(2, c[bx + 3], P), n[bx + 1], P)), P));
        _push(a, mulmod(per[9], _sub(c[bx + 2], _sub(amt, sd)), P));
        _push(a, mulmod(per[9], _sub(c[bx + 3], _sub(mulmod(sd, MAX_AMOUNT, P), amt)), P));
        uint256 inner = _sub(1, per[6]);
        for (uint256 k = 0; k < 1 + 2 * MEMBERS; k++) {
            _push(a, mulmod(inner, _sub(n[b + k], c[b + k]), P));
        }
    }

    function _sharedConstraints(Acc memory a, uint256[] memory c, uint256[] memory n, uint256[10] memory per) private pure {
        uint256[3] memory y;
        for (uint256 j = 0; j < 3; j++) y[j] = addmod(c[S0 + j], per[j], P);
        for (uint256 j = 0; j < 3; j++) _push(a, _sub(c[Q0C + j], mulmod(y[j], y[j], P)));
        for (uint256 j = 0; j < 3; j++) _push(a, _sub(c[W0C + j], mulmod(c[Q0C + j], y[j], P)));
        uint256 roundSel = addmod(per[3], per[4], P);
        uint256 u0 = addmod(mulmod(per[3], c[W0C], P), mulmod(per[4], y[0], P), P);
        uint256 u1 = addmod(mulmod(per[3], c[W0C + 1], P), mulmod(per[4], y[1], P), P);
        uint256 u2 = mulmod(roundSel, c[W0C + 2], P);
        _push(a, _sub(mulmod(roundSel, n[S0], P), addmod(addmod(mulmod(3, u0, P), u1, P), u2, P)));
        _push(a, _sub(mulmod(roundSel, n[S0 + 1], P), addmod(_sub(u0, u1), u2, P)));
        _push(a, _sub(mulmod(roundSel, n[S0 + 2], P), _sub(addmod(u0, u1, P), mulmod(2, u2, P))));
        for (uint256 j = 0; j < 3; j++) _push(a, mulmod(per[5], _sub(n[S0 + j], c[S0 + j]), P));
        _push(a, mulmod(per[6], _sub(n[S0], addmod(c[S0], _packed(n, 0), P)), P));
        _push(a, mulmod(per[6], _sub(n[S0 + 1], addmod(c[S0 + 1], _packed(n, 1), P)), P));
        _push(a, mulmod(per[6], _sub(n[S0 + 2], c[S0 + 2]), P));
        for (uint256 m = 0; m < MEMBERS; m++) _push(a, _sub(n[BAL + m], addmod(c[BAL + m], _balanceStep(c, m), P)));
        _push(a, _sub(n[CNT], addmod(c[CNT], _countStep(c), P)));
    }

    /// The boundary constraints, by row: 0, COMMIT_ROW, SMALL_COMMIT_ROW, SMALL_END_ROW, ROWS − 1 (air.ts order).
    function _boundary(Acc memory a, uint256[] memory c, uint256 z, Public memory pub) private view returns (uint256 h) {
        uint256 small = pub.count <= SMALL_SLOTS ? 1 : 0;
        a.sum = 0;
        _push(a, _sub(c[S0], _packed(c, 0)));
        _push(a, _sub(c[S0 + 1], _packed(c, 1)));
        for (uint256 m = 0; m < MEMBERS; m++) _push(a, c[BAL + m]);
        _push(a, c[CNT]);
        h = mulmod(a.sum, _inv(_sub(z, 1)), P);
        uint256 dc = _sub(c[S0], pub.commitment);
        a.sum = 0;
        _push(a, mulmod(1 - small, dc, P));
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, ROW_COMMIT_POINT)), P), P);
        a.sum = 0;
        _push(a, mulmod(small, dc, P));
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, ROW_SMALL_COMMIT_POINT)), P), P);
        uint256 countEnd = _sub(addmod(c[CNT], _countStep(c), P), pub.count % P);
        a.sum = 0;
        _push(a, mulmod(small, countEnd, P));
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, ROW_SMALL_END_POINT)), P), P);
        a.sum = 0;
        for (uint256 m = 0; m < MEMBERS; m++) _push(a, _sub(addmod(c[BAL + m], _balanceStep(c, m), P), _fe(pub.nets[m])));
        _push(a, countEnd);
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, ROW_LAST_POINT)), P), P);
    }

    /// H(z) must equal Σ α^k C_k(z) / Z_k(z).
    function _checkOod(uint256[] memory pr, uint256 alpha, uint256 z, Public memory pub) private view returns (bool) {
        uint256[] memory c = new uint256[](WIDTH);
        uint256[] memory n = new uint256[](WIDTH);
        for (uint256 k = 0; k < WIDTH; k++) {
            c[k] = pr[OOD + k];
            n[k] = pr[OOD + WIDTH + k];
            if (c[k] >= P || n[k] >= P) return false;
        }
        uint256[8] memory valid;
        for (uint256 m = 0; m < MEMBERS; m++) valid[m] = pub.members[m] == address(0) ? 0 : 1;
        uint256[10] memory per = _periodic(z);
        Acc memory a = Acc(0, 1, alpha);
        _slotConstraints(a, c, n, per, 0, valid);
        _slotConstraints(a, c, n, per, 1, valid);
        _sharedConstraints(a, c, n, per);
        // transition divisor: (z^4096 − 1) / (z − ω^4095)
        uint256 h = mulmod(mulmod(a.sum, _sub(z, ROW_LAST_POINT), P), _inv(_sub(_pow(z, ROWS), 1)), P);
        h = addmod(h, _boundary(a, c, z, pub), P);
        return h == pr[OOD + 2 * WIDTH];
    }

    // ------------------------------------------------------------ the verifier

    /// keccak256 of the fixed parameters (13 uint256 words, the order of core's paramDigest); the v4 tag tells v4's
    /// salted, distinct-query transcript apart from v3's, which has the same 13 words.
    function paramDigest() internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                WIDTH, LOG_TRACE, LOG_BLOWUP, LOG_LDE, FRI_LAYERS, REMAINDER, QUERIES, GRINDING_BITS, ROUNDS, AMOUNT_BITS,
                MAX_AMOUNT, SLOTS, MEMBERS
            )
        );
    }

    function seed(Public memory pub) internal view returns (bytes32) {
        uint256[8] memory ms;
        for (uint256 m = 0; m < MEMBERS; m++) ms[m] = uint256(uint160(pub.members[m]));
        // (c) the deployment: this chain and the verifier contract this library runs in
        bytes memory domain = abi.encodePacked(block.chainid, uint256(uint160(address(this))));
        return keccak256(abi.encodePacked(SEED_TAG, paramDigest(), domain, pub.statementHash, pub.commitment, pub.count, pub.nets, ms));
    }

    struct Challenges {
        uint256 z;
        uint256 zw;
        uint256[] g; // γ^0 .. γ^120
        uint256[9] betas;
        uint256 cz; // Σ γ^2k T_k(z)
        uint256 czw; // Σ γ^(2k+1) T_k(ωz)
    }

    /// Whether `pr` is a valid proof for `pub`. Returns false on a malformed proof of the right length.
    function verify(Public memory pub, uint256[] memory pr) internal view returns (bool) {
        if (pr.length != PROOF_WORDS) return false;
        if (pub.commitment >= P) return false;
        // public inputs in range, so their seed encoding is the only one (audit I-4)
        if (pub.count > SLOTS) return false;
        for (uint256 m = 0; m < MEMBERS; m++) {
            if (pub.nets[m] >= int256(1 << 128) || pub.nets[m] <= -int256(1 << 128)) return false;
        }
        bytes32 s = seed(pub);
        s = _hash2(s, bytes32(pr[0]));
        s = _draw(s);
        uint256 alpha = uint256(s) & MASK_251;
        s = _hash2(s, bytes32(pr[1]));
        s = _draw(s);
        Challenges memory ch;
        ch.z = uint256(s) & MASK_251;
        if (_pow(ch.z, ROWS) == 1) return false;
        ch.zw = mulmod(ch.z, OMEGA_ROWS, P);
        if (pr[OOD + 2 * WIDTH] >= P) return false;
        s = _absorbWords(s, pr, OOD, 2 * WIDTH + 1);
        s = _draw(s);
        uint256 gamma = uint256(s) & MASK_251;
        if (!_checkOod(pr, alpha, ch.z, pub)) return false;
        for (uint256 l = 0; l < FRI_LAYERS; l++) {
            s = _hash2(s, bytes32(pr[2 + l]));
            s = _draw(s);
            ch.betas[l] = uint256(s) & MASK_251;
        }
        for (uint256 i = 0; i < REMAINDER; i++) if (pr[REM + i] >= P) return false;
        s = _absorbWords(s, pr, REM, REMAINDER);
        // proof of work
        if (pr[NONCE] >= 1 << 64) return false;
        {
            bytes32 h;
            uint64 nonce = uint64(pr[NONCE]);
            assembly {
                mstore(0, s)
                mstore(32, shl(192, nonce))
                h := keccak256(0, 40)
            }
            if (uint256(h) >> (256 - GRINDING_BITS) != 0) return false;
            s = h;
        }
        ch.g = new uint256[](2 * WIDTH + 1);
        ch.g[0] = 1;
        for (uint256 k = 1; k <= 2 * WIDTH; k++) ch.g[k] = mulmod(ch.g[k - 1], gamma, P);
        for (uint256 k = 0; k < WIDTH; k++) {
            ch.cz = addmod(ch.cz, mulmod(ch.g[2 * k], pr[OOD + k], P), P);
            ch.czw = addmod(ch.czw, mulmod(ch.g[2 * k + 1], pr[OOD + WIDTH + k], P), P);
        }
        // (b) distinct positions: a draw already taken is redrawn from the transcript
        uint256[QUERIES] memory taken;
        for (uint256 q = 0; q < QUERIES; q++) {
            uint256 idx;
            bool fresh;
            while (!fresh) {
                s = _draw(s);
                idx = uint256(s) & (LDE - 1);
                fresh = true;
                for (uint256 j = 0; j < q; j++) {
                    if (taken[j] == idx) {
                        fresh = false;
                        break;
                    }
                }
            }
            taken[q] = idx;
            if (!_query(pr, Q0 + q * Q_STRIDE, idx, ch)) return false;
        }
        return true;
    }

    function _query(uint256[] memory pr, uint256 q, uint256 idx, Challenges memory ch) private view returns (bool) {
        // (a) salted leaves: keccak256(salt ‖ row) and keccak256(salt ‖ H ‖ R), each salt the word before its values
        uint256 o = q + 1; // the trace row
        uint256 hr = o + WIDTH + LOG_LDE + 1; // H(x), R(x)
        if (_merkle(pr, o + WIDTH, LOG_LDE, _hashWords(pr, q, WIDTH + 1), idx) != bytes32(pr[0])) return false;
        if (_merkle(pr, hr + 2, LOG_LDE, _hashWords(pr, hr - 1, 3), idx) != bytes32(pr[1])) return false;
        uint256 f;
        {
            uint256 a;
            uint256 b;
            for (uint256 k = 0; k < WIDTH; k++) {
                uint256 t = pr[o + k];
                if (t >= P) return false;
                a = addmod(a, mulmod(ch.g[2 * k], t, P), P);
                b = addmod(b, mulmod(ch.g[2 * k + 1], t, P), P);
            }
            uint256 hx = pr[hr];
            uint256 rx = pr[hr + 1];
            if (hx >= P || rx >= P) return false;
            uint256 x = mulmod(SHIFT, _pow(OMEGA_LDE, idx), P);
            uint256 dz = _sub(x, ch.z);
            uint256 dzw = _sub(x, ch.zw);
            uint256 both = _inv(mulmod(dz, dzw, P));
            a = addmod(_sub(a, ch.cz), mulmod(ch.g[2 * WIDTH], _sub(hx, pr[OOD + 2 * WIDTH]), P), P);
            f = addmod(addmod(mulmod(a, mulmod(dzw, both, P), P), mulmod(_sub(b, ch.czw), mulmod(dz, both, P), P), P), rx, P);
        }
        uint256 p = hr + 2 + LOG_LDE;
        uint256 si = SHIFT_INV;
        uint256 oi = OMEGA_LDE_INV;
        for (uint256 l = 0; l < FRI_LAYERS; l++) {
            uint256 depth = LOG_LDE - 1 - l;
            uint256 half = 1 << depth;
            uint256 leaf = idx & (half - 1);
            uint256 lo = pr[p];
            uint256 hi = pr[p + 1];
            if (lo >= P || hi >= P) return false;
            if (_merkle(pr, p + 2, depth, _hash2(bytes32(lo), bytes32(hi)), leaf) != bytes32(pr[2 + l])) return false;
            if ((idx >= half ? hi : lo) != f) return false;
            uint256 xInv = mulmod(si, _pow(oi, leaf), P);
            f = mulmod(INV_2, addmod(addmod(lo, hi, P), mulmod(mulmod(ch.betas[l], xInv, P), _sub(lo, hi), P), P), P);
            idx = leaf;
            p += 2 + depth;
            si = mulmod(si, si, P);
            oi = mulmod(oi, oi, P);
        }
        uint256 xr = mulmod(REM_SHIFT, _pow(OMEGA_REM, idx), P);
        uint256 v;
        for (uint256 i = REMAINDER; i > 0; i--) v = addmod(mulmod(v, xr, P), pr[REM + i - 1], P);
        return v == f;
    }
}

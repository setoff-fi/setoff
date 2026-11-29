// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title NettingStarkV2
/// @notice Verifier for the hash-based zero-knowledge STARK of Setoff's netting AIR (docs/PROTOCOL.md §3.13), the
///         parameters re-sized for a quantum adversary (NettingVerifierV2, court v7). It is the Solidity twin of
///         core/src/stark/stark.ts with PARAMS_V2: DEEP-ALI + FRI over the Stark252 field p = 2^251 + 17·2^192 + 1,
///         Keccak-256 Merkle trees and Fiat–Shamir. No elliptic curve, no pairing, no trusted setup: its soundness rests
///         on Keccak-256 only. Identical to NettingStark (v1, deployed, kept unchanged) except QUERIES and GRINDING_BITS.
/// @dev Parameters: trace 2048 rows × 40 columns (1024 constrained rows interleaved with 1024 random ones), FRI degree
///      bound 4096, blowup 8 (LDE 32768 on the coset 3·⟨ω⟩), 7 folding layers (factor 2), remainder of degree < 32,
///      80 queries, 26 bits of proof of work. Classical: 80·3 + 26 = 266 bits conjectured (ethSTARK conjecture),
///      80·1.5 + 26 = 146 bits proven (Johnson bound, 1.5 bits per query at rate 1/8). Quantum random-oracle model
///      (Grover gives a square-root speed-up on Fiat–Shamir, query soundness and grinding included): 133 bits
///      conjectured, 73 bits proven.
///
///      Proof layout (uint256 words): [0] trace root, [1] (H, R) root, [2..8] FRI layer roots, [9..48] T_k(z),
///      [49..88] T_k(ω·z), [89] H(z), [90..121] remainder coefficients, [122] nonce, then 80 queries of 163 words
///      (13,163 words in all): trace row (40) + path (15), (H, R) (2) + path (15), then per FRI layer l: pair (2) +
///      path (14 − l).
library NettingStarkV2 {
    uint256 internal constant P = 0x0800000000000011000000000000000000000000000000000000000000000001;
    uint256 internal constant MASK_251 = (1 << 251) - 1;

    uint256 internal constant WIDTH = 40;
    uint256 internal constant LOG_LDE = 15;
    uint256 internal constant LDE = 1 << LOG_LDE;
    uint256 internal constant FRI_LAYERS = 7;
    uint256 internal constant REMAINDER = 32;
    uint256 internal constant QUERIES = 80;
    uint256 internal constant GRINDING_BITS = 26;
    uint256 internal constant ROWS = 1024;
    uint256 internal constant BLOCK = 128;
    uint256 internal constant ROUNDS = 91;
    uint256 internal constant AMOUNT_BITS = 50;
    uint256 internal constant MAX_AMOUNT = 1e15;

    uint256 internal constant OOD = 9;
    uint256 internal constant REM = 90;
    uint256 internal constant NONCE = 122;
    uint256 internal constant Q0 = 123;
    uint256 internal constant Q_STRIDE = 163;
    uint256 internal constant PROOF_WORDS = Q0 + QUERIES * Q_STRIDE;

    uint256 internal constant SHIFT = 3;
    uint256 internal constant OMEGA_LDE = 0x034b5d5d611b72061c3a6e5c8bdbd9b393898bc862ef8a01e3efc75d13a77460;
    uint256 internal constant OMEGA_LDE_INV = 0x038e7d59155023a76d3b276395c2c067b93dd56fe36060ec6503e80bf248b36c;
    uint256 internal constant OMEGA_ROWS = 0x0659d83946a03edd72406af6711825f5653d9e35dc125289a206c054ec89c4f1;
    uint256 internal constant ROW_LAST_POINT = 0x00ffbb44b8cc76db064426a2a4d6bafeaa47a4c08437c60404eeb1c0125ca33a;
    uint256 internal constant ROW_COMMIT_POINT = 0x05b22493d227912232b850d2ac115c053ccbcac652d676f2df8d175a4fc59d9a;
    uint256 internal constant OMEGA_BLOCK = 0x000fcad19556f9b8587781ce1b03a097efa6682256f9ddbcfdab65dbdd4af20f;
    uint256 internal constant SHIFT_INV = 0x02aaaaaaaaaaaab0555555555555555555555555555555555555555555555556;
    uint256 internal constant REM_SHIFT = 0x000000000000075648e690da5a4d2eefe4588f7cfb7be364804214818a867a01;
    uint256 internal constant OMEGA_REM = 0x00c92ecbfd121b58bc7924d5dd51a717c4d78992d0e87cd59f1bc8d7ff0cb347;
    uint256 internal constant INV_BLOCK = 0x07f0000000000010de0000000000000000000000000000000000000000000001;
    uint256 internal constant INV_2 = 0x0400000000000008800000000000000000000000000000000000000000000001;

    bytes internal constant SEED_TAG = "SETOFF/v2/stark-netting";
    uint256 internal constant LOG_TRACE = 11;
    uint256 internal constant LOG_BLOWUP = 3;
    uint256 internal constant SLOTS = 16;
    uint256 internal constant MEMBERS = 4;

    /// Public inputs: the statement the proof is bound to and what it proves about it.
    struct Public {
        bytes32 statementHash;
        uint256 commitment; // salted Poseidon commitment C to the obligations
        uint256 count;
        int256[4] nets; // per member slot: Σ received − Σ paid
        address[4] members; // address(0) = unused slot
    }

    error BadProof(uint256 code);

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

    /// a^(p−2) through the modexp precompile.
    function _inv(uint256 a) private view returns (uint256 r) {
        if (a == 0) revert BadProof(1);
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
    /// slice (the array's length word when start = 0), hashed in place, and that word restored.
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

    /// The 10 periodic columns at z (k0, k1, k2, rf, rp, idle, last, start, acc, chk): Lagrange on ⟨ω_128⟩ at z^8.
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

    function _packed(uint256[] memory r, uint256 x) private pure returns (uint256 v) {
        uint256 b = 13 * x;
        v = mulmod(16, r[b], P);
        for (uint256 m = 0; m < 4; m++) {
            v = addmod(v, addmod(mulmod(4 * m, r[b + 1 + m], P), mulmod(m, r[b + 5 + m], P), P), P);
        }
    }

    function _active(uint256[] memory r, uint256 x) private pure returns (uint256 e) {
        uint256 b = 13 * x;
        e = addmod(addmod(r[b + 1], r[b + 2], P), addmod(r[b + 3], r[b + 4], P), P);
    }

    function _balanceStep(uint256[] memory r, uint256 m) private pure returns (uint256) {
        uint256 s = addmod(
            mulmod(r[0], _sub(r[5 + m], r[1 + m]), P), mulmod(r[13], _sub(r[18 + m], r[14 + m]), P), P
        );
        return mulmod(INV_BLOCK, s, P);
    }

    function _countStep(uint256[] memory r) private pure returns (uint256) {
        return mulmod(INV_BLOCK, addmod(_active(r, 0), _active(r, 1), P), P);
    }

    function _slotConstraints(Acc memory a, uint256[] memory c, uint256[] memory n, uint256[10] memory per, uint256 x, uint256[4] memory valid)
        private
        pure
    {
        uint256 b = 13 * x;
        uint256 sd;
        uint256 sc;
        uint256 dc;
        uint256 invalid;
        for (uint256 m = 0; m < 4; m++) {
            uint256 d = c[b + 1 + m];
            uint256 cr = c[b + 5 + m];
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
        _push(a, _bool(c[b + 9]));
        _push(a, _bool(c[b + 10]));
        _push(a, mulmod(per[7], _sub(c[b + 11], c[b + 9]), P));
        _push(a, mulmod(per[7], _sub(c[b + 12], c[b + 10]), P));
        _push(a, mulmod(per[8], _sub(n[b + 11], addmod(mulmod(2, c[b + 11], P), n[b + 9], P)), P));
        _push(a, mulmod(per[8], _sub(n[b + 12], addmod(mulmod(2, c[b + 12], P), n[b + 10], P)), P));
        _push(a, mulmod(per[9], _sub(c[b + 11], _sub(amt, sd)), P));
        _push(a, mulmod(per[9], _sub(c[b + 12], _sub(mulmod(sd, MAX_AMOUNT, P), amt)), P));
        uint256 inner = _sub(1, per[6]);
        for (uint256 k = 0; k < 9; k++) {
            _push(a, mulmod(inner, _sub(n[b + k], c[b + k]), P));
        }
    }

    function _sharedConstraints(Acc memory a, uint256[] memory c, uint256[] memory n, uint256[10] memory per) private pure {
        uint256[3] memory y;
        for (uint256 j = 0; j < 3; j++) y[j] = addmod(c[31 + j], per[j], P);
        for (uint256 j = 0; j < 3; j++) _push(a, _sub(c[34 + j], mulmod(y[j], y[j], P)));
        for (uint256 j = 0; j < 3; j++) _push(a, _sub(c[37 + j], mulmod(c[34 + j], y[j], P)));
        uint256 roundSel = addmod(per[3], per[4], P);
        uint256 u0 = addmod(mulmod(per[3], c[37], P), mulmod(per[4], y[0], P), P);
        uint256 u1 = addmod(mulmod(per[3], c[38], P), mulmod(per[4], y[1], P), P);
        uint256 u2 = mulmod(roundSel, c[39], P);
        _push(a, _sub(mulmod(roundSel, n[31], P), addmod(addmod(mulmod(3, u0, P), u1, P), u2, P)));
        _push(a, _sub(mulmod(roundSel, n[32], P), addmod(_sub(u0, u1), u2, P)));
        _push(a, _sub(mulmod(roundSel, n[33], P), _sub(addmod(u0, u1, P), mulmod(2, u2, P))));
        for (uint256 j = 0; j < 3; j++) _push(a, mulmod(per[5], _sub(n[31 + j], c[31 + j]), P));
        _push(a, mulmod(per[6], _sub(n[31], addmod(c[31], _packed(n, 0), P)), P));
        _push(a, mulmod(per[6], _sub(n[32], addmod(c[32], _packed(n, 1), P)), P));
        _push(a, mulmod(per[6], _sub(n[33], c[33]), P));
        for (uint256 m = 0; m < 4; m++) _push(a, _sub(n[26 + m], addmod(c[26 + m], _balanceStep(c, m), P)));
        _push(a, _sub(n[30], addmod(c[30], _countStep(c), P)));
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
        uint256[4] memory valid;
        for (uint256 m = 0; m < 4; m++) valid[m] = pub.members[m] == address(0) ? 0 : 1;
        uint256[10] memory per = _periodic(z);
        Acc memory a = Acc(0, 1, alpha);
        _slotConstraints(a, c, n, per, 0, valid);
        _slotConstraints(a, c, n, per, 1, valid);
        _sharedConstraints(a, c, n, per);
        // transition divisor: (z^1024 − 1) / (z − ω^1023)
        uint256 h = mulmod(mulmod(a.sum, _sub(z, ROW_LAST_POINT), P), _inv(_sub(_pow(z, ROWS), 1)), P);
        // boundary constraints at row 0, at the commitment row and at the last row
        a.sum = 0;
        _push(a, _sub(c[31], _packed(c, 0)));
        _push(a, _sub(c[32], _packed(c, 1)));
        for (uint256 m = 0; m < 4; m++) _push(a, c[26 + m]);
        _push(a, c[30]);
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, 1)), P), P);
        a.sum = 0;
        _push(a, _sub(c[31], pub.commitment));
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, ROW_COMMIT_POINT)), P), P);
        a.sum = 0;
        for (uint256 m = 0; m < 4; m++) _push(a, _sub(addmod(c[26 + m], _balanceStep(c, m), P), _fe(pub.nets[m])));
        _push(a, _sub(addmod(c[30], _countStep(c), P), pub.count % P));
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, ROW_LAST_POINT)), P), P);
        return h == pr[OOD + 2 * WIDTH];
    }

    // ------------------------------------------------------------ the verifier

    /// keccak256 of the fixed parameters (13 uint256 words, the order of core's paramDigest): a v2 transcript can never
    /// be a transcript of other parameters, even ones with the same proof length.
    function paramDigest() internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                WIDTH, LOG_TRACE, LOG_BLOWUP, LOG_LDE, FRI_LAYERS, REMAINDER, QUERIES, GRINDING_BITS, ROUNDS, AMOUNT_BITS,
                MAX_AMOUNT, SLOTS, MEMBERS
            )
        );
    }

    function seed(Public memory pub) internal pure returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                SEED_TAG,
                paramDigest(),
                pub.statementHash,
                pub.commitment,
                pub.count,
                pub.nets,
                uint256(uint160(pub.members[0])),
                uint256(uint160(pub.members[1])),
                uint256(uint160(pub.members[2])),
                uint256(uint160(pub.members[3]))
            )
        );
    }

    struct Challenges {
        uint256 z;
        uint256 zw;
        uint256[] g; // γ^0 .. γ^80
        uint256[7] betas;
        uint256 cz; // Σ γ^2k T_k(z)
        uint256 czw; // Σ γ^(2k+1) T_k(ωz)
    }

    /// Whether `pr` is a valid proof for `pub`. Never reverts on a malformed proof of the right length.
    function verify(Public memory pub, uint256[] memory pr) internal view returns (bool) {
        if (pr.length != PROOF_WORDS) return false;
        if (pub.commitment >= P) return false;
        // public inputs in range, so their seed encoding is the only one (audit I-4)
        if (pub.count > SLOTS) return false;
        for (uint256 m = 0; m < 4; m++) {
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
        for (uint256 q = 0; q < QUERIES; q++) {
            s = _draw(s);
            if (!_query(pr, Q0 + q * Q_STRIDE, uint256(s) & (LDE - 1), ch)) return false;
        }
        return true;
    }

    function _query(uint256[] memory pr, uint256 o, uint256 idx, Challenges memory ch) private view returns (bool) {
        if (_merkle(pr, o + WIDTH, LOG_LDE, _hashWords(pr, o, WIDTH), idx) != bytes32(pr[0])) return false;
        if (_merkle(pr, o + WIDTH + 17, LOG_LDE, _hashWords(pr, o + WIDTH + 15, 2), idx) != bytes32(pr[1])) return false;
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
            uint256 hx = pr[o + WIDTH + 15];
            uint256 rx = pr[o + WIDTH + 16];
            if (hx >= P || rx >= P) return false;
            uint256 x = mulmod(SHIFT, _pow(OMEGA_LDE, idx), P);
            uint256 dz = _sub(x, ch.z);
            uint256 dzw = _sub(x, ch.zw);
            uint256 both = _inv(mulmod(dz, dzw, P));
            a = addmod(_sub(a, ch.cz), mulmod(ch.g[2 * WIDTH], _sub(hx, pr[OOD + 2 * WIDTH]), P), P);
            f = addmod(addmod(mulmod(a, mulmod(dzw, both, P), P), mulmod(_sub(b, ch.czw), mulmod(dz, both, P), P), P), rx, P);
        }
        uint256 p = o + WIDTH + 32;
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

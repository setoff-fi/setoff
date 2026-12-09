// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title NettingStarkV7 (NettingVerifierV7, court v12; docs/V7-DESIGN.md)
/// @notice NettingStarkV6's verifier, unchanged in what it accepts (same AIR_V6, same transcript and seed tag, same
///         proof layout, same prover), cut in two so that NettingVerifierV7 can spread one verification over several
///         transactions, each under the chain's 16,777,216-gas transaction cap:
///         - `begin`: V6's `verify` up to and including the draw of the 120 distinct query indices (public input
///           bounds, transcript, out-of-domain check, FRI betas, remainder, proof of work). It reads only the proof's
///           header, words 0..189.
///         - `query`: V6's `_query` for one query, on the header and that query's own 257 words.
///         `verify` = `begin` + `query` for every drawn index, in order, which is what V6's `verify` computes.
/// @dev Proof layout as NettingStarkV6: [0] trace root, [1] (H, R) root, [2..11] FRI layer roots, [12..83] T_k(z),
///      [84..155] T_k(ω·z), [156] H(z), [157..188] remainder, [189] nonce, then 120 queries of 257 words.
library NettingStarkV7 {
    uint256 internal constant P = 0x0800000000000011000000000000000000000000000000000000000000000001;
    uint256 internal constant MASK_251 = (1 << 251) - 1;

    uint256 internal constant MEMBERS = 8;
    uint256 internal constant SLOTS = 64;
    uint256 internal constant BAL = 21;
    uint256 internal constant CNT = 29;
    uint256 internal constant S0 = 30;
    uint256 internal constant MS = 39;
    uint256 internal constant ACC = 48;
    uint256 internal constant WIDTH = 72;
    uint256 internal constant LOG_TRACE = 14;
    uint256 internal constant LOG_BLOWUP = 3;
    uint256 internal constant LOG_LDE = 18;
    uint256 internal constant LDE = 1 << LOG_LDE;
    uint256 internal constant FRI_LAYERS = 10;
    uint256 internal constant REMAINDER = 32;
    uint256 internal constant QUERIES = 120;
    uint256 internal constant GRINDING_BITS = 26;
    uint256 internal constant ROWS = 8192;
    uint256 internal constant BLOCK = 128;
    uint256 internal constant ROUNDS = 91;
    uint256 internal constant AMOUNT_BITS = 50;
    uint256 internal constant MAX_AMOUNT = 1e15;
    uint256 internal constant TOP = 1 << 54;

    uint256 internal constant OOD = 2 + FRI_LAYERS; // 12
    uint256 internal constant REM = OOD + 2 * WIDTH + 1; // 157
    uint256 internal constant NONCE = REM + REMAINDER; // 189
    uint256 internal constant Q0 = NONCE + 1; // 190
    uint256 internal constant Q_STRIDE = 257;
    uint256 internal constant PROOF_WORDS = Q0 + QUERIES * Q_STRIDE; // 31,030

    uint256 internal constant SHIFT = 3;
    // core/scripts/stark-constants-v6.ts
    uint256 internal constant OMEGA_LDE = 0x04768803ef85256034f67453635f87997ff61841e411ee63ce7b0a8b9745a046;
    uint256 internal constant OMEGA_LDE_INV = 0x043a8517523f55a8f3776dfa6bcd79eaa84e9027d8d4bee30c0926df0c07573f;
    uint256 internal constant OMEGA_ROWS = 0x0363d70a6538624f68c341845689b2325c4564ebadf9bf788171e1da3112b02d;
    uint256 internal constant ROW_LAST_POINT = 0x06ba7cbe076e7f5dd73ddcd4d25979acdc2f028f06fa1b55b4a47f4c44ad0610;
    uint256 internal constant OMEGA_BLOCK = 0x000fcad19556f9b8587781ce1b03a097efa6682256f9ddbcfdab65dbdd4af20f;
    uint256 internal constant SHIFT_INV = 0x02aaaaaaaaaaaab0555555555555555555555555555555555555555555555556;
    uint256 internal constant REM_SHIFT = 0x016ee003a478d58cf1ddad53a0d6fdeb9e1ed7063c37fa3cd906d73d9159580e;
    uint256 internal constant OMEGA_REM = 0x00c92ecbfd121b58bc7924d5dd51a717c4d78992d0e87cd59f1bc8d7ff0cb347;
    uint256 internal constant INV_BLOCK = 0x07f0000000000010de0000000000000000000000000000000000000000000001;
    uint256 internal constant INV_2 = 0x0400000000000008800000000000000000000000000000000000000000000001;

    bytes internal constant SEED_TAG = "SETOFF/v6/stark-netting";

    struct Public {
        bytes32 statementHash;
        uint256 commitment; // C0
        uint256 commitment1; // C1
        uint256 count;
        int256[8] nets;
        address[8] members;
        uint256[16] roots; // [R_0,1, R_0,2, R_1,1, …]: each member slot's debt-set root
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

    function _hashWords(uint256[] memory pr, uint256 start, uint256 len) private pure returns (bytes32 h) {
        assembly {
            h := keccak256(add(pr, mul(add(start, 1), 32)), mul(len, 32))
        }
    }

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

    function _draw(bytes32 s) private pure returns (bytes32 h) {
        assembly {
            mstore(0, s)
            h := keccak256(0, 32)
        }
    }

    // ------------------------------------------------------------ the AIR

    function _roundConstant(uint256 i) private pure returns (uint256) {
        bytes memory d;
        if (i < 10) d = abi.encodePacked(bytes1(uint8(48 + i)));
        else if (i < 100) d = abi.encodePacked(bytes1(uint8(48 + i / 10)), bytes1(uint8(48 + (i % 10))));
        else d = abi.encodePacked(bytes1(uint8(48 + i / 100)), bytes1(uint8(48 + ((i / 10) % 10))), bytes1(uint8(48 + (i % 10))));
        return uint256(sha256(abi.encodePacked("Hades", d))) % P;
    }

    /// The 10 periodic columns at z (k0, k1, k2, rf, rp, idle, last, start, acc, chk): Lagrange on ⟨ω_128⟩ at z^64.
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

    function _packed(uint256[] memory r) private pure returns (uint256 v) {
        v = mulmod(16, r[0], P);
        for (uint256 m = 0; m < MEMBERS; m++) {
            uint256 dC = 4 * (m & 3) + 2 * TOP * (m >> 2);
            uint256 cC = (m & 3) + TOP * (m >> 2);
            v = addmod(v, addmod(mulmod(dC, r[1 + m], P), mulmod(cC, r[1 + MEMBERS + m], P), P), P);
        }
    }

    function _active(uint256[] memory r) private pure returns (uint256 e) {
        for (uint256 m = 0; m < MEMBERS; m++) e = addmod(e, r[1 + m], P);
    }

    function _balanceStep(uint256[] memory r, uint256 m) private pure returns (uint256) {
        return mulmod(INV_BLOCK, mulmod(r[0], _sub(r[1 + MEMBERS + m], r[1 + m]), P), P);
    }

    /// Σ_m d_m·acc_m,j (+ the slot value for lane 0): the debtor's state plus what it absorbs.
    function _selected(uint256[] memory r, uint256 j) private pure returns (uint256 e) {
        if (j == 0) e = _packed(r);
        for (uint256 m = 0; m < MEMBERS; m++) e = addmod(e, mulmod(r[1 + m], r[ACC + 3 * m + j], P), P);
    }

    function _slotConstraints(Acc memory a, uint256[] memory c, uint256[] memory n, uint256[10] memory per, uint256[8] memory valid)
        private
        pure
    {
        uint256 sd;
        uint256 sc;
        uint256 dc;
        uint256 invalid;
        for (uint256 m = 0; m < MEMBERS; m++) {
            uint256 d = c[1 + m];
            uint256 cr = c[1 + MEMBERS + m];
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
        uint256 amt = c[0];
        uint256 bx = 1 + 2 * MEMBERS;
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
            _push(a, mulmod(inner, _sub(n[k], c[k]), P));
        }
    }

    /// A Hades instance on lanes l..l+2 (squares at l + 3, cubes at l + 6): squares, cubes, rounds, idle rows.
    function _perm(Acc memory a, uint256[] memory c, uint256[] memory n, uint256[10] memory per, uint256 l) private pure {
        uint256[3] memory y;
        for (uint256 j = 0; j < 3; j++) y[j] = addmod(c[l + j], per[j], P);
        for (uint256 j = 0; j < 3; j++) _push(a, _sub(c[l + 3 + j], mulmod(y[j], y[j], P)));
        for (uint256 j = 0; j < 3; j++) _push(a, _sub(c[l + 6 + j], mulmod(c[l + 3 + j], y[j], P)));
        uint256 roundSel = addmod(per[3], per[4], P);
        uint256 u0 = addmod(mulmod(per[3], c[l + 6], P), mulmod(per[4], y[0], P), P);
        uint256 u1 = addmod(mulmod(per[3], c[l + 7], P), mulmod(per[4], y[1], P), P);
        uint256 u2 = mulmod(roundSel, c[l + 8], P);
        _push(a, _sub(mulmod(roundSel, n[l], P), addmod(addmod(mulmod(3, u0, P), u1, P), u2, P)));
        _push(a, _sub(mulmod(roundSel, n[l + 1], P), addmod(_sub(u0, u1), u2, P)));
        _push(a, _sub(mulmod(roundSel, n[l + 2], P), _sub(addmod(u0, u1, P), mulmod(2, u2, P))));
        for (uint256 j = 0; j < 3; j++) _push(a, mulmod(per[5], _sub(n[l + j], c[l + j]), P));
    }

    function _sharedConstraints(Acc memory a, uint256[] memory c, uint256[] memory n, uint256[10] memory per) private pure {
        // the commitment sponge, rate 1
        _perm(a, c, n, per, S0);
        _push(a, mulmod(per[6], _sub(n[S0], addmod(c[S0], _packed(n), P)), P));
        _push(a, mulmod(per[6], _sub(n[S0 + 1], c[S0 + 1]), P));
        _push(a, mulmod(per[6], _sub(n[S0 + 2], c[S0 + 2]), P));
        for (uint256 m = 0; m < MEMBERS; m++) _push(a, _sub(n[BAL + m], addmod(c[BAL + m], _balanceStep(c, m), P)));
        _push(a, _sub(n[CNT], addmod(c[CNT], mulmod(INV_BLOCK, _active(c), P), P)));
        // the selected-member permutation and its restart on the next block's debtor
        _perm(a, c, n, per, MS);
        for (uint256 j = 0; j < 3; j++) _push(a, mulmod(per[6], _sub(n[MS + j], _selected(n, j)), P));
        // the debt-set states: held, and on a block's last row the debtor's takes the permutation's output
        for (uint256 m = 0; m < MEMBERS; m++) {
            for (uint256 j = 0; j < 3; j++) {
                uint256 at = ACC + 3 * m + j;
                _push(a, _sub(_sub(n[at], c[at]), mulmod(per[6], mulmod(c[1 + m], _sub(c[MS + j], c[at]), P), P)));
            }
        }
    }

    function _boundary(Acc memory a, uint256[] memory c, uint256 z, Public memory pub) private view returns (uint256 h) {
        a.sum = 0;
        _push(a, _sub(c[S0], _packed(c)));
        _push(a, c[S0 + 1]);
        for (uint256 j = 0; j < 3; j++) _push(a, _sub(c[MS + j], _selected(c, j)));
        for (uint256 m = 0; m < MEMBERS; m++) _push(a, c[ACC + 3 * m]);
        for (uint256 m = 0; m < MEMBERS; m++) _push(a, c[BAL + m]);
        _push(a, c[CNT]);
        h = mulmod(a.sum, _inv(_sub(z, 1)), P);
        a.sum = 0;
        for (uint256 m = 0; m < MEMBERS; m++) _push(a, _sub(addmod(c[BAL + m], _balanceStep(c, m), P), _fe(pub.nets[m])));
        _push(a, _sub(addmod(c[CNT], mulmod(INV_BLOCK, _active(c), P), P), pub.count % P));
        _push(a, _sub(c[S0], pub.commitment));
        _push(a, _sub(c[S0 + 1], pub.commitment1));
        for (uint256 m = 0; m < MEMBERS; m++) {
            for (uint256 j = 1; j < 3; j++) {
                uint256 at = ACC + 3 * m + j;
                uint256 after_ = addmod(c[at], mulmod(c[1 + m], _sub(c[MS + j], c[at]), P), P);
                _push(a, _sub(after_, pub.roots[2 * m + j - 1]));
            }
        }
        h = addmod(h, mulmod(a.sum, _inv(_sub(z, ROW_LAST_POINT)), P), P);
    }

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
        _slotConstraints(a, c, n, per, valid);
        _sharedConstraints(a, c, n, per);
        // transition divisor: (z^8192 − 1) / (z − ω^8191)
        uint256 h = mulmod(mulmod(a.sum, _sub(z, ROW_LAST_POINT), P), _inv(_sub(_pow(z, ROWS), 1)), P);
        h = addmod(h, _boundary(a, c, z, pub), P);
        return h == pr[OOD + 2 * WIDTH];
    }

    // ------------------------------------------------------------ the verifier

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
        bytes memory domain = abi.encodePacked(block.chainid, uint256(uint160(address(this))));
        return keccak256(
            abi.encodePacked(
                SEED_TAG, paramDigest(), domain, pub.statementHash, pub.commitment, pub.commitment1, pub.count, pub.nets, ms, pub.roots
            )
        );
    }

    // ------------------------------------------------------------ split verification

    uint256 internal constant HEADER = Q0; // 190 words before the first query
    uint256 internal constant INDEX_BITS = LOG_LDE; // 18
    uint256 internal constant INDICES_PER_WORD = 256 / INDEX_BITS; // 14
    uint256 internal constant INDEX_WORDS = (QUERIES + INDICES_PER_WORD - 1) / INDICES_PER_WORD; // 9

    /// What the queries need from the transcript: z, γ, the FRI betas, and the drawn indices (18 bits each, 14 per word).
    struct Begun {
        uint256 z;
        uint256 gamma;
        uint256[10] betas;
        uint256[9] indices;
    }

    struct Challenges {
        uint256 z;
        uint256 zw;
        uint256[] g;
        uint256[10] betas;
        uint256 cz;
        uint256 czw;
    }

    function indexAt(uint256[9] memory indices, uint256 q) internal pure returns (uint256) {
        return (indices[q / INDICES_PER_WORD] >> (INDEX_BITS * (q % INDICES_PER_WORD))) & (LDE - 1);
    }

    /// V6's `verify` up to the queries, on the header `hdr` (words 0..189 of the proof). `ok` is false where V6's
    /// `verify` returns false before its first query.
    function begin(Public memory pub, uint256[] memory hdr) internal view returns (bool ok, Begun memory b) {
        if (hdr.length != HEADER) return (false, b);
        if (pub.commitment >= P || pub.commitment1 >= P) return (false, b);
        if (pub.count > SLOTS) return (false, b);
        for (uint256 m = 0; m < MEMBERS; m++) {
            if (pub.nets[m] >= int256(1 << 128) || pub.nets[m] <= -int256(1 << 128)) return (false, b);
        }
        for (uint256 i = 0; i < 2 * MEMBERS; i++) if (pub.roots[i] >= P) return (false, b);
        bytes32 s = seed(pub);
        s = _hash2(s, bytes32(hdr[0]));
        s = _draw(s);
        uint256 alpha = uint256(s) & MASK_251;
        s = _hash2(s, bytes32(hdr[1]));
        s = _draw(s);
        b.z = uint256(s) & MASK_251;
        if (_pow(b.z, ROWS) == 1) return (false, b);
        if (hdr[OOD + 2 * WIDTH] >= P) return (false, b);
        s = _absorbWords(s, hdr, OOD, 2 * WIDTH + 1);
        s = _draw(s);
        b.gamma = uint256(s) & MASK_251;
        if (!_checkOod(hdr, alpha, b.z, pub)) return (false, b);
        for (uint256 l = 0; l < FRI_LAYERS; l++) {
            s = _hash2(s, bytes32(hdr[2 + l]));
            s = _draw(s);
            b.betas[l] = uint256(s) & MASK_251;
        }
        for (uint256 i = 0; i < REMAINDER; i++) if (hdr[REM + i] >= P) return (false, b);
        s = _absorbWords(s, hdr, REM, REMAINDER);
        if (hdr[NONCE] >= 1 << 64) return (false, b);
        {
            bytes32 h;
            uint64 nonce = uint64(hdr[NONCE]);
            assembly {
                mstore(0, s)
                mstore(32, shl(192, nonce))
                h := keccak256(0, 40)
            }
            if (uint256(h) >> (256 - GRINDING_BITS) != 0) return (false, b);
            s = h;
        }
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
            b.indices[q / INDICES_PER_WORD] |= idx << (INDEX_BITS * (q % INDICES_PER_WORD));
        }
        ok = true;
    }

    /// The challenges every query uses, from what `begin` kept and the header: z·ω, γ's powers, and the combined
    /// out-of-domain values (V6's `verify` computes the same before its query loop).
    function challenges(uint256[] memory hdr, uint256 z, uint256 gamma, uint256[10] memory betas) internal pure returns (Challenges memory ch) {
        ch.z = z;
        ch.zw = mulmod(z, OMEGA_ROWS, P);
        ch.betas = betas;
        ch.g = new uint256[](2 * WIDTH + 1);
        ch.g[0] = 1;
        for (uint256 k = 1; k <= 2 * WIDTH; k++) ch.g[k] = mulmod(ch.g[k - 1], gamma, P);
        for (uint256 k = 0; k < WIDTH; k++) {
            ch.cz = addmod(ch.cz, mulmod(ch.g[2 * k], hdr[OOD + k], P), P);
            ch.czw = addmod(ch.czw, mulmod(ch.g[2 * k + 1], hdr[OOD + WIDTH + k], P), P);
        }
    }

    /// V6's `_query` for one query: `q` holds that query's 257 words (trace salt, row, path, (H, R) salt, H, R, path,
    /// then per FRI layer the pair and its path), `hdr` the proof's header (roots, H(z), remainder).
    function query(uint256[] memory hdr, uint256[] memory q, uint256 idx, Challenges memory ch) internal view returns (bool) {
        if (q.length != Q_STRIDE) return false;
        uint256 o = 1;
        uint256 hr = o + WIDTH + LOG_LDE + 1;
        if (_merkle(q, o + WIDTH, LOG_LDE, _hashWords(q, 0, WIDTH + 1), idx) != bytes32(hdr[0])) return false;
        if (_merkle(q, hr + 2, LOG_LDE, _hashWords(q, hr - 1, 3), idx) != bytes32(hdr[1])) return false;
        uint256 f;
        {
            uint256 a;
            uint256 b;
            for (uint256 k = 0; k < WIDTH; k++) {
                uint256 t = q[o + k];
                if (t >= P) return false;
                a = addmod(a, mulmod(ch.g[2 * k], t, P), P);
                b = addmod(b, mulmod(ch.g[2 * k + 1], t, P), P);
            }
            uint256 hx = q[hr];
            uint256 rx = q[hr + 1];
            if (hx >= P || rx >= P) return false;
            uint256 x = mulmod(SHIFT, _pow(OMEGA_LDE, idx), P);
            uint256 dz = _sub(x, ch.z);
            uint256 dzw = _sub(x, ch.zw);
            uint256 both = _inv(mulmod(dz, dzw, P));
            a = addmod(_sub(a, ch.cz), mulmod(ch.g[2 * WIDTH], _sub(hx, hdr[OOD + 2 * WIDTH]), P), P);
            f = addmod(addmod(mulmod(a, mulmod(dzw, both, P), P), mulmod(_sub(b, ch.czw), mulmod(dz, both, P), P), P), rx, P);
        }
        uint256 p = hr + 2 + LOG_LDE;
        uint256 si = SHIFT_INV;
        uint256 oi = OMEGA_LDE_INV;
        for (uint256 l = 0; l < FRI_LAYERS; l++) {
            uint256 depth = LOG_LDE - 1 - l;
            uint256 half = 1 << depth;
            uint256 leaf = idx & (half - 1);
            uint256 lo = q[p];
            uint256 hi = q[p + 1];
            if (lo >= P || hi >= P) return false;
            if (_merkle(q, p + 2, depth, _hash2(bytes32(lo), bytes32(hi)), leaf) != bytes32(hdr[2 + l])) return false;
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
        for (uint256 i = REMAINDER; i > 0; i--) v = addmod(mulmod(v, xr, P), hdr[REM + i - 1], P);
        return v == f;
    }

    /// The whole verification in one call (tests; equal to NettingStarkV6.verify on every input).
    function verify(Public memory pub, uint256[] memory pr) internal view returns (bool) {
        if (pr.length != PROOF_WORDS) return false;
        uint256[] memory hdr = new uint256[](HEADER);
        for (uint256 i = 0; i < HEADER; i++) hdr[i] = pr[i];
        (bool ok, Begun memory b) = begin(pub, hdr);
        if (!ok) return false;
        Challenges memory ch = challenges(hdr, b.z, b.gamma, b.betas);
        uint256[] memory q = new uint256[](Q_STRIDE);
        for (uint256 k = 0; k < QUERIES; k++) {
            for (uint256 i = 0; i < Q_STRIDE; i++) q[i] = pr[Q0 + k * Q_STRIDE + i];
            if (!query(hdr, q, indexAt(b.indices, k), ch)) return false;
        }
        return true;
    }
}

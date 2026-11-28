//! The obligation commitment of the on-chain netting STARK (core/src/stark/poseidon.ts, netting-proof.ts), so the zkVM
//! proof can bind it to the signed obligations: Poseidon over the Stark252 field with Starknet's "Hades" parameters
//! (width 3, x^3, 4 + 4 full rounds around 83 partial rounds, MDS [[3,1,1],[1,-1,1],[1,1,-2]], constant i =
//! SHA-256("Hades" ‖ decimal i) mod p), as a salted sponge (rate 2, capacity 1 = the salt) over 16 slot values
//! `v = 16·amount + 4·debtorSlot + creditorSlot`, zeros after the last obligation; C = first lane.
use alloc::vec::Vec;
use ark_ff::fields::{Fp256, MontBackend, MontConfig};
use ark_ff::{BigInteger, PrimeField, Zero};

#[derive(MontConfig)]
#[modulus = "3618502788666131213697322783095070105623107215331596699973092056135872020481"]
#[generator = "3"]
pub struct StarkConfig;
pub type Fe = Fp256<MontBackend<StarkConfig, 4>>;

pub const ROUNDS_FULL: usize = 8;
pub const ROUNDS_PARTIAL: usize = 83;
pub const ROUNDS: usize = ROUNDS_FULL + ROUNDS_PARTIAL;
/// Obligation slots and member slots of the on-chain AIR.
pub const SLOTS: usize = 16;
pub const MEMBERS: usize = 4;

/// Big-endian bytes, reduced mod p.
pub fn fe_from_be(b: &[u8]) -> Fe {
    Fe::from_be_bytes_mod_order(b)
}

pub fn fe_to_be(x: &Fe) -> [u8; 32] {
    let v = x.into_bigint().to_bytes_be();
    let mut out = [0u8; 32];
    out[32 - v.len()..].copy_from_slice(&v);
    out
}

pub fn round_constants(sha256: &dyn Fn(&[u8]) -> [u8; 32]) -> Vec<[Fe; 3]> {
    let mut buf = Vec::with_capacity(16);
    (0..ROUNDS)
        .map(|r| {
            let mut k = [Fe::zero(); 3];
            for (j, kj) in k.iter_mut().enumerate() {
                buf.clear();
                buf.extend_from_slice(b"Hades");
                let mut n = 3 * r + j;
                let mut digits = [0u8; 8];
                let mut len = 0;
                loop {
                    digits[len] = b'0' + (n % 10) as u8;
                    len += 1;
                    n /= 10;
                    if n == 0 {
                        break;
                    }
                }
                for d in digits[..len].iter().rev() {
                    buf.push(*d);
                }
                *kj = fe_from_be(&sha256(&buf));
            }
            k
        })
        .collect()
}

fn is_full(r: usize) -> bool {
    r < ROUNDS_FULL / 2 || r >= ROUNDS_FULL / 2 + ROUNDS_PARTIAL
}

fn cube(x: Fe) -> Fe {
    x * x * x
}

pub fn hades(s: [Fe; 3], rc: &[[Fe; 3]]) -> [Fe; 3] {
    let mut s = s;
    for (r, k) in rc.iter().enumerate() {
        let y = [s[0] + k[0], s[1] + k[1], s[2] + k[2]];
        let u = if is_full(r) { [cube(y[0]), cube(y[1]), cube(y[2])] } else { [y[0], y[1], cube(y[2])] };
        let three = Fe::from(3u64);
        let two = Fe::from(2u64);
        s = [three * u[0] + u[1] + u[2], u[0] - u[1] + u[2], u[0] + u[1] - two * u[2]];
    }
    s
}

/// s ← (0, 0, salt); for each pair (x, y): s ← hades(s + (x, y, 0)); C = s[0].
pub fn salted_sponge(salt: Fe, values: &[Fe], rc: &[[Fe; 3]]) -> Fe {
    let mut s = [Fe::zero(), Fe::zero(), salt];
    for pair in values.chunks(2) {
        s = hades([s[0] + pair[0], s[1] + pair[1], s[2]], rc);
    }
    s[0]
}

/// `16·amount + 4·debtorSlot + creditorSlot`.
pub fn packed(amount: u64, debtor: usize, creditor: usize) -> Fe {
    Fe::from(amount) * Fe::from(16u64) + Fe::from((4 * debtor + creditor) as u64)
}

/// The commitment over (debtorSlot, creditorSlot, amount) in inbox order, or None past the AIR's 16 / 4 limits.
pub fn commitment(salt: Fe, flows: &[(usize, usize, u64)], parties: usize, sha256: &dyn Fn(&[u8]) -> [u8; 32]) -> Option<Fe> {
    if flows.len() > SLOTS || parties > MEMBERS {
        return None;
    }
    let mut v: Vec<Fe> = flows.iter().map(|&(d, c, a)| packed(a, d, c)).collect();
    v.resize(SLOTS, Fe::zero());
    Some(salted_sponge(salt, &v, &round_constants(sha256)))
}

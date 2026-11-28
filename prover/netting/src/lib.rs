//! The Setoff netting relation (docs/PROTOCOL.md §3.2–3.4, §3.12), exactly as the zkVM guest proves it.
//!
//! `check` takes an epoch's opening, the operator's statement and the obligations the statement commits to, and
//! succeeds only if
//!
//! * every obligation decodes strictly, is in the opening's scope (chain, rollup, epoch), has `0 < amount ≤ 10^15`,
//!   `debtor ≠ creditor`, both parties listed in the opening with a settlement account, a fresh `(debtor, seq)`, and
//!   the epoch's gross stays ≤ 2^63 − 1;
//! * (with signatures) each obligation is signed with ML-DSA-87 by its debtor's key, the keys being those listed in
//!   the input for every party of the opening, in opening order;
//! * the statement is byte for byte the one these obligations imply: same scope and `settleBy` as the opening,
//!   `obligationsHash = H(H(o_1) | … | H(o_n))`, `count = n` and the deterministic net payment plan.
//!
//! It returns the public journal:
//! `"SETOFF/v1/stark" | version | flags | H(opening) | H(statement) | H(keys) | C`, where `C` is the salted Poseidon
//! commitment of the same obligations that the on-chain netting STARK takes as its public input (`poseidon.rs`).
//! Nothing about any obligation is in it.
#![no_std]
extern crate alloc;

pub mod poseidon;

use alloc::vec::Vec;

pub type Hash = [u8; 32];
pub type Addr = [u8; 20];

pub const JOURNAL_TAG: &[u8] = b"SETOFF/v1/stark";
pub const JOURNAL_VERSION: u8 = 2;
pub const JOURNAL_LEN: usize = JOURNAL_TAG.len() + 2 + 4 * 32;
/// Journal flag: every obligation's ML-DSA-87 signature was checked inside the proof.
pub const FLAG_SIGNATURES: u8 = 1;
/// Journal flag: `C` is the salted Poseidon commitment of the obligations (absent: no salt, or past 16 / 4 slots).
pub const FLAG_COMMITMENT: u8 = 2;

pub const SIG_LEN: usize = 4627;
pub const PK_LEN: usize = 2592;
pub const MAX_OBLIGATION_UQOR: u64 = 1_000_000_000_000_000;
pub const MAX_EPOCH_GROSS_UQOR: u64 = (1u64 << 63) - 1;

const TAG_OPEN: &[u8] = b"SETOFF/v1/open";
const TAG_OBLIG: &[u8] = b"SETOFF/v1/oblig";
const TAG_STMT: &[u8] = b"SETOFF/v1/stmt";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    Short,
    Trailing,
    Tag,
    Utf8,
    DuplicateMember,
    Scope,
    ZeroAmount,
    AmountCap,
    GrossCap,
    SelfObligation,
    NotParty,
    DuplicateSeq,
    BadSignature,
    KeyCount,
    StatementScope,
    StatementMismatch,
    TooManyPayments,
    Input,
}

/// Strict big-endian reader (the same rules as `Reader` in core/src/bytes.ts).
pub struct Reader<'a> {
    b: &'a [u8],
    o: usize,
}

impl<'a> Reader<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Self { b, o: 0 }
    }
    pub fn offset(&self) -> usize {
        self.o
    }
    pub fn bytes(&mut self, n: usize) -> Result<&'a [u8], Error> {
        if self.o + n > self.b.len() {
            return Err(Error::Short);
        }
        let s = &self.b[self.o..self.o + n];
        self.o += n;
        Ok(s)
    }
    pub fn u8(&mut self) -> Result<u8, Error> {
        Ok(self.bytes(1)?[0])
    }
    pub fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_be_bytes(self.bytes(4)?.try_into().unwrap()))
    }
    pub fn u64(&mut self) -> Result<u64, Error> {
        Ok(u64::from_be_bytes(self.bytes(8)?.try_into().unwrap()))
    }
    pub fn str8(&mut self) -> Result<&'a [u8], Error> {
        let n = self.u8()? as usize;
        let s = self.bytes(n)?;
        core::str::from_utf8(s).map_err(|_| Error::Utf8)?;
        Ok(s)
    }
    pub fn addr(&mut self) -> Result<Addr, Error> {
        Ok(self.bytes(20)?.try_into().unwrap())
    }
    pub fn expect(&mut self, tag: &[u8]) -> Result<(), Error> {
        if self.bytes(tag.len())? != tag {
            return Err(Error::Tag);
        }
        Ok(())
    }
    pub fn done(&self) -> Result<(), Error> {
        if self.o != self.b.len() {
            return Err(Error::Trailing);
        }
        Ok(())
    }
}

pub struct Opening<'a> {
    pub chain_id: &'a [u8],
    pub rollup_id: &'a [u8],
    pub epoch: u64,
    pub settle_by: u64,
    pub members: Vec<(Addr, [u8; 32])>,
}

pub fn decode_opening(b: &[u8]) -> Result<Opening<'_>, Error> {
    let mut r = Reader::new(b);
    r.expect(TAG_OPEN)?;
    let chain_id = r.str8()?;
    let rollup_id = r.str8()?;
    let epoch = r.u64()?;
    let settle_by = r.u64()?;
    let n = r.u8()? as usize;
    let mut members: Vec<(Addr, [u8; 32])> = Vec::with_capacity(n);
    for _ in 0..n {
        let m = r.addr()?;
        let acc: [u8; 32] = r.bytes(32)?.try_into().unwrap();
        if members.iter().any(|(x, _)| *x == m) {
            return Err(Error::DuplicateMember);
        }
        members.push((m, acc));
    }
    r.done()?;
    Ok(Opening { chain_id, rollup_id, epoch, settle_by, members })
}

impl Opening<'_> {
    /// Trading members: listed with a non-zero settlement account (watchtowers and observers list zeros).
    pub fn parties(&self) -> impl Iterator<Item = &Addr> {
        self.members.iter().filter(|(_, acc)| acc.iter().any(|&x| x != 0)).map(|(m, _)| m)
    }
    pub fn is_party(&self, a: &Addr) -> bool {
        self.parties().any(|m| m == a)
    }
}

pub struct Obligation<'a> {
    pub chain_id: &'a [u8],
    pub rollup_id: &'a [u8],
    pub epoch: u64,
    pub seq: u64,
    pub debtor: Addr,
    pub creditor: Addr,
    pub amount: u64,
    pub body: &'a [u8],
    pub sig: &'a [u8],
}

/// Decodes an obligation's exact bytes (body | ML-DSA-87 signature, no padding).
pub fn decode_obligation(b: &[u8]) -> Result<Obligation<'_>, Error> {
    let mut r = Reader::new(b);
    r.expect(TAG_OBLIG)?;
    let chain_id = r.str8()?;
    let rollup_id = r.str8()?;
    let epoch = r.u64()?;
    let seq = r.u64()?;
    let debtor = r.addr()?;
    let creditor = r.addr()?;
    let amount = r.u64()?;
    r.str8()?; // memo
    let body_len = r.offset();
    let sig = r.bytes(SIG_LEN)?;
    r.done()?;
    if amount == 0 {
        return Err(Error::ZeroAmount);
    }
    Ok(Obligation { chain_id, rollup_id, epoch, seq, debtor, creditor, amount, body: &b[..body_len], sig })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Payment {
    pub debtor: Addr,
    pub creditor: Addr,
    pub amount: u64,
}

/// Net per member (`i128` cannot overflow under the gross cap), then the deterministic plan of §3.3.
pub fn payment_plan(obligations: &[(Addr, Addr, u64)]) -> Vec<Payment> {
    let mut nets: Vec<(Addr, i128)> = Vec::new();
    let mut add = |m: Addr, d: i128| match nets.iter_mut().find(|(x, _)| *x == m) {
        Some((_, v)) => *v += d,
        None => nets.push((m, d)),
    };
    for &(d, c, a) in obligations {
        add(d, -(a as i128));
        add(c, a as i128);
    }
    nets.sort_by(|a, b| a.0.cmp(&b.0));
    let mut debtors: Vec<(Addr, i128)> = nets.iter().filter(|(_, v)| *v < 0).map(|(m, v)| (*m, -*v)).collect();
    let mut creditors: Vec<(Addr, i128)> = nets.iter().filter(|(_, v)| *v > 0).map(|(m, v)| (*m, *v)).collect();
    let (mut i, mut j) = (0, 0);
    let mut plan = Vec::new();
    while i < debtors.len() && j < creditors.len() {
        let amount = debtors[i].1.min(creditors[j].1);
        plan.push(Payment { debtor: debtors[i].0, creditor: creditors[j].0, amount: amount as u64 });
        debtors[i].1 -= amount;
        creditors[j].1 -= amount;
        if debtors[i].1 == 0 {
            i += 1;
        }
        if creditors[j].1 == 0 {
            j += 1;
        }
    }
    plan
}

fn str8(out: &mut Vec<u8>, s: &[u8]) {
    out.push(s.len() as u8);
    out.extend_from_slice(s);
}

/// `encodeStatement` of core/src/messages.ts.
pub fn encode_statement(o: &Opening, obligations_hash: &Hash, count: u32, plan: &[Payment]) -> Result<Vec<u8>, Error> {
    if plan.len() > 255 {
        return Err(Error::TooManyPayments);
    }
    let mut out = Vec::with_capacity(64 + plan.len() * 48);
    out.extend_from_slice(TAG_STMT);
    str8(&mut out, o.chain_id);
    str8(&mut out, o.rollup_id);
    out.extend_from_slice(&o.epoch.to_be_bytes());
    out.extend_from_slice(&o.settle_by.to_be_bytes());
    out.extend_from_slice(obligations_hash);
    out.extend_from_slice(&count.to_be_bytes());
    out.push(plan.len() as u8);
    for p in plan {
        out.extend_from_slice(&p.debtor);
        out.extend_from_slice(&p.creditor);
        out.extend_from_slice(&p.amount.to_be_bytes());
    }
    Ok(out)
}

/// What the guest reads: the opening, the statement, the obligations and (optionally) every party's ML-DSA-87 key.
pub struct Input<'a> {
    pub opening: &'a [u8],
    pub statement: &'a [u8],
    pub obligations: Vec<&'a [u8]>,
    /// One ML-DSA-87 public key per party of the opening, in opening order; empty = signatures not checked.
    pub keys: Vec<&'a [u8]>,
    /// The commitment salt (32 bytes, big-endian, reduced mod p), or empty for no commitment.
    pub salt: &'a [u8],
}

/// `u32 len | opening | u32 len | statement | u32 n | n × (u32 len | obligation) | u32 k | k × key(2592)
///  | u32 len | salt (0 or 32 bytes)`.
pub fn encode_input(i: &Input) -> Vec<u8> {
    let mut out = Vec::new();
    let mut put = |b: &[u8], out: &mut Vec<u8>| {
        out.extend_from_slice(&(b.len() as u32).to_be_bytes());
        out.extend_from_slice(b);
    };
    put(i.opening, &mut out);
    put(i.statement, &mut out);
    out.extend_from_slice(&(i.obligations.len() as u32).to_be_bytes());
    for o in &i.obligations {
        put(o, &mut out);
    }
    out.extend_from_slice(&(i.keys.len() as u32).to_be_bytes());
    for k in &i.keys {
        out.extend_from_slice(k);
    }
    put(i.salt, &mut out);
    out
}

pub fn decode_input(b: &[u8]) -> Result<Input<'_>, Error> {
    let mut r = Reader::new(b);
    let opening = { let n = r.u32()? as usize; r.bytes(n)? };
    let statement = { let n = r.u32()? as usize; r.bytes(n)? };
    let n = r.u32()? as usize;
    let mut obligations = Vec::with_capacity(n.min(4096));
    for _ in 0..n {
        let l = r.u32()? as usize;
        obligations.push(r.bytes(l)?);
    }
    let k = r.u32()? as usize;
    let mut keys = Vec::with_capacity(k.min(255));
    for _ in 0..k {
        keys.push(r.bytes(PK_LEN)?);
    }
    let salt = { let n = r.u32()? as usize; r.bytes(n)? };
    if !salt.is_empty() && salt.len() != 32 {
        return Err(Error::Input);
    }
    r.done()?;
    Ok(Input { opening, statement, obligations, keys, salt })
}

/// The ML-DSA-87 check the guest runs (pure ML-DSA, FIPS 204, empty context).
pub type SigCheck<'f> = &'f dyn Fn(&[u8], &[u8], &[u8]) -> bool;

/// Checks the relation and returns the journal. `sha256` is passed in so the guest can use the zkVM's SHA-256
/// accelerator; `verify(pk, message, sig)` is required when `input.keys` is not empty.
pub fn check(input: &Input, sha256: &dyn Fn(&[u8]) -> Hash, verify: Option<SigCheck>) -> Result<Vec<u8>, Error> {
    let o = decode_opening(input.opening)?;
    let parties: Vec<Addr> = o.parties().copied().collect();
    let with_sigs = !input.keys.is_empty();
    if with_sigs && (input.keys.len() != parties.len() || verify.is_none()) {
        return Err(Error::KeyCount);
    }
    let mut leaves: Vec<u8> = Vec::with_capacity(32 * input.obligations.len());
    let mut flows: Vec<(Addr, Addr, u64)> = Vec::with_capacity(input.obligations.len());
    let mut seen: Vec<(Addr, u64)> = Vec::new();
    let mut gross: u64 = 0;
    for bytes in &input.obligations {
        let ob = decode_obligation(bytes)?;
        if ob.chain_id != o.chain_id || ob.rollup_id != o.rollup_id || ob.epoch != o.epoch {
            return Err(Error::Scope);
        }
        if ob.debtor == ob.creditor {
            return Err(Error::SelfObligation);
        }
        if !o.is_party(&ob.debtor) || !o.is_party(&ob.creditor) {
            return Err(Error::NotParty);
        }
        if seen.iter().any(|&(d, s)| d == ob.debtor && s == ob.seq) {
            return Err(Error::DuplicateSeq);
        }
        if with_sigs {
            let idx = parties.iter().position(|p| *p == ob.debtor).ok_or(Error::NotParty)?;
            if !(verify.unwrap())(input.keys[idx], ob.body, ob.sig) {
                return Err(Error::BadSignature);
            }
        }
        if ob.amount > MAX_OBLIGATION_UQOR {
            return Err(Error::AmountCap);
        }
        gross = gross.checked_add(ob.amount).ok_or(Error::GrossCap)?;
        if gross > MAX_EPOCH_GROSS_UQOR {
            return Err(Error::GrossCap);
        }
        seen.push((ob.debtor, ob.seq));
        leaves.extend_from_slice(&sha256(bytes));
        flows.push((ob.debtor, ob.creditor, ob.amount));
    }
    let count: u32 = flows.len().try_into().map_err(|_| Error::Input)?;
    let expected = encode_statement(&o, &sha256(&leaves), count, &payment_plan(&flows))?;
    if expected != input.statement {
        // Distinguish a statement for another epoch from a wrong netting, for error messages only.
        let mut r = Reader::new(input.statement);
        let same_scope = r.expect(TAG_STMT).is_ok()
            && r.str8().ok() == Some(o.chain_id)
            && r.str8().ok() == Some(o.rollup_id)
            && r.u64().ok() == Some(o.epoch)
            && r.u64().ok() == Some(o.settle_by);
        return Err(if same_scope { Error::StatementMismatch } else { Error::StatementScope });
    }
    let mut keys = Vec::with_capacity(input.keys.len() * (20 + PK_LEN));
    for (p, k) in parties.iter().zip(input.keys.iter()) {
        if with_sigs {
            keys.extend_from_slice(p);
            keys.extend_from_slice(k);
        }
    }
    // The on-chain AIR's commitment: debtor and creditor as slots in the parties' (opening) order.
    let commitment = if input.salt.is_empty() {
        None
    } else {
        let slot = |a: &Addr| parties.iter().position(|p| p == a).unwrap();
        let slotted: Vec<(usize, usize, u64)> = flows.iter().map(|(d, c, a)| (slot(d), slot(c), *a)).collect();
        poseidon::commitment(poseidon::fe_from_be(input.salt), &slotted, parties.len(), sha256)
    };
    let mut j = Vec::with_capacity(JOURNAL_LEN);
    j.extend_from_slice(JOURNAL_TAG);
    j.push(JOURNAL_VERSION);
    j.push(if with_sigs { FLAG_SIGNATURES } else { 0 } | if commitment.is_some() { FLAG_COMMITMENT } else { 0 });
    j.extend_from_slice(&sha256(input.opening));
    j.extend_from_slice(&sha256(input.statement));
    j.extend_from_slice(&sha256(&keys));
    j.extend_from_slice(&commitment.map(|c| poseidon::fe_to_be(&c)).unwrap_or([0u8; 32]));
    Ok(j)
}

/// The public journal, decoded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Journal {
    pub version: u8,
    pub flags: u8,
    pub opening_hash: Hash,
    pub statement_hash: Hash,
    pub keys_hash: Hash,
    pub commitment: Hash,
}

pub fn decode_journal(b: &[u8]) -> Result<Journal, Error> {
    let mut r = Reader::new(b);
    r.expect(JOURNAL_TAG)?;
    let version = r.u8()?;
    let flags = r.u8()?;
    let opening_hash = r.bytes(32)?.try_into().unwrap();
    let statement_hash = r.bytes(32)?.try_into().unwrap();
    let keys_hash = r.bytes(32)?.try_into().unwrap();
    let commitment = r.bytes(32)?.try_into().unwrap();
    r.done()?;
    Ok(Journal { version, flags, opening_hash, statement_hash, keys_hash, commitment })
}

#[cfg(feature = "mldsa")]
pub mod mldsa {
    //! Pure ML-DSA-87 verification (FIPS 204, empty context), as `@qorechain/sdk`'s `pqcVerify`.
    use ml_dsa::{EncodedVerifyingKey, MlDsa87, Signature, VerifyingKey};

    pub fn verify(pk: &[u8], message: &[u8], sig: &[u8]) -> bool {
        let Ok(enc) = EncodedVerifyingKey::<MlDsa87>::try_from(pk) else { return false };
        let vk = VerifyingKey::<MlDsa87>::decode(&enc);
        let Ok(sig) = Signature::<MlDsa87>::try_from(sig) else { return false };
        vk.verify_with_context(message, &[], &sig)
    }
}

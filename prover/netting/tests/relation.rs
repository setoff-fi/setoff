// The relation against the shared vector core/test/vectors/stark.json (written by core's encoders).
use setoff_netting::*;
use sha2::{Digest, Sha256};

fn sha(b: &[u8]) -> Hash {
    Sha256::digest(b).into()
}

struct V {
    opening: Vec<u8>,
    statement: Vec<u8>,
    lying: Vec<u8>,
    obligations: Vec<Vec<u8>>,
    keys: Vec<Vec<u8>>,
    salt: Vec<u8>,
    commitment: Vec<u8>,
    input: Vec<u8>,
    journal: Vec<u8>,
}

fn vector() -> V {
    let j: serde_json::Value = serde_json::from_str(include_str!("../../../core/test/vectors/stark.json")).unwrap();
    let h = |k: &str| hex::decode(j[k].as_str().unwrap()).unwrap();
    let list = |k: &str| j[k].as_array().unwrap().iter().map(|x| hex::decode(x.as_str().unwrap()).unwrap()).collect();
    V { opening: h("opening"), statement: h("statement"), lying: h("lyingStatement"), obligations: list("obligations"), keys: list("keys"), salt: h("salt"), commitment: h("commitment"), input: h("input"), journal: h("journal") }
}

fn run(opening: &[u8], statement: &[u8], obligations: &[Vec<u8>], keys: &[Vec<u8>]) -> Result<Vec<u8>, Error> {
    run_salted(opening, statement, obligations, keys, &[])
}

fn run_salted(opening: &[u8], statement: &[u8], obligations: &[Vec<u8>], keys: &[Vec<u8>], salt: &[u8]) -> Result<Vec<u8>, Error> {
    let input = Input {
        salt,
        opening,
        statement,
        obligations: obligations.iter().map(|o| o.as_slice()).collect(),
        keys: keys.iter().map(|k| k.as_slice()).collect(),
    };
    let verify: SigCheck = &mldsa::verify;
    check(&input, &sha, Some(verify))
}

#[test]
fn input_encoding_matches_core() {
    let v = vector();
    let i = Input { opening: &v.opening, statement: &v.statement, obligations: v.obligations.iter().map(|o| o.as_slice()).collect(), keys: v.keys.iter().map(|k| k.as_slice()).collect(), salt: &v.salt };
    assert_eq!(encode_input(&i), v.input);
    let d = decode_input(&v.input).unwrap();
    assert_eq!(d.obligations.len(), 4);
    assert_eq!(d.keys.len(), 3);
    let mut trailing = v.input.clone();
    trailing.push(0);
    assert_eq!(decode_input(&trailing).err(), Some(Error::Trailing));
}

#[test]
fn honest_epoch_gives_the_journal_core_expects() {
    let v = vector();
    let j = run_salted(&v.opening, &v.statement, &v.obligations, &v.keys, &v.salt).unwrap();
    assert_eq!(j, v.journal);
    let d = decode_journal(&j).unwrap();
    assert_eq!(d.flags, FLAG_SIGNATURES | FLAG_COMMITMENT);
    // The same Poseidon commitment core computes for the on-chain AIR.
    assert_eq!(d.commitment.to_vec(), v.commitment);
    assert_eq!(d.statement_hash, sha(&v.statement));
    assert_eq!(d.opening_hash, sha(&v.opening));
}

#[test]
fn without_keys_the_journal_says_signatures_were_not_checked() {
    let v = vector();
    let j = decode_journal(&run(&v.opening, &v.statement, &v.obligations, &[]).unwrap()).unwrap();
    assert_eq!(j.flags, 0);
    assert_eq!(j.keys_hash, sha(b""));
    assert_eq!(j.commitment, [0u8; 32]);
}

#[test]
fn a_statement_that_misstates_the_netting_is_refused() {
    let v = vector();
    assert_eq!(run(&v.opening, &v.lying, &v.obligations, &v.keys).err(), Some(Error::StatementMismatch));
}

#[test]
fn dropping_reordering_or_repeating_an_obligation_is_refused() {
    let v = vector();
    let mut fewer = v.obligations.clone();
    fewer.pop();
    assert_eq!(run(&v.opening, &v.statement, &fewer, &v.keys).err(), Some(Error::StatementMismatch));
    let mut swapped = v.obligations.clone();
    swapped.swap(0, 1);
    assert_eq!(run(&v.opening, &v.statement, &swapped, &v.keys).err(), Some(Error::StatementMismatch));
    let mut repeated = v.obligations.clone();
    repeated.push(v.obligations[0].clone());
    assert_eq!(run(&v.opening, &v.statement, &repeated, &v.keys).err(), Some(Error::DuplicateSeq));
}

/// Offset of the amount field in an obligation (after tag, two str8, epoch, seq, debtor, creditor).
fn amount_offset(o: &[u8]) -> usize {
    let mut i = b"SETOFF/v1/oblig".len();
    i += 1 + o[i] as usize;
    i += 1 + o[i] as usize;
    i + 8 + 8 + 20 + 20
}

#[test]
fn a_tampered_obligation_fails_its_debtor_signature() {
    let v = vector();
    let mut t = v.obligations.clone();
    let at = amount_offset(&t[0]) + 7;
    t[0][at] ^= 1;
    assert_eq!(run(&v.opening, &v.statement, &t, &v.keys).err(), Some(Error::BadSignature));
    // Without signatures the change still shows: the leaf and the netting differ.
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::StatementMismatch));
}

#[test]
fn keys_must_be_the_parties_keys_in_opening_order() {
    let v = vector();
    let mut k = v.keys.clone();
    k.swap(0, 1);
    assert_eq!(run(&v.opening, &v.statement, &v.obligations, &k).err(), Some(Error::BadSignature));
    assert_eq!(run(&v.opening, &v.statement, &v.obligations, &k[..2]).err(), Some(Error::KeyCount));
}

#[test]
fn well_formedness_rules() {
    let v = vector();
    // Creditor replaced by the watchtower (listed with a zero account): not a party.
    let o = decode_opening(&v.opening).unwrap();
    let watchtower = o.members.last().unwrap().0;
    let mut t = v.obligations.clone();
    let c = amount_offset(&t[0]) - 20;
    t[0][c..c + 20].copy_from_slice(&watchtower);
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::NotParty));
    // Debtor = creditor.
    let mut t = v.obligations.clone();
    let d: Vec<u8> = t[0][c - 20..c].to_vec();
    t[0][c..c + 20].copy_from_slice(&d);
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::SelfObligation));
    // Zero and capped amounts.
    let a = amount_offset(&v.obligations[0]);
    let mut t = v.obligations.clone();
    t[0][a..a + 8].copy_from_slice(&0u64.to_be_bytes());
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::ZeroAmount));
    let mut t = v.obligations.clone();
    t[0][a..a + 8].copy_from_slice(&(MAX_OBLIGATION_UQOR + 1).to_be_bytes());
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::AmountCap));
    // Another epoch.
    let mut t = v.obligations.clone();
    let e = a - 20 - 20 - 8 - 1;
    t[0][e] ^= 1;
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::Scope));
    // Padding or a truncated signature.
    let mut t = v.obligations.clone();
    t[0].push(0);
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::Trailing));
    let mut t = v.obligations.clone();
    t[0].pop();
    assert_eq!(run(&v.opening, &v.statement, &t, &[]).err(), Some(Error::Short));
}

#[test]
fn an_opening_listing_a_member_twice_is_void() {
    let v = vector();
    let mut o = v.opening.clone();
    let n_at = o.len() - 4 * 52 - 1;
    o[n_at] += 1;
    let first: Vec<u8> = o[n_at + 1..n_at + 53].to_vec();
    o.extend_from_slice(&first);
    assert_eq!(decode_opening(&o).err(), Some(Error::DuplicateMember));
}

#[test]
fn a_statement_for_another_epoch_is_a_scope_error() {
    let v = vector();
    let mut s = v.statement.clone();
    let e = b"SETOFF/v1/stmt".len() + 1 + s[b"SETOFF/v1/stmt".len()] as usize;
    let e = e + 1 + s[e] as usize + 7;
    s[e] ^= 1;
    assert_eq!(run(&v.opening, &s, &v.obligations, &v.keys).err(), Some(Error::StatementScope));
}

#[test]
fn payment_plan_is_the_deterministic_plan() {
    let a = [1u8; 20];
    let b = [2u8; 20];
    let c = [3u8; 20];
    // a owes b 10, b owes c 10: b nets to zero, a pays c directly.
    assert_eq!(payment_plan(&[(a, b, 10), (b, c, 10)]), vec![Payment { debtor: a, creditor: c, amount: 10 }]);
    // A cycle nets to nothing.
    assert!(payment_plan(&[(a, b, 4), (b, c, 4), (c, a, 4)]).is_empty());
    // Two debtors, one creditor: debtors in address order.
    assert_eq!(
        payment_plan(&[(c, a, 3), (b, a, 2)]),
        vec![Payment { debtor: b, creditor: a, amount: 2 }, Payment { debtor: c, creditor: a, amount: 3 }],
    );
    assert!(payment_plan(&[]).is_empty());
}

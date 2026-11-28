// The STARK guest: reads one epoch (opening, statement, obligations, the parties' ML-DSA-87 keys) as a private input,
// checks the netting relation of docs/PROTOCOL.md §3.12 and commits only the journal (hashes, no obligation data).
use risc0_zkvm::guest::env;
use risc0_zkvm::sha::{Impl, Sha256};

fn sha256(b: &[u8]) -> [u8; 32] {
    Impl::hash_bytes(b).as_bytes().try_into().unwrap()
}

fn main() {
    let mut len = [0u8; 4];
    env::read_slice(&mut len);
    let mut frame = vec![0u8; u32::from_le_bytes(len) as usize];
    env::read_slice(&mut frame);
    let input = setoff_netting::decode_input(&frame).expect("input");
    let verify: setoff_netting::SigCheck = &setoff_netting::mldsa::verify;
    let journal = setoff_netting::check(&input, &sha256, Some(verify)).expect("netting relation");
    env::commit_slice(&journal);
}

//! setoff-stark: proves and verifies the netting STARK of one Setoff epoch (docs/PROTOCOL.md §3.12).
//!
//!   setoff-stark image-id                         the guest's image ID (what every verifier pins)
//!   setoff-stark execute <input.bin>              run the guest without proving: cycles and journal
//!   setoff-stark prove <input.bin> <bundle.json>  prove (RISC Zero succinct STARK receipt) and write the bundle
//!   setoff-stark verify <bundle.json>             verify the receipt against the pinned image ID, print the journal
//!
//! `input.bin` is `setoff_netting::encode_input` (private: it holds the obligations). The bundle holds only the
//! receipt and the journal. Proving uses the local `r0vm` (set RISC0_SERVER_PATH to pick one); no network.
use std::time::Instant;

use base64::Engine;
use risc0_zkvm::{default_executor, default_prover, ExecutorEnv, InnerReceipt, ProverOpts, Receipt};
use serde::{Deserialize, Serialize};
use setoff_stark_methods::{SETOFF_NETTING_GUEST_ELF, SETOFF_NETTING_GUEST_ID};
use sha2::{Digest as _, Sha256};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bundle {
    format: String,
    zkvm: String,
    receipt_kind: String,
    image_id: String,
    journal: String,
    receipt_sha256: String,
    stats: Stats,
    receipt: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    total_cycles: u64,
    user_cycles: u64,
    segments: usize,
    prove_seconds: f64,
    receipt_bytes: usize,
}

fn image_id_hex() -> String {
    hex::encode(risc0_zkvm::sha::Digest::from(SETOFF_NETTING_GUEST_ID).as_bytes())
}

/// Earlier image IDs of this same guest source whose receipts stay verifiable: `f11b9e32…` is the local (macOS, rzup)
/// build pinned before the reproducible Docker build; the epoch 19 receipt and the on-chain verifiers' `imageId` name it.
/// Every new receipt is proved with the Docker build (`prover/IMAGE_ID`).
pub const EARLIER_IMAGE_IDS: &[&str] = &["f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e"];

fn journal_json(j: &[u8]) -> serde_json::Value {
    let d = setoff_netting::decode_journal(j).expect("journal");
    serde_json::json!({
        "version": d.version,
        "signaturesChecked": d.flags & setoff_netting::FLAG_SIGNATURES != 0,
        "openingHash": hex::encode(d.opening_hash),
        "statementHash": hex::encode(d.statement_hash),
        "keysHash": hex::encode(d.keys_hash),
        "commitment": hex::encode(d.commitment),
        "commitmentBound": d.flags & setoff_netting::FLAG_COMMITMENT != 0,
    })
}

fn env_for(input: &[u8]) -> ExecutorEnv<'static> {
    // Check the relation natively first: a bad input fails here with a readable error instead of a guest panic.
    let decoded = setoff_netting::decode_input(input).unwrap_or_else(|e| fail(&format!("input: {e:?}")));
    let sha = |b: &[u8]| -> [u8; 32] { Sha256::digest(b).into() };
    let verify: setoff_netting::SigCheck = &setoff_netting::mldsa::verify;
    if let Err(e) = setoff_netting::check(&decoded, &sha, Some(verify)) {
        fail(&format!("the epoch does not satisfy the netting relation: {e:?}"));
    }
    // Small segments keep the prover's memory low (po2 18 ≈ 1 GB per segment on this Mac); SETOFF_SEGMENT_PO2 to change.
    let po2: u32 = std::env::var("SETOFF_SEGMENT_PO2").ok().and_then(|v| v.parse().ok()).unwrap_or(18);
    ExecutorEnv::builder()
        .segment_limit_po2(po2)
        .write_slice(&(input.len() as u32).to_le_bytes())
        .write_slice(input)
        .build()
        .unwrap()
}

fn fail(msg: &str) -> ! {
    eprintln!("setoff-stark: {msg}");
    std::process::exit(1)
}

/// Verifies a bundle: the receipt must be a succinct STARK receipt for the pinned image ID, with the bundle's journal.
fn verify_bundle(path: &str) -> serde_json::Value {
    let b: Bundle = serde_json::from_slice(&std::fs::read(path).unwrap_or_else(|e| fail(&format!("{path}: {e}"))))
        .unwrap_or_else(|e| fail(&format!("bundle: {e}")));
    let raw = base64::engine::general_purpose::STANDARD.decode(&b.receipt).unwrap_or_else(|e| fail(&format!("receipt: {e}")));
    if hex::encode(Sha256::digest(&raw)) != b.receipt_sha256 {
        fail("receiptSha256 does not match the receipt");
    }
    let receipt: Receipt = bincode::deserialize(&raw).unwrap_or_else(|e| fail(&format!("receipt: {e}")));
    if !matches!(receipt.inner, InnerReceipt::Succinct(_)) {
        fail("not a succinct STARK receipt (this verifier accepts nothing else, in particular no Groth16)");
    }
    if b.image_id != image_id_hex() && !EARLIER_IMAGE_IDS.contains(&b.image_id.as_str()) {
        fail(&format!("bundle names image {} but this verifier pins {} (or an earlier build {:?})", b.image_id, image_id_hex(), EARLIER_IMAGE_IDS));
    }
    let id: [u8; 32] = hex::decode(&b.image_id).ok().and_then(|v| v.try_into().ok()).unwrap_or_else(|| fail("image id"));
    let t = Instant::now();
    receipt.verify(risc0_zkvm::sha::Digest::from(id)).unwrap_or_else(|e| fail(&format!("STARK verification failed: {e}")));
    let ms = t.elapsed().as_secs_f64() * 1000.0;
    if hex::encode(&receipt.journal.bytes) != b.journal {
        fail("the bundle's journal is not the receipt's journal");
    }
    let mut out = journal_json(&receipt.journal.bytes);
    out["valid"] = true.into();
    out["imageId"] = b.image_id.clone().into();
    out["verifyMs"] = ms.into();
    out
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["image-id"] => println!("{}", image_id_hex()),
        ["execute", input] => {
            let input = std::fs::read(input).unwrap_or_else(|e| fail(&e.to_string()));
            let t = Instant::now();
            let session = default_executor().execute(env_for(&input), SETOFF_NETTING_GUEST_ELF).unwrap_or_else(|e| fail(&e.to_string()));
            let mut out = journal_json(&session.journal.bytes);
            out["cycles"] = session.cycles().into();
            out["segments"] = session.segments.len().into();
            out["executeMs"] = (t.elapsed().as_secs_f64() * 1000.0).into();
            println!("{}", serde_json::to_string_pretty(&out).unwrap());
        }
        ["prove", input, bundle] => {
            let input = std::fs::read(input).unwrap_or_else(|e| fail(&e.to_string()));
            let t = Instant::now();
            let info = default_prover()
                .prove_with_opts(env_for(&input), SETOFF_NETTING_GUEST_ELF, &ProverOpts::succinct())
                .unwrap_or_else(|e| fail(&e.to_string()));
            let secs = t.elapsed().as_secs_f64();
            let raw = bincode::serialize(&info.receipt).unwrap();
            let b = Bundle {
                format: "setoff-stark/v1".into(),
                zkvm: "risc0-zkvm 3.1.0".into(),
                receipt_kind: "succinct".into(),
                image_id: image_id_hex(),
                journal: hex::encode(&info.receipt.journal.bytes),
                receipt_sha256: hex::encode(Sha256::digest(&raw)),
                stats: Stats {
                    total_cycles: info.stats.total_cycles,
                    user_cycles: info.stats.user_cycles,
                    segments: info.stats.segments,
                    prove_seconds: secs,
                    receipt_bytes: raw.len(),
                },
                receipt: base64::engine::general_purpose::STANDARD.encode(&raw),
            };
            std::fs::write(bundle, serde_json::to_string_pretty(&b).unwrap()).unwrap_or_else(|e| fail(&e.to_string()));
            eprintln!("proved in {secs:.1} s: {} cycles, {} segments, receipt {} bytes", b.stats.total_cycles, b.stats.segments, raw.len());
            println!("{}", serde_json::to_string_pretty(&verify_bundle(bundle)).unwrap());
        }
        ["verify", bundle] => println!("{}", serde_json::to_string_pretty(&verify_bundle(bundle)).unwrap()),
        _ => fail("usage: setoff-stark image-id | execute <input.bin> | prove <input.bin> <bundle.json> | verify <bundle.json>"),
    }
}

#[cfg(test)]
mod tests {
    /// The WASM verifier and the docs pin prover/IMAGE_ID: it must be the image this build proves.
    #[test]
    fn pinned_image_id_is_this_build() {
        assert_eq!(include_str!("../../IMAGE_ID").trim(), super::image_id_hex());
        assert!(!super::EARLIER_IMAGE_IDS.contains(&super::image_id_hex().as_str()));
    }

    /// prover/ONCHAIN_IMAGE_ID (what the deployed NettingVerifiers pin and ops signs in netproof / cosign messages) must
    /// be an image these verifiers accept.
    #[test]
    fn onchain_image_id_is_accepted() {
        let onchain = include_str!("../../ONCHAIN_IMAGE_ID").trim();
        assert!(onchain == super::image_id_hex() || super::EARLIER_IMAGE_IDS.contains(&onchain));
    }

    /// The epoch 19 receipt, proved by the earlier local build, still verifies under that earlier image ID only.
    #[test]
    fn earlier_build_receipt_still_verifies() {
        use base64::Engine;
        let b: serde_json::Value = serde_json::from_str(include_str!("../../../evidence/stark/epoch-19-nosig.json")).unwrap();
        assert_eq!(b["imageId"].as_str().unwrap(), super::EARLIER_IMAGE_IDS[0]);
        let raw = base64::engine::general_purpose::STANDARD.decode(b["receipt"].as_str().unwrap()).unwrap();
        let r: risc0_zkvm::Receipt = bincode::deserialize(&raw).unwrap();
        let id: [u8; 32] = hex::decode(super::EARLIER_IMAGE_IDS[0]).unwrap().try_into().unwrap();
        r.verify(risc0_zkvm::sha::Digest::from(id)).unwrap();
        assert!(r.verify(super::SETOFF_NETTING_GUEST_ID).is_err());
    }

    /// Proves the shared vector's epoch (4 obligations; signatures left out to keep it to a few minutes), then verifies
    /// the succinct receipt, and checks that a receipt with another journal or for another image is refused.
    /// Heavy (real proving): `cargo test --release -p setoff-stark -- --ignored`.
    #[test]
    #[ignore]
    fn prove_then_verify_small_epoch() {
        use risc0_zkvm::{default_prover, InnerReceipt, ProverOpts};
        let v: serde_json::Value = serde_json::from_str(include_str!("../../../core/test/vectors/stark.json")).unwrap();
        let h = |k: &str| hex::decode(v[k].as_str().unwrap()).unwrap();
        let obligations: Vec<Vec<u8>> = v["obligations"].as_array().unwrap().iter().map(|x| hex::decode(x.as_str().unwrap()).unwrap()).collect();
        let (opening, statement, salt) = (h("opening"), h("statement"), h("salt"));
        let input = setoff_netting::encode_input(&setoff_netting::Input {
            opening: &opening,
            statement: &statement,
            obligations: obligations.iter().map(|o| o.as_slice()).collect(),
            keys: vec![],
            salt: &salt,
        });
        let info = default_prover()
            .prove_with_opts(super::env_for(&input), super::SETOFF_NETTING_GUEST_ELF, &ProverOpts::succinct())
            .unwrap();
        assert!(matches!(info.receipt.inner, InnerReceipt::Succinct(_)));
        info.receipt.verify(super::SETOFF_NETTING_GUEST_ID).unwrap();
        let j = setoff_netting::decode_journal(&info.receipt.journal.bytes).unwrap();
        assert_eq!(j.flags, setoff_netting::FLAG_COMMITMENT);
        assert_eq!(hex::encode(j.commitment), v["commitment"].as_str().unwrap());
        // Another journal: the seal no longer matches the claim.
        let mut forged = info.receipt.clone();
        forged.journal.bytes[20] ^= 1;
        assert!(forged.verify(super::SETOFF_NETTING_GUEST_ID).is_err());
        // Another image ID.
        assert!(info.receipt.verify([0u32; 8]).is_err());
    }
}

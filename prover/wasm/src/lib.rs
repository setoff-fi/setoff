//! Verifies a Setoff netting STARK in the browser or in Node (wasm-bindgen). Same RISC Zero verifier code as the CLI:
//! the receipt must be a succinct STARK receipt for the pinned guest image; nothing else is accepted.
use risc0_zkvm::{sha::Digest, InnerReceipt, Receipt};
use sha2::{Digest as _, Sha256};
use wasm_bindgen::prelude::*;

/// The netting guest's image ID (`setoff-stark image-id`); checked against the prover build in prover/host tests.
pub const IMAGE_ID: &str = include_str!("../../IMAGE_ID").trim_ascii();

/// Earlier builds of the same guest source whose receipts stay verifiable (as in prover/host): the local macOS build
/// pinned before the reproducible Docker build, named by the epoch 19 receipt and by the on-chain verifiers.
pub const EARLIER_IMAGE_IDS: &[&str] = &["f11b9e32782afecc9ab4d1771d4f3a38a2123565f0ba06ad654201d6a2a84c6e"];

#[wasm_bindgen(js_name = imageId)]
pub fn image_id() -> String {
    IMAGE_ID.to_string()
}

/// Every image ID this verifier accepts, the pinned one first.
#[wasm_bindgen(js_name = imageIds)]
pub fn image_ids() -> Vec<String> {
    std::iter::once(IMAGE_ID).chain(EARLIER_IMAGE_IDS.iter().copied()).map(String::from).collect()
}

/// Verifies `receipt` (bincode bytes, as in the bundle's `receipt` field once base64-decoded) for the pinned image.
/// Returns the journal as hex; throws if the receipt is not a valid succinct STARK receipt of that image.
#[wasm_bindgen]
pub fn verify(receipt: &[u8]) -> Result<String, JsError> {
    verify_native(receipt).map_err(|e| JsError::new(&e))
}

/// The same for the image a bundle names, which must be one of `imageIds()`.
#[wasm_bindgen(js_name = verifyImage)]
pub fn verify_image(receipt: &[u8], image_id: &str) -> Result<String, JsError> {
    verify_for(receipt, image_id).map_err(|e| JsError::new(&e))
}

/// SHA-256 of the receipt bytes (the bundle's `receiptSha256`).
#[wasm_bindgen(js_name = receiptSha256)]
pub fn receipt_sha256(receipt: &[u8]) -> String {
    hex::encode(Sha256::digest(receipt))
}

pub fn verify_native(receipt: &[u8]) -> Result<String, String> {
    verify_for(receipt, IMAGE_ID)
}

pub fn verify_for(receipt: &[u8], image_id: &str) -> Result<String, String> {
    if image_id != IMAGE_ID && !EARLIER_IMAGE_IDS.contains(&image_id) {
        return Err(format!("image {image_id} is not one this verifier pins"));
    }
    let r: Receipt = bincode::deserialize(receipt).map_err(|e| format!("receipt: {e}"))?;
    if !matches!(r.inner, InnerReceipt::Succinct(_)) {
        return Err("not a succinct STARK receipt".into());
    }
    let id: [u8; 32] = hex::decode(image_id).map_err(|e| e.to_string())?.try_into().map_err(|_| "image id length")?;
    r.verify(Digest::from(id)).map_err(|e| format!("STARK verification failed: {e}"))?;
    setoff_netting::decode_journal(&r.journal.bytes).map_err(|e| format!("journal: {e:?}"))?;
    Ok(hex::encode(&r.journal.bytes))
}

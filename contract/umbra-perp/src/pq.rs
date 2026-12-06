//! Post-quantum withdrawal guard: SLH-DSA-SHA2-128s (FIPS 205 / SPHINCS+) signature verification.
//! Hash-based and stateless, so no one-time-key bookkeeping is needed.
use slh_dsa::signature::Verifier;
use slh_dsa::{Sha2_128s, Signature, VerifyingKey};

pub const PK_LEN: usize = 32;
pub const SIG_LEN: usize = 7856;

pub fn verify(pk: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    if pk.len() != PK_LEN || sig.len() != SIG_LEN {
        return false;
    }
    let Ok(vk) = VerifyingKey::<Sha2_128s>::try_from(pk) else { return false };
    let Ok(sig) = Signature::<Sha2_128s>::try_from(sig) else { return false };
    vk.verify(msg, &sig).is_ok()
}

pub fn message(contract: &str, account: &str, action: &str, nonce: u64, payload: &str) -> Vec<u8> {
    format!("umbra-pq-v1|{contract}|{account}|{action}|{nonce}|{payload}").into_bytes()
}

use near_sdk::json_types::{Base64VecU8, U128};
use near_sdk::{env, near};
use umbra_stark_air::{Felt, PublicInputs, WideAir, WorkAir};
use winter_air::proof::Proof;
use winter_crypto::{hashers::Blake3_256, DefaultRandomCoin, MerkleTree};
use winter_verifier::AcceptableOptions;

type H = Blake3_256<Felt>;

#[near(contract_state)]
#[derive(Default)]
pub struct StarkSpike {
    verified: u64,
}

#[near]
impl StarkSpike {
    /// Verifies a Winterfell STARK proof on-chain and logs the gas used by verification alone.
    pub fn verify_work(&mut self, proof: Base64VecU8, start: U128, result: U128, min_bits: u32) -> bool {
        let g0 = env::used_gas();
        let proof = Proof::from_bytes(&proof.0).unwrap_or_else(|_| env::panic_str("bad proof bytes"));
        let g1 = env::used_gas();
        let ok = winter_verifier::verify::<WorkAir, H, DefaultRandomCoin<H>, MerkleTree<H>>(
            proof,
            PublicInputs { start: Felt::new(start.0), result: Felt::new(result.0) },
            &AcceptableOptions::MinConjecturedSecurity(min_bits),
        )
        .is_ok();
        let g2 = env::used_gas();
        env::log_str(&format!("stark verify ok={ok} deserialize_gas={} verify_gas={}", (g1.as_gas() - g0.as_gas()), (g2.as_gas() - g1.as_gas())));
        if ok {
            self.verified += 1;
        }
        ok
    }

    /// Same, for the 64-column AIR.
    pub fn verify_wide(&mut self, proof: Base64VecU8, start: U128, result: U128, min_bits: u32) -> bool {
        let g0 = env::used_gas();
        let proof = Proof::from_bytes(&proof.0).unwrap_or_else(|_| env::panic_str("bad proof bytes"));
        let g1 = env::used_gas();
        let ok = winter_verifier::verify::<WideAir, H, DefaultRandomCoin<H>, MerkleTree<H>>(
            proof,
            PublicInputs { start: Felt::new(start.0), result: Felt::new(result.0) },
            &AcceptableOptions::MinConjecturedSecurity(min_bits),
        )
        .is_ok();
        let g2 = env::used_gas();
        env::log_str(&format!("stark verify ok={ok} deserialize_gas={} verify_gas={}", (g1.as_gas() - g0.as_gas()), (g2.as_gas() - g1.as_gas())));
        ok
    }
}

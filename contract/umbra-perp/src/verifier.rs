//! Proof verification behind a backend-agnostic interface.
//!
//! v1 ships a Groth16/BN254 backend that uses NEAR's `alt_bn128` host functions. The `ProofVerifier`
//! trait and `ProofSystem` tag exist so a hash-based (STARK/FRI) backend can be added later without
//! touching the trading logic: every call site passes `(Circuit, &Proof, public_inputs)` only.
use crate::field::{fq, F32};
use near_sdk::{env, near};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[near(serializers = [borsh, json])]
pub enum Circuit {
    Deposit,
    Withdraw,
    Open,
    Close,
    Liquidate,
    Merge,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[near(serializers = [borsh, json])]
pub enum ProofSystem {
    Groth16Bn254,
}

/// snarkjs Groth16 proof (decimal strings). `b` is [[x.c0, x.c1], [y.c0, y.c1]].
#[derive(Clone, Debug)]
#[near(serializers = [json])]
pub struct Groth16Proof {
    pub a: [String; 2],
    pub b: [[String; 2]; 2],
    pub c: [String; 2],
}

pub trait ProofVerifier {
    fn verify(&self, circuit: Circuit, proof: &Groth16Proof, public_inputs: &[F32]) -> bool;
}

pub struct Groth16Bn254;

fn vk_bytes(c: Circuit) -> &'static [u8] {
    match c {
        Circuit::Deposit => include_bytes!("vk/deposit.bin"),
        Circuit::Withdraw => include_bytes!("vk/withdraw.bin"),
        Circuit::Open => include_bytes!("vk/open.bin"),
        Circuit::Close => include_bytes!("vk/close.bin"),
        Circuit::Liquidate => include_bytes!("vk/liquidate.bin"),
        Circuit::Merge => include_bytes!("vk/merge.bin"),
    }
}

impl ProofVerifier for Groth16Bn254 {
    fn verify(&self, circuit: Circuit, proof: &Groth16Proof, inputs: &[F32]) -> bool {
        let vk = vk_bytes(circuit);
        let alpha = &vk[0..64];
        let beta = &vk[64..192];
        let gamma = &vk[192..320];
        let delta = &vk[320..448];
        let n_ic = u32::from_le_bytes(vk[448..452].try_into().unwrap()) as usize;
        let ic = |i: usize| &vk[452 + i * 64..452 + (i + 1) * 64];
        if inputs.len() + 1 != n_ic {
            env::panic_str("wrong number of public inputs");
        }

        // vk_x = IC0 + sum(input_i * IC_{i+1})
        let mut me = Vec::with_capacity(inputs.len() * 96);
        for (i, x) in inputs.iter().enumerate() {
            me.extend_from_slice(ic(i + 1));
            me.extend_from_slice(x);
        }
        let acc = env::alt_bn128_g1_multiexp(&me);
        let mut sum = Vec::with_capacity(130);
        sum.push(0);
        sum.extend_from_slice(&acc);
        sum.push(0);
        sum.extend_from_slice(ic(0));
        let vk_x = env::alt_bn128_g1_sum(&sum);

        // -A
        let mut a = Vec::with_capacity(65);
        a.push(1);
        a.extend_from_slice(&fq(&proof.a[0]));
        a.extend_from_slice(&fq(&proof.a[1]));
        let neg_a = env::alt_bn128_g1_sum(&a);

        let mut b = Vec::with_capacity(128);
        for coord in proof.b.iter() {
            for c in coord.iter() {
                b.extend_from_slice(&fq(c));
            }
        }
        let mut c = Vec::with_capacity(64);
        c.extend_from_slice(&fq(&proof.c[0]));
        c.extend_from_slice(&fq(&proof.c[1]));

        // e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1
        let mut p = Vec::with_capacity(4 * 192);
        p.extend_from_slice(&neg_a);
        p.extend_from_slice(&b);
        p.extend_from_slice(alpha);
        p.extend_from_slice(beta);
        p.extend_from_slice(&vk_x);
        p.extend_from_slice(gamma);
        p.extend_from_slice(&c);
        p.extend_from_slice(delta);
        env::alt_bn128_pairing_check(&p)
    }
}

/// Dispatch to the configured backend.
pub fn verify(system: ProofSystem, circuit: Circuit, proof: &Groth16Proof, inputs: &[F32]) -> bool {
    match system {
        ProofSystem::Groth16Bn254 => Groth16Bn254.verify(circuit, proof, inputs),
    }
}

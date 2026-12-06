//! BN254 scalar-field helpers: decimal parsing with canonical range checks, Poseidon.
use ark_bn254::Fr;
use ark_ff::{BigInteger, PrimeField};
use crate::poseidon_consts::{C, M};
use ark_ff::Field;

/// 32-byte little-endian field element.
pub type F32 = [u8; 32];

/// BN254 scalar field modulus r (little-endian u64 limbs)
const R: [u64; 4] = [0x43e1f593f0000001, 0x2833e84879b97091, 0xb85045b68181585d, 0x30644e72e131a029];
/// BN254 base field modulus q (little-endian u64 limbs)
const Q: [u64; 4] = [0x3c208c16d87cfd47, 0x97816a916871ca8d, 0xb85045b68181585d, 0x30644e72e131a029];

fn parse_u256(s: &str) -> Option<[u64; 4]> {
    if s.is_empty() || s.len() > 78 || !s.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let mut l = [0u64; 4];
    for c in s.bytes() {
        let mut carry = (c - b'0') as u128;
        for limb in l.iter_mut() {
            let v = (*limb as u128) * 10 + carry;
            *limb = v as u64;
            carry = v >> 64;
        }
        if carry != 0 {
            return None;
        }
    }
    Some(l)
}

fn lt(a: &[u64; 4], m: &[u64; 4]) -> bool {
    for i in (0..4).rev() {
        if a[i] != m[i] {
            return a[i] < m[i];
        }
    }
    false
}

fn to_le(l: &[u64; 4]) -> F32 {
    let mut out = [0u8; 32];
    for i in 0..4 {
        out[i * 8..i * 8 + 8].copy_from_slice(&l[i].to_le_bytes());
    }
    out
}

/// Parse a canonical scalar-field element (< r). Panics on malformed input.
pub fn fr(s: &str) -> F32 {
    let l = parse_u256(s).unwrap_or_else(|| near_sdk::env::panic_str("malformed field element"));
    if !lt(&l, &R) {
        near_sdk::env::panic_str("field element out of range");
    }
    to_le(&l)
}

/// Parse a canonical base-field coordinate (< q).
pub fn fq(s: &str) -> F32 {
    let l = parse_u256(s).unwrap_or_else(|| near_sdk::env::panic_str("malformed coordinate"));
    if !lt(&l, &Q) {
        near_sdk::env::panic_str("coordinate out of range");
    }
    to_le(&l)
}

pub fn from_u128(x: u128) -> F32 {
    let mut out = [0u8; 32];
    out[..16].copy_from_slice(&x.to_le_bytes());
    out
}

pub fn to_dec(x: &F32) -> String {
    Fr::from_le_bytes_mod_order(x).into_bigint().to_string()
}

fn to_fr(x: &F32) -> Fr {
    Fr::from_le_bytes_mod_order(x)
}

fn from_fr(x: Fr) -> F32 {
    let v = x.into_bigint().to_bytes_le();
    let mut out = [0u8; 32];
    out.copy_from_slice(&v[..32]);
    out
}

#[inline(always)]
fn pow5(x: Fr) -> Fr {
    let x2 = x.square();
    x2.square() * x
}

/// circomlib-compatible Poseidon(2): t = 3, 8 full rounds, 57 partial rounds.
pub fn poseidon2(a: &F32, b: &F32) -> F32 {
    const RF: usize = 8;
    const RP: usize = 57;
    let mut st = [Fr::from(0u64), to_fr(a), to_fr(b)];
    for r in 0..RF + RP {
        for i in 0..3 {
            st[i] += C[r * 3 + i];
        }
        if r < RF / 2 || r >= RF / 2 + RP {
            for i in 0..3 {
                st[i] = pow5(st[i]);
            }
        } else {
            st[0] = pow5(st[0]);
        }
        let mut n = [Fr::from(0u64); 3];
        for i in 0..3 {
            n[i] = M[i][0] * st[0] + M[i][1] * st[1] + M[i][2] * st[2];
        }
        st = n;
    }
    from_fr(st[0])
}

/// Hash of a NEAR account id into the field (sha256, top 3 bits cleared) – matches sdk recipientField().
pub fn account_field(account: &str) -> F32 {
    let mut h = near_sdk::env::sha256_array(account.as_bytes());
    h[0] &= 0x1f;
    h.reverse(); // big-endian digest -> little-endian field bytes
    h
}

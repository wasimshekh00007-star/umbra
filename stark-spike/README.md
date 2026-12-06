# STARK verification on NEAR: feasibility spike

**Question:** can a NEAR contract verify a STARK proof (hash-based, no pairings, plausibly post-quantum) inside the 300 Tgas per-call limit?

**Answer: yes, for small/medium AIRs, measured with real testnet transactions.** But Umbra's real circuits have **not** been ported to a STARK, so Umbra still uses Groth16 for every action (see "What this does NOT show").

## Setup

- Prover/verifier: [Winterfell](https://github.com/facebook/winterfell) 0.13.1, `no_std` verifier compiled to wasm inside a near-sdk 5 contract (`verifier/`, 356-389 KB wasm).
- Field `f128`, hash Blake3-256, Merkle vector commitments, `DefaultRandomCoin`, blowup 8, FRI folding 8; 128-bit runs use 40 queries + 16 grinding bits, 96-bit runs use 32 queries and no grinding (see `prover/src/main.rs`).
- AIRs (`air/`):
  - `WorkAir`: 1 column, `x_{i+1} = x_i^3 + 42` for n steps, public start/result.
  - `WideAir`: 64 independent columns of the same degree-3 transition. This is a stand-in for the width a real application AIR needs.
- Deployed at `umbra-stark.testnet`. `measure.mjs` sends each proof as a real transaction and reads the gas the contract logs.

## Measured gas (NEAR testnet, total gas burnt per tx incl. 30-120 KB of args)

| Proof | Trace | Security (conjectured) | Proof size | Total gas | Tx |
|---|---|---|---|---|---|
| WorkAir | 1 x 2^10 | 95 bit | 29.6 KB | **19.5 Tgas** | `Cgt4kS5nSDmoqNEg232WWtz3pVg77FvSoV5aqHq6eEZE` |
| WorkAir | 1 x 2^14 | 95 bit | 52.6 KB | **30.5 Tgas** | `GDunPvG2dRYFmXEXmHEnaKymXaRGaHRhspwUtQuMW2UR` |
| WorkAir | 1 x 2^16 | 95 bit | 68.9 KB | **38.5 Tgas** | `1Kc9fhqo15uY4g5ndTsXpuNrT1jVfwTxd7GVBeJ7Twv` |
| WorkAir | 1 x 2^14 | 127 bit | 64.2 KB | **37.7 Tgas** | `dWtU2VFWHazJnKsQut7yKFSDu6Z3t9KuN4nH8QReRJd` |
| WorkAir | 1 x 2^16 | 127 bit | 83.3 KB | **47.5 Tgas** | `47T9ANkJTBdneBYfgf6X5DvQDyC58CTxt3e9FDfbJTxy` |
| WideAir | 64 x 2^14 | 127 bit | 106.1 KB | **46.1 Tgas** | `nE6uASrRkVE47QRu5ETbza2GUJ3Xy8YyV9k9rvF6bvS` |
| WideAir | 64 x 2^16 | 127 bit | 124.0 KB | **55.1 Tgas** | `92Gnd4u9XtU7bgk489Vt4sGMfGtj6nJFE7sUv3363mwt` |

- Negative check: a valid proof with the wrong public `result` is rejected on-chain (`ok=false`, tx `HkQzZ1nKbJYLa4nFLmFztx2ubyUKRiUXkrcB4jgVmXME`).
- For comparison, Umbra's Groth16 actions cost 40-93 Tgas in total (verification itself is about 10-15 Tgas via the alt_bn128 host functions).
- Raw numbers are in `results.json`. Deserialising the proof costs about 0.6-2.7 Tgas; the rest is FRI/Merkle checking.

## What this does NOT show (why Umbra is not STARK-based)

1. **The Umbra statements are not implemented as an AIR.** Open/close/liquidate prove Poseidon-BN254 Merkle membership (depth 20), Poseidon commitments/nullifiers, range checks and a BabyJubJub ECDH keeper hint. All of those are defined over the BN254 scalar field. A STARK over f128/Goldilocks would have to emulate that field non-natively (very wide and long traces), or Umbra would need a redesign: a STARK-friendly hash (Rescue-Prime / Poseidon2 over the STARK field) for commitments, the Merkle tree and nullifiers, and a non-elliptic-curve replacement for the keeper hint. Neither was done in this time-boxed spike.
2. **Gas grows with trace width and length.** The 64-column, 2^16-row proof fits easily (55 Tgas), and the scaling seen here (+9 Tgas from 1 to 64 columns, about +8-10 Tgas per 4x more rows) suggests a properly designed few-hundred-column AIR would still fit. That is an extrapolation, not a measurement.
3. **Post-quantum caveats.** A STARK with a hash-based commitment is believed to be plausibly post-quantum, but the account that signs the NEAR transaction still uses ed25519, which is not quantum-safe. Conjectured security here is 95 or 127 bits classical; for hash-based proofs, quantum (Grover-style) attacks roughly halve those margins.

## Reproduce

```bash
cd stark-spike/prover && cargo run --release && cargo run --release -- --wide && mv proofs/* ../proofs/
cd ../verifier && cargo near build non-reproducible-wasm
near contract deploy <account> use-file target/near/umbra_stark_verifier.wasm without-init-call network-config testnet sign-with-legacy-keychain send
cd .. && node measure.mjs        # needs the account key in ~/.near-credentials; edit the account id in measure.mjs
```

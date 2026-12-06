# Umbra: private perpetual futures on NEAR (testnet)

> **UNAUDITED. TESTNET ONLY. Not for real funds.** Umbra is a research prototype. The contracts, circuits and trusted setup have not been reviewed by anyone else. Do not deploy it to mainnet as-is (see [Mainnet gaps](#mainnet-gaps)).

Umbra is a perpetual futures exchange where **your positions are private**. Collateral is held as shielded notes in a Merkle tree. Opening, closing and liquidating a position are Groth16 zero-knowledge proofs that the contract verifies on-chain with NEAR's `alt_bn128` host functions. Market, side, size, entry price, leverage and PnL never appear on-chain.

- **App:** https://umbra-perps.surge.sh/
- **Backup (GitHub Pages):** https://wasimshekh00007-star.github.io/umbra/
- **Perp contract:** [`umbra-perps.testnet`](https://testnet.nearblocks.io/address/umbra-perps.testnet)
- **Test collateral (tUSDC, NEP-141 with faucet):** [`umbra-usdc.testnet`](https://testnet.nearblocks.io/address/umbra-usdc.testnet)
- **Markets:** NEAR-PERP and BTC-PERP, up to 20x, market orders.

## Using it

1. Open the app and click **Connect**. Use MyNearWallet or Meteor (testnet), or the one-click **burner** account. The burner key lives only in your browser's localStorage, so treat it as disposable.
2. **Faucet:** 1000 tUSDC per hour per account. It also registers your account with the token.
3. **Deposit** tUSDC into the shielded pool. This creates a private note.
4. **Open** long or short with the leverage slider. The order panel shows size, estimated liquidation price and fees. The proof is generated in your browser, with a progress indicator; the first use downloads the circuit files (2-16 MB per action), which are then cached.
5. **Close** a position. The PnL is paid back into a new private note.
6. **Withdraw** to any NEAR account. Closing and withdrawing also need a post-quantum signature (SLH-DSA) from a key the app creates for you.
7. **Back up!** Your positions and notes exist **only in your browser**. Use *Balances → Export encrypted backup* (AES-GCM, key derived with PBKDF2-SHA256 at 310k iterations from your passphrase). If you clear the browser without a backup, the funds are unrecoverable.

Limit orders are shown as **coming soon**; they are not implemented and not simulated. The order book panel states that there is no public book, since orders are proofs filled against the vault at the oracle mark. The trades panel shows only real on-chain transactions, read from nearblocks, with amounts hidden. There is no fake volume or depth anywhere.

## Architecture

```
circuits/   Circom 2 circuits: deposit, withdraw, open, close, liquidate, merge (+ shared lib.circom)
contract/   umbra-perp (near-sdk 5, Rust) and umbra-usdc (NEP-141 test token with faucet)
sdk/        JS core (Poseidon, Merkle tree, hint crypto, PnL/liquidation math, input builders) and UmbraClient
web/        Vite + React frontend (wallet-selector, lightweight-charts, snarkjs in the browser)
scripts/    relayer (oracle), keeper bot, watchdog, testnet e2e, fixture/vk export
stark-spike/  STARK-on-NEAR gas feasibility spike (not used by Umbra)
```

### Notes, positions, nullifiers

- Owner key `sk`, owner pub `pk = Poseidon(sk)`.
- Balance note: `C = Poseidon(pk, amount, blinding)`, nullifier `Poseidon(sk, blinding)`.
- Position note: `Poseidon(pk, market, side, size, entry, margin, fundingEntry, blinding)`, nullifier `Poseidon(blinding, commitment)`.
- All commitments go into one depth-20 Poseidon Merkle tree kept on-chain. The 64 most recent roots are accepted.
- **Open** spends a balance note, creates a position note and a change note, and checks margin ≥ 5 USDC, leverage ≤ 20x, notional ≤ $100k and the 0.05% fee.
- **Close** spends the position and pays `margin + PnL - funding - 0.05% fee` into a new note. Payout is capped at 10x margin and floored at 0.
- **Liquidate** proves the position's equity is below 2.5% maintenance at the current oracle round. The keeper earns a flat 0.5 USDC from the vault.
- **Merge** combines two notes. The client does this automatically when no single note is large enough.
- Double spends are rejected by the nullifier set. Proofs are bound to a specific price round. Rounds expire after 120 s, with 30 s of grace for the previous round. Replays and stale prices fail (covered by the tests).

### Funding

Each market has a funding index that accrues every price round at `rate × price × dt`. A position stores the index at open and pays or receives the difference at close or liquidation. **The rate is set by the owner** (currently +10000 ppb/h = 0.001%/h, longs pay). It cannot be derived from long/short skew, because open interest is private by design.

### Keeper (liquidations) and keeper key privacy

Liquidation needs someone who knows the position. When you open, the circuit forces an encryption of the position details to the keeper's BabyJubJub public key (ECDH + Poseidon keystream), and the contract stores that ciphertext. The proof guarantees the ciphertext is correct, so a user cannot open an unliquidatable position by hiding it.

- The **keeper private key is kept off-repo** (on the operator's machine, mode 600). It is never committed or published.
- `scripts/keeper.mjs` scans hints every 30 s and liquidates anything below maintenance.
- The app's Keeper page shows **public stats only** (counts, keeper fees paid, rounds).
- Anyone with the keeper key can see every position. See the privacy model.

### Oracle: TRUSTED (read this)

Pyth on NEAR testnet did not return prices, and Pyth's Hermes API required auth during development. So Umbra uses a **permissioned relayer** (`umbra-relayer.testnet`, `scripts/relayer.mjs`). Every 40 s it pushes the median of Binance, Coinbase and Kraken spot prices, costing about 2.1-2.3 Tgas per push.

- **The relayer and the owner can set any price within the guard rails**, and price determines every PnL and liquidation.
- Guard rails: a relayer push may move a price by at most 15%; the owner is exempt. Stale rounds are rejected.
- This is a trusted oracle. A malicious or compromised relayer can liquidate or enrich positions.
- On testnet the owner also pushes prices manually for tests (e.g. +3% to trigger a liquidation).

### Trusted setup (Groth16)

- Phase 1: the PSE/Ethereum perpetual powers of tau, `ppot_0080_15` (80 public contributions).
- Phase 2: run by **a single contributor** (`circuits/setup.sh`). Whoever ran phase 2 could, in principle, have kept the toxic waste and could forge proofs, i.e. steal from the vault. A mainnet version needs a multi-party phase-2 ceremony.
- Verifying keys are in `circuits/keys/*_vk.json` and are compiled into the contract. Proving keys are in `web/public/zk/`.

## Privacy model and its honest limits

**Hidden:** which market, long or short, size, entry price, leverage, margin, PnL and funding paid, and which note funded which position. The contract sees only commitments, nullifiers and proofs. Open interest is shown as "shielded" because it is not observable.

**Visible to everyone:**
- **Your NEAR account is the transaction signer.** Deposits (account and amount), withdrawals (amount and recipient), and the *fact and time* of each open, close, liquidation and merge, with the account that sent it, are all public. Close and withdraw also carry a PQ signature tied to your account. So an observer can tell *that* account X opened or closed *something* at time T, though not what. Using a fresh account (e.g. a burner) per action, or a relayer for transactions (not implemented), would reduce this linkage.
- Timing correlation: deposit 300 and later withdraw 364 from the same account reveals roughly the net PnL. The anonymity set is the small group of testnet users.
- Liquidations are public events (though not which position or its size).
- The price, funding rate and vault balance are public.

**Visible to the keeper key holder:** every position's details, via the encrypted hint. The keeper cannot steal funds (it can only liquidate positions that really are under maintenance, and the proof checks this), but it is a privacy trust point.

**Local storage:** your secrets live in browser storage. Malware or a malicious browser extension can read them. Backups are encrypted with your passphrase.

**Counterparty:** all trades are against the vault (seeded with 1,000,000 tUSDC). Since positions are hidden, the contract cannot measure its own exposure. The 10x payout cap and $100k notional cap limit, but do not eliminate, insolvency risk.

## Post-quantum notes

**Umbra is not quantum resistant.** Specifically:

- Groth16 relies on pairings over BN254, which a large quantum computer breaks (discrete log). Such an attacker could forge proofs.
- NEAR account keys (ed25519) are not quantum-safe. Every Umbra action is a NEAR transaction signed with one.
- BabyJubJub ECDH for keeper hints is not quantum-safe, so an attacker could decrypt hints after the fact ("harvest now, decrypt later").
- Poseidon commitments and nullifiers are hash-based. They are believed to keep their hiding and binding properties with roughly halved security margins under Grover, but that alone does not make the system safe.

What has been done to make a future migration possible:

1. **Proof system behind an interface.** The contract uses a `ProofVerifier` trait with `ProofSystem::Groth16Bn254`. A different proof system could be plugged in per circuit without changing note formats.
2. **PQ authorisation guard (implemented, on testnet).** Close and withdraw additionally need an **SLH-DSA-SHA2-128s (SPHINCS+, FIPS 205)** signature, which the contract verifies in Rust (`slh-dsa` crate).
   - The signed message is `umbra-pq-v1|contract|account|action|nonce|payload`. A per-account nonce prevents replays across actions.
   - Keys are registered trust-on-first-use, and rotation must be signed by the old key.
   - Public key 32 bytes, signature 7856 bytes. The key is generated in the browser and included in the encrypted backup.
   - **Limit:** this only adds a hash-based second factor to spending. A quantum attacker who can forge Groth16 proofs or steal the ed25519 account key is still a threat, and the first registration is only protected by ed25519.
3. **STARK verification spike (measured, not integrated).** A Winterfell STARK verifier runs inside a NEAR contract within gas limits:
   - 1 column x 2^16 steps at 127-bit conjectured security: **47.5 Tgas**.
   - 64 columns x 2^16 steps at 127-bit: **55.1 Tgas**.
   - Umbra's statements (BN254 Poseidon Merkle paths, BabyJubJub ECDH) have **not** been rewritten as an AIR. That needs STARK-friendly hashing and a new keeper-hint scheme. Details are in [`stark-spike/README.md`](stark-spike/README.md).

### Measured gas (NEAR testnet, real transactions)

| Action | Gas | Notes |
|---|---|---|
| deposit (ft_transfer_call) | 64.6 Tgas | Merkle insert + Groth16 |
| open position | 92.7 Tgas | Groth16 + hint storage + 2 inserts |
| close position | 79.9 Tgas | Groth16 + **SLH-DSA verify** + insert |
| liquidate | 40.4 Tgas | Groth16 + keeper fee transfer |
| withdraw | 83.5 Tgas | Groth16 + **SLH-DSA verify** + ft_transfer |
| rotate PQ key | 20.0 Tgas | about one SLH-DSA verification |
| push_prices (relayer) | 2.1-2.3 Tgas | |
| STARK verify (spike) | 19.5-55.1 Tgas | see stark-spike |

## Running it

Requirements: Node 20+, Rust stable with `wasm32-unknown-unknown`, `cargo-near`, `near-cli-rs`, circom 2.2, and Chrome for the click test.

```bash
npm install && (cd web && npm install)

# tests
npm run test:circuits          # 9 circuit tests (snarkjs, real proofs)
npm run test:contract          # 28 umbra-perp tests + 4 umbra-usdc tests (incl. real Groth16 + SLH-DSA verification)
npm run e2e:testnet            # full deposit/open/close/liquidate/withdraw/replay flow with real testnet txs

# frontend
npm run web:dev                # http://localhost:5173
npm run web:build              # static site in web/site
# published to https://umbra-perps.surge.sh/  (backup: GitHub Pages)
(cd web && node e2e/click-test.mjs)   # headless Chrome click test against testnet

# rebuild circuits/keys (produces NEW keys: you must then redeploy the contract)
cd circuits && ./setup.sh && cd .. && scripts/sync-zk.sh
cd contract && cargo near build non-reproducible-wasm --manifest-path umbra-perp/Cargo.toml
```

### Operating the relayer and keeper

The operator box runs two bots plus a watchdog that restarts either one if it dies:

```bash
cd /path/to/umbra
nohup scripts/watchdog.sh >/dev/null 2>&1 &
# logs: $LOGDIR (default /workspace/umbra-private): relayer.log, keeper.log, watchdog.log
```

- **After a machine restart**, nothing auto-starts. Run the `nohup scripts/watchdog.sh` line above again from the repo folder. It starts the relayer and keeper within 30 s.
- To stop everything: `pkill -f "[w]atchdog.sh"; pkill -f "[s]cripts/relayer.mjs"; pkill -f "[s]cripts/keeper.mjs"`.
- The relayer needs the `umbra-relayer.testnet` key in `~/.near-credentials`.
- The keeper needs the `umbra-keeper.testnet` key there too, and `KEEPER_KEY_FILE` (default `/workspace/umbra-private/keeper.json`, `{"keeperSk": "..."}`), which is **never committed**.
- If the relayer stops, prices go stale after 120 s and opens, closes and liquidations are refused until it resumes. Deposits and withdrawals keep working.

## Mainnet gaps

Not done, and needed before any real value:

- Independent audit of the circuits, contract, SDK and frontend.
- Multi-party phase-2 trusted setup, or a transparent proof system.
- A decentralised, manipulation-resistant oracle (Pyth/Chainlink-style with confidence intervals), instead of the trusted relayer.
- A market-driven funding rate (hard while OI is private; would need e.g. aggregate commitments) instead of an owner-set constant.
- Vault risk management: exposure limits, LP shares, insurance fund, ADL. The vault cannot see its exposure.
- A transaction relayer or paymaster, so users don't link actions to one NEAR account. A larger anonymity set.
- Removing or distributing the keeper key (threshold decryption, or several competing keepers with key escrow).
- Private limit orders.
- Upgradability and pause governance (currently a single owner key), plus a formal incident process.
- Non-browser key storage and recovery (hardware wallet support).
- Post-quantum: see above. Umbra is not quantum resistant.

## License

MIT

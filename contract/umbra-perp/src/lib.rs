//! Umbra – private perpetual futures on NEAR (TESTNET ONLY, UNAUDITED).
//!
//! Collateral lives in a shielded pool of Poseidon note commitments. Positions are Poseidon commitments
//! too; the contract never learns size, side, leverage, margin, entry or PnL. Every state transition is
//! authorised by a zero-knowledge proof (see `verifier`). Double spends are prevented by nullifiers,
//! proof replay is impossible because each proof binds a fresh nullifier, and price freshness is
//! enforced through short-lived price rounds.
pub mod field;
pub mod merkle;
pub mod poseidon_consts;
pub mod pq;
pub mod verifier;

use field::{account_field, fr, from_u128, to_dec, F32};
use merkle::MerkleTree;
use near_sdk::json_types::{Base64VecU8, U128};
use near_sdk::store::{IterableSet, LookupMap, LookupSet, Vector};
use near_sdk::{
    env, near, require, AccountId, Gas, NearToken, PanicOnDefault, Promise, PromiseError, PromiseOrValue,
};
use verifier::{Circuit, Groth16Proof, ProofSystem};

pub const MARKETS: usize = 2; // 0 = NEAR-PERP, 1 = BTC-PERP
pub const ROUND_RING: usize = 16;
pub const FUNDING_BASE: u64 = 1_000_000_000_000_000; // funding indices start here so they never go negative
pub const FUNDING_MAX: u64 = 1u64 << 59; // circuits range-check indices to 60 bits
pub const KEEPER_FEE: u128 = 500_000; // 0.5 USDC, flat so it leaks nothing about size
pub const MIN_DEPOSIT: u128 = 1_000_000; // 1 USDC
pub const MAX_PRICE: u64 = (1u64 << 48) - 1;
const GAS_FT_TRANSFER: Gas = Gas::from_tgas(10);
const GAS_CALLBACK: Gas = Gas::from_tgas(10);

#[derive(Clone, Debug, PartialEq)]
#[near(serializers = [borsh, json])]
pub struct PriceRound {
    pub id: u64,
    pub ts_ms: u64,
    pub p_near: u64,
    pub p_btc: u64,
    pub f_near: u64,
    pub f_btc: u64,
}

#[near(serializers = [borsh])]
pub struct Hint {
    pub leaf_index: u32,
    pub eph_pub: [F32; 2],
    pub ct: Vec<F32>,
}

#[derive(Default, Clone)]
#[near(serializers = [borsh, json])]
pub struct Stats {
    pub deposits: u64,
    pub opens: u64,
    pub closes: u64,
    pub liquidations: u64,
    pub withdrawals: u64,
    pub total_deposited: U128,
    pub total_withdrawn: U128,
    pub keeper_fees_paid: U128,
    pub vault_seeded: U128,
}

#[near(serializers = [borsh, json])]
#[derive(Clone)]
pub struct PqKey {
    pub pk: Base64VecU8,
    pub nonce: u64,
}

#[near(serializers = [json])]
pub struct OpenArgs {
    pub round_id: u64,
    pub proof: Groth16Proof,
    pub root: String,
    pub bal_nullifier: String,
    pub pos_commitment: String,
    pub change_commitment: String,
    pub eph_pub: [String; 2],
    pub ct: Vec<String>,
}

#[near(serializers = [json])]
pub struct CloseArgs {
    pub round_id: u64,
    pub proof: Groth16Proof,
    pub root: String,
    pub pos_nullifier: String,
    pub out_commitment: String,
    pub pq_sig: Base64VecU8,
}

#[near(serializers = [json])]
pub struct LiquidateArgs {
    pub round_id: u64,
    pub proof: Groth16Proof,
    pub root: String,
    pub pos_nullifier: String,
}

#[near(serializers = [json])]
pub struct WithdrawArgs {
    pub proof: Groth16Proof,
    pub root: String,
    pub nullifier: String,
    pub change_commitment: String,
    pub amount: U128,
    pub recipient: AccountId,
    pub pq_sig: Base64VecU8,
}

#[near(serializers = [json])]
pub struct MergeArgs {
    pub proof: Groth16Proof,
    pub root: String,
    pub nullifier1: String,
    pub nullifier2: String,
    pub out_commitment: String,
}

#[near(serializers = [json])]
pub struct DepositMsg {
    pub commitment: String,
    pub proof: Groth16Proof,
}

#[near(serializers = [json])]
pub enum TransferMsg {
    #[serde(rename = "deposit")]
    Deposit(DepositMsg),
    #[serde(rename = "seed")]
    Seed {},
}

#[near(serializers = [json])]
pub struct Config {
    pub owner: AccountId,
    pub token: AccountId,
    pub keeper_pub: [String; 2],
    pub proof_system: ProofSystem,
    pub max_price_age_ms: u64,
    pub round_grace_ms: u64,
    pub max_price_move_bps: u64,
    pub funding_rate_ppb_per_hour: [i64; MARKETS],
    pub keeper_fee: U128,
    pub paused: bool,
    pub relayers: Vec<AccountId>,
}

#[near(serializers = [json])]
pub struct HintView {
    pub index: u32,
    pub leaf_index: u32,
    pub commitment: String,
    pub eph_pub: [String; 2],
    pub ct: Vec<String>,
}

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Umbra {
    owner: AccountId,
    token: AccountId,
    keeper_pub: [F32; 2],
    proof_system: ProofSystem,
    relayers: IterableSet<AccountId>,
    rounds: Vec<PriceRound>,
    max_price_age_ms: u64,
    round_grace_ms: u64,
    max_price_move_bps: u64,
    funding_rate_ppb_per_hour: [i64; MARKETS],
    tree: MerkleTree,
    leaves: Vector<F32>,
    nullifiers: LookupSet<F32>,
    hints: Vector<Hint>,
    pq_keys: LookupMap<AccountId, PqKey>,
    claimable: LookupMap<AccountId, u128>,
    vault: u128,
    stats: Stats,
    paused: bool,
}

fn event(name: &str, data: String) {
    env::log_str(&format!("EVENT_JSON:{{\"standard\":\"umbra\",\"version\":\"1.0.0\",\"event\":\"{name}\",\"data\":{data}}}"));
}

#[near]
impl Umbra {
    #[init]
    pub fn new(owner: AccountId, token: AccountId, keeper_pub: [String; 2], relayer: AccountId) -> Self {
        let mut relayers = IterableSet::new(b"r");
        relayers.insert(relayer);
        Self {
            owner,
            token,
            keeper_pub: [fr(&keeper_pub[0]), fr(&keeper_pub[1])],
            proof_system: ProofSystem::Groth16Bn254,
            relayers,
            rounds: Vec::new(),
            max_price_age_ms: 120_000,
            round_grace_ms: 30_000,
            max_price_move_bps: 1500,
            funding_rate_ppb_per_hour: [0; MARKETS],
            tree: MerkleTree::new(),
            leaves: Vector::new(b"l"),
            nullifiers: LookupSet::new(b"n"),
            hints: Vector::new(b"h"),
            pq_keys: LookupMap::new(b"q"),
            claimable: LookupMap::new(b"c"),
            vault: 0,
            stats: Stats::default(),
            paused: false,
        }
    }

    // ------------------------------------------------------------------ oracle
    /// Relayer pushes fresh mark prices (micro-USD). Funding indices accrue on every push.
    pub fn push_prices(&mut self, p_near: u64, p_btc: u64) -> PriceRound {
        let caller = env::predecessor_account_id();
        require!(self.relayers.contains(&caller) || caller == self.owner, "not a price relayer");
        require!(p_near > 0 && p_near <= MAX_PRICE && p_btc > 0 && p_btc <= MAX_PRICE, "price out of range");
        let now = env::block_timestamp_ms();
        let round = match self.rounds.last() {
            None => PriceRound { id: 1, ts_ms: now, p_near, p_btc, f_near: FUNDING_BASE, f_btc: FUNDING_BASE },
            Some(last) => {
                require!(now > last.ts_ms, "one price round per block");
                if caller != self.owner {
                    require!(within_bps(last.p_near, p_near, self.max_price_move_bps), "NEAR price move too large");
                    require!(within_bps(last.p_btc, p_btc, self.max_price_move_bps), "BTC price move too large");
                }
                let dt = (now - last.ts_ms) as i128;
                PriceRound {
                    id: last.id + 1,
                    ts_ms: now,
                    p_near,
                    p_btc,
                    f_near: accrue(last.f_near, self.funding_rate_ppb_per_hour[0], last.p_near, dt),
                    f_btc: accrue(last.f_btc, self.funding_rate_ppb_per_hour[1], last.p_btc, dt),
                }
            }
        };
        if self.rounds.len() >= ROUND_RING {
            self.rounds.remove(0);
        }
        self.rounds.push(round.clone());
        round
    }

    fn round(&self, id: u64) -> PriceRound {
        let now = env::block_timestamp_ms();
        let latest = self.rounds.last().unwrap_or_else(|| env::panic_str("no price yet"));
        let r = self.rounds.iter().find(|r| r.id == id).unwrap_or_else(|| env::panic_str("unknown price round"));
        require!(now.saturating_sub(r.ts_ms) <= self.max_price_age_ms, "stale price");
        if r.id != latest.id {
            // a superseded round is honoured only briefly (proof generation latency) and only the previous one
            require!(r.id + 1 == latest.id, "price round superseded");
            require!(now.saturating_sub(latest.ts_ms) <= self.round_grace_ms, "price round superseded");
        }
        r.clone()
    }

    // ------------------------------------------------------------------ deposits (NEP-141 receiver)
    pub fn ft_on_transfer(&mut self, sender_id: AccountId, amount: U128, msg: String) -> PromiseOrValue<U128> {
        require!(env::predecessor_account_id() == self.token, "unsupported token");
        let msg: TransferMsg = serde_json::from_str(&msg).unwrap_or_else(|_| env::panic_str("bad msg"));
        match msg {
            TransferMsg::Seed {} => {
                // Anyone may donate liquidity to the vault (counterparty + insurance fund). No shares are minted.
                self.vault += amount.0;
                self.stats.vault_seeded = U128(self.stats.vault_seeded.0 + amount.0);
                event("seed", format!("{{\"from\":\"{sender_id}\",\"amount\":\"{}\"}}", amount.0));
            }
            TransferMsg::Deposit(d) => {
                require!(!self.paused, "paused");
                require!(amount.0 >= MIN_DEPOSIT && amount.0 <= u64::MAX as u128, "deposit amount out of range");
                let c = fr(&d.commitment);
                let inputs = [c, from_u128(amount.0)];
                require!(verifier::verify(self.proof_system, Circuit::Deposit, &d.proof, &inputs), "invalid deposit proof");
                let idx = self.insert_leaf(c);
                self.vault += amount.0;
                self.stats.deposits += 1;
                self.stats.total_deposited = U128(self.stats.total_deposited.0 + amount.0);
                event("deposit", format!("{{\"leaf_index\":{idx},\"commitment\":\"{}\",\"amount\":\"{}\"}}", d.commitment, amount.0));
            }
        }
        PromiseOrValue::Value(U128(0))
    }

    // ------------------------------------------------------------------ trading
    pub fn open_position(&mut self, args: OpenArgs) -> u32 {
        require!(!self.paused, "paused");
        require!(args.ct.len() == 8, "ciphertext must have 8 fields");
        let root = fr(&args.root);
        require!(self.tree.is_known_root(&root), "unknown merkle root");
        let nf = fr(&args.bal_nullifier);
        require!(!self.nullifiers.contains(&nf), "note already spent");
        let r = self.round(args.round_id);
        let pos = fr(&args.pos_commitment);
        let change = fr(&args.change_commitment);
        let eph = [fr(&args.eph_pub[0]), fr(&args.eph_pub[1])];
        let ct: Vec<F32> = args.ct.iter().map(|x| fr(x)).collect();

        let mut inputs = vec![root, nf, pos, change];
        inputs.extend(price_inputs(&r));
        inputs.extend_from_slice(&self.keeper_pub);
        inputs.extend_from_slice(&eph);
        inputs.extend_from_slice(&ct);
        require!(verifier::verify(self.proof_system, Circuit::Open, &args.proof, &inputs), "invalid open proof");

        self.nullifiers.insert(nf);
        let pos_idx = self.insert_leaf(pos);
        let change_idx = self.insert_leaf(change);
        let hint_idx = self.hints.len();
        self.hints.push(Hint { leaf_index: pos_idx, eph_pub: eph, ct });
        self.stats.opens += 1;
        event(
            "open",
            format!("{{\"round\":{},\"nullifier\":\"{}\",\"position_leaf\":{pos_idx},\"change_leaf\":{change_idx},\"hint\":{hint_idx}}}", r.id, args.bal_nullifier),
        );
        pos_idx
    }

    pub fn close_position(&mut self, args: CloseArgs) -> u32 {
        require!(!self.paused, "paused");
        let caller = env::predecessor_account_id();
        let root = fr(&args.root);
        require!(self.tree.is_known_root(&root), "unknown merkle root");
        let nf = fr(&args.pos_nullifier);
        require!(!self.nullifiers.contains(&nf), "position already settled");
        let r = self.round(args.round_id);
        let out = fr(&args.out_commitment);
        self.check_pq(&caller, "close", &format!("{}|{}", args.pos_nullifier, args.out_commitment), &args.pq_sig.0);

        let mut inputs = vec![root, nf, out];
        inputs.extend(price_inputs(&r));
        require!(verifier::verify(self.proof_system, Circuit::Close, &args.proof, &inputs), "invalid close proof");

        self.nullifiers.insert(nf);
        let idx = self.insert_leaf(out);
        self.stats.closes += 1;
        event("close", format!("{{\"round\":{},\"nullifier\":\"{}\",\"out_leaf\":{idx}}}", r.id, args.pos_nullifier));
        idx
    }

    /// Permissionless for anyone who can produce the proof (needs the position opening via the keeper hint).
    pub fn liquidate(&mut self, args: LiquidateArgs) -> Promise {
        let keeper = env::predecessor_account_id();
        let root = fr(&args.root);
        require!(self.tree.is_known_root(&root), "unknown merkle root");
        let nf = fr(&args.pos_nullifier);
        require!(!self.nullifiers.contains(&nf), "position already settled");
        let r = self.round(args.round_id);
        let mut inputs = vec![root, nf];
        inputs.extend(price_inputs(&r));
        require!(verifier::verify(self.proof_system, Circuit::Liquidate, &args.proof, &inputs), "invalid liquidation proof");
        require!(self.vault >= KEEPER_FEE, "vault empty");
        self.nullifiers.insert(nf);
        self.vault -= KEEPER_FEE;
        self.stats.liquidations += 1;
        self.stats.keeper_fees_paid = U128(self.stats.keeper_fees_paid.0 + KEEPER_FEE);
        event("liquidate", format!("{{\"round\":{},\"nullifier\":\"{}\",\"keeper\":\"{keeper}\",\"fee\":\"{KEEPER_FEE}\"}}", r.id, args.pos_nullifier));
        self.pay(keeper, KEEPER_FEE)
    }

    pub fn withdraw(&mut self, args: WithdrawArgs) -> Promise {
        let caller = env::predecessor_account_id();
        let root = fr(&args.root);
        require!(self.tree.is_known_root(&root), "unknown merkle root");
        let nf = fr(&args.nullifier);
        require!(!self.nullifiers.contains(&nf), "note already spent");
        require!(args.amount.0 > 0 && args.amount.0 <= u64::MAX as u128, "amount out of range");
        require!(self.vault >= args.amount.0, "vault has insufficient liquidity");
        let change = fr(&args.change_commitment);
        self.check_pq(
            &caller,
            "withdraw",
            &format!("{}|{}|{}|{}", args.nullifier, args.amount.0, args.recipient, args.change_commitment),
            &args.pq_sig.0,
        );
        let inputs = [root, nf, change, from_u128(args.amount.0), account_field(args.recipient.as_str())];
        require!(verifier::verify(self.proof_system, Circuit::Withdraw, &args.proof, &inputs), "invalid withdraw proof");

        self.nullifiers.insert(nf);
        let idx = self.insert_leaf(change);
        self.vault -= args.amount.0;
        self.stats.withdrawals += 1;
        self.stats.total_withdrawn = U128(self.stats.total_withdrawn.0 + args.amount.0);
        event(
            "withdraw",
            format!("{{\"nullifier\":\"{}\",\"amount\":\"{}\",\"recipient\":\"{}\",\"change_leaf\":{idx}}}", args.nullifier, args.amount.0, args.recipient),
        );
        self.pay(args.recipient, args.amount.0)
    }

    /// Join two shielded notes into one (amounts stay private).
    pub fn merge_notes(&mut self, args: MergeArgs) -> u32 {
        require!(!self.paused, "paused");
        let root = fr(&args.root);
        require!(self.tree.is_known_root(&root), "unknown merkle root");
        let n1 = fr(&args.nullifier1);
        let n2 = fr(&args.nullifier2);
        require!(n1 != n2, "duplicate note");
        require!(!self.nullifiers.contains(&n1) && !self.nullifiers.contains(&n2), "note already spent");
        let out = fr(&args.out_commitment);
        require!(verifier::verify(self.proof_system, Circuit::Merge, &args.proof, &[root, n1, n2, out]), "invalid merge proof");
        self.nullifiers.insert(n1);
        self.nullifiers.insert(n2);
        let idx = self.insert_leaf(out);
        event("merge", format!("{{\"nullifiers\":[\"{}\",\"{}\"],\"out_leaf\":{idx}}}", args.nullifier1, args.nullifier2));
        idx
    }

    /// Collect a payout whose ft_transfer failed (e.g. the receiver was not registered on the token).
    pub fn claim(&mut self) -> Promise {
        let who = env::predecessor_account_id();
        let amt = self.claimable.remove(&who).unwrap_or(0);
        require!(amt > 0, "nothing to claim");
        self.pay(who, amt)
    }

    fn pay(&mut self, to: AccountId, amount: u128) -> Promise {
        Promise::new(self.token.clone())
            .function_call(
                "ft_transfer".to_string(),
                format!("{{\"receiver_id\":\"{to}\",\"amount\":\"{amount}\"}}").into_bytes(),
                NearToken::from_yoctonear(1),
                GAS_FT_TRANSFER,
            )
            .then(
                Promise::new(env::current_account_id()).function_call(
                    "on_payout".to_string(),
                    format!("{{\"to\":\"{to}\",\"amount\":\"{amount}\"}}").into_bytes(),
                    NearToken::from_yoctonear(0),
                    GAS_CALLBACK,
                ),
            )
    }

    #[private]
    pub fn on_payout(&mut self, to: AccountId, amount: U128, #[callback_result] r: Result<(), PromiseError>) -> bool {
        if r.is_err() {
            let cur = self.claimable.get(&to).copied().unwrap_or(0);
            self.claimable.insert(to.clone(), cur + amount.0);
            event("payout_deferred", format!("{{\"to\":\"{to}\",\"amount\":\"{}\"}}", amount.0));
            return false;
        }
        true
    }

    // ------------------------------------------------------------------ post-quantum guard
    /// Trust-on-first-use registration of an SLH-DSA-SHA2-128s public key for the calling account.
    pub fn register_pq_key(&mut self, pk: Base64VecU8) {
        let who = env::predecessor_account_id();
        require!(self.pq_keys.get(&who).is_none(), "PQ key already registered; use rotate_pq_key");
        require!(pk.0.len() == pq::PK_LEN, "bad PQ public key length");
        self.pq_keys.insert(who.clone(), PqKey { pk, nonce: 0 });
        event("pq_register", format!("{{\"account\":\"{who}\"}}"));
    }

    /// Rotation must be signed by the CURRENT PQ key, so a broken ed25519 key alone cannot swap it.
    pub fn rotate_pq_key(&mut self, new_pk: Base64VecU8, sig: Base64VecU8) {
        let who = env::predecessor_account_id();
        require!(new_pk.0.len() == pq::PK_LEN, "bad PQ public key length");
        let payload = near_sdk::base64::Engine::encode(&near_sdk::base64::engine::general_purpose::STANDARD, &new_pk.0);
        self.check_pq(&who, "rotate", &payload, &sig.0);
        let mut k = self.pq_keys.get(&who).cloned().unwrap();
        k.pk = new_pk;
        self.pq_keys.insert(who.clone(), k);
        event("pq_rotate", format!("{{\"account\":\"{who}\"}}"));
    }

    fn check_pq(&mut self, who: &AccountId, action: &str, payload: &str, sig: &[u8]) {
        let mut k = self.pq_keys.get(who).cloned().unwrap_or_else(|| env::panic_str("register a PQ key first"));
        let msg = pq::message(env::current_account_id().as_str(), who.as_str(), action, k.nonce, payload);
        require!(pq::verify(&k.pk.0, &msg, sig), "invalid post-quantum signature");
        k.nonce += 1;
        self.pq_keys.insert(who.clone(), k);
    }

    // ------------------------------------------------------------------ admin
    fn assert_owner(&self) {
        require!(env::predecessor_account_id() == self.owner, "owner only");
    }
    pub fn add_relayer(&mut self, account: AccountId) {
        self.assert_owner();
        self.relayers.insert(account);
    }
    pub fn remove_relayer(&mut self, account: AccountId) {
        self.assert_owner();
        self.relayers.remove(&account);
    }
    /// Signed funding rate in parts-per-billion of price per hour; positive = longs pay shorts.
    pub fn set_funding_rate(&mut self, market: u8, ppb_per_hour: i64) {
        self.assert_owner();
        require!((market as usize) < MARKETS && ppb_per_hour.abs() <= 1_000_000, "bad funding params");
        self.funding_rate_ppb_per_hour[market as usize] = ppb_per_hour;
    }
    pub fn set_paused(&mut self, paused: bool) {
        self.assert_owner();
        self.paused = paused;
    }
    pub fn set_price_params(&mut self, max_price_age_ms: u64, round_grace_ms: u64, max_price_move_bps: u64) {
        self.assert_owner();
        require!(max_price_age_ms <= 600_000 && round_grace_ms <= max_price_age_ms, "bad params");
        self.max_price_age_ms = max_price_age_ms;
        self.round_grace_ms = round_grace_ms;
        self.max_price_move_bps = max_price_move_bps;
    }

    // ------------------------------------------------------------------ views
    pub fn get_config(&self) -> Config {
        Config {
            owner: self.owner.clone(),
            token: self.token.clone(),
            keeper_pub: [to_dec(&self.keeper_pub[0]), to_dec(&self.keeper_pub[1])],
            proof_system: self.proof_system,
            max_price_age_ms: self.max_price_age_ms,
            round_grace_ms: self.round_grace_ms,
            max_price_move_bps: self.max_price_move_bps,
            funding_rate_ppb_per_hour: self.funding_rate_ppb_per_hour,
            keeper_fee: U128(KEEPER_FEE),
            paused: self.paused,
            relayers: self.relayers.iter().cloned().collect(),
        }
    }
    pub fn get_latest_round(&self) -> Option<PriceRound> {
        self.rounds.last().cloned()
    }
    pub fn get_rounds(&self) -> Vec<PriceRound> {
        self.rounds.clone()
    }
    pub fn get_root(&self) -> String {
        to_dec(&self.tree.root())
    }
    pub fn get_leaf_count(&self) -> u32 {
        self.leaves.len()
    }
    pub fn get_leaves(&self, from: u32, limit: u32) -> Vec<String> {
        let end = (from.saturating_add(limit.min(1000))).min(self.leaves.len());
        (from..end).map(|i| to_dec(self.leaves.get(i).unwrap())).collect()
    }
    pub fn get_hint_count(&self) -> u32 {
        self.hints.len()
    }
    pub fn get_hints(&self, from: u32, limit: u32) -> Vec<HintView> {
        let end = (from.saturating_add(limit.min(200))).min(self.hints.len());
        (from..end)
            .map(|i| {
                let h = self.hints.get(i).unwrap();
                HintView {
                    index: i,
                    leaf_index: h.leaf_index,
                    commitment: to_dec(self.leaves.get(h.leaf_index).unwrap()),
                    eph_pub: [to_dec(&h.eph_pub[0]), to_dec(&h.eph_pub[1])],
                    ct: h.ct.iter().map(to_dec).collect(),
                }
            })
            .collect()
    }
    pub fn is_spent(&self, nullifier: String) -> bool {
        self.nullifiers.contains(&fr(&nullifier))
    }
    pub fn are_spent(&self, nullifiers: Vec<String>) -> Vec<bool> {
        nullifiers.iter().map(|n| self.nullifiers.contains(&fr(n))).collect()
    }
    pub fn is_known_root(&self, root: String) -> bool {
        self.tree.is_known_root(&fr(&root))
    }
    pub fn get_stats(&self) -> Stats {
        self.stats.clone()
    }
    pub fn get_vault(&self) -> U128 {
        U128(self.vault)
    }
    pub fn get_pq_key(&self, account: AccountId) -> Option<PqKey> {
        self.pq_keys.get(&account).cloned()
    }
    pub fn get_claimable(&self, account: AccountId) -> U128 {
        U128(self.claimable.get(&account).copied().unwrap_or(0))
    }
}

impl Umbra {
    fn insert_leaf(&mut self, c: F32) -> u32 {
        let idx = self.tree.insert(c);
        self.leaves.push(c);
        idx
    }
}

fn price_inputs(r: &PriceRound) -> [F32; 4] {
    [from_u128(r.p_near as u128), from_u128(r.p_btc as u128), from_u128(r.f_near as u128), from_u128(r.f_btc as u128)]
}

fn within_bps(old: u64, new: u64, bps: u64) -> bool {
    let diff = old.abs_diff(new) as u128;
    diff * 10_000 <= (old as u128) * bps as u128
}

/// f' = f + rate_ppb/h * price * dt  (price-unit funding index, long pays when it rises)
fn accrue(f: u64, rate_ppb_per_hour: i64, price: u64, dt_ms: i128) -> u64 {
    let delta = (rate_ppb_per_hour as i128) * (price as i128) * dt_ms / (3_600_000i128 * 1_000_000_000i128);
    let v = (f as i128 + delta).clamp(1, FUNDING_MAX as i128);
    v as u64
}

#[cfg(test)]
mod tests;

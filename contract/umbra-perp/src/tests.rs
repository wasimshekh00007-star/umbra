//! Unit tests driven by real Groth16 proofs and SLH-DSA signatures (tests-fixtures/scenario.json,
//! produced by scripts/gen-fixtures.mjs from the actual circuits and proving keys).
use super::*;
use near_sdk::test_utils::VMContextBuilder;
use near_sdk::{testing_env, Gas};
use serde_json::Value;

const FIX: &str = include_str!("../tests-fixtures/scenario.json");
const T0: u64 = 1_700_000_000_000;

fn fx() -> Value {
    serde_json::from_str(FIX).unwrap()
}
fn acc(s: &str) -> AccountId {
    s.parse().unwrap()
}
fn ctx(pred: &str, ts_ms: u64) {
    testing_env!(VMContextBuilder::new()
        .current_account_id(acc("umbra.test"))
        .predecessor_account_id(acc(pred))
        .signer_account_id(acc(pred))
        .block_timestamp(ts_ms * 1_000_000)
        .prepaid_gas(Gas::from_tgas(300))
        .build());
}
fn parse<T: near_sdk::serde::de::DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).unwrap()
}

fn setup() -> (Umbra, Value) {
    let f = fx();
    ctx("owner.test", T0);
    let kp: [String; 2] = parse(&f["keeper_pub"]);
    let c = Umbra::new(acc("owner.test"), acc("usdc.test"), kp, acc("relayer.test"));
    (c, f)
}

fn push(c: &mut Umbra, f: &Value, i: usize, ts: u64) {
    ctx("relayer.test", ts);
    let r = &f["rounds"][i];
    let pr = c.push_prices(r["p_near"].as_str().unwrap().parse().unwrap(), r["p_btc"].as_str().unwrap().parse().unwrap());
    assert_eq!(pr.id, r["id"].as_u64().unwrap());
    assert_eq!(pr.f_near.to_string(), r["f_near"].as_str().unwrap());
}

fn deposit(c: &mut Umbra, f: &Value, ts: u64) {
    ctx("usdc.test", ts);
    c.ft_on_transfer(acc("alice.test"), U128(f["deposit"]["amount"].as_str().unwrap().parse().unwrap()), f["deposit"]["msg"].as_str().unwrap().into());
}

fn seed(c: &mut Umbra, ts: u64) {
    ctx("usdc.test", ts);
    c.ft_on_transfer(acc("owner.test"), U128(1_000_000_000_000), "{\"seed\":{}}".into());
}

fn register_pq(c: &mut Umbra, f: &Value, ts: u64) {
    ctx("alice.test", ts);
    c.register_pq_key(Base64VecU8(near_sdk::base64::Engine::decode(&near_sdk::base64::engine::general_purpose::STANDARD, f["pq_pk"].as_str().unwrap()).unwrap()));
}

/// Runs the scenario up to (and including) step `upto`: 1 deposit, 2 open1, 3 close1, 4 open2, 5 liquidate2, 6 withdraw.
fn run(upto: u32) -> (Umbra, Value) {
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    if upto >= 2 {
        ctx("alice.test", T0 + 3_000);
        c.open_position(parse(&f["open1"]));
    }
    push(&mut c, &f, 1, T0 + 10_000);
    register_pq(&mut c, &f, T0 + 10_500);
    if upto >= 3 {
        ctx("alice.test", T0 + 11_000);
        c.close_position(parse(&f["close1"]));
    }
    if upto >= 4 {
        ctx("alice.test", T0 + 12_000);
        c.open_position(parse(&f["open2"]));
    }
    push(&mut c, &f, 2, T0 + 20_000);
    if upto >= 5 {
        ctx("keeper.test", T0 + 21_000);
        let _ = c.liquidate(parse(&f["liquidate2"]));
    }
    if upto >= 6 {
        ctx("alice.test", T0 + 22_000);
        let _ = c.withdraw(parse(&f["withdraw"]));
    }
    if upto >= 7 {
        ctx("alice.test", T0 + 23_000);
        c.merge_notes(parse(&f["merge"]));
    }
    (c, f)
}

#[test]
fn poseidon_and_account_hash_match_js() {
    let f = fx();
    assert_eq!(to_dec(&field::poseidon2(&from_u128(1), &from_u128(2))), f["poseidon_1_2"].as_str().unwrap());
    assert_eq!(to_dec(&account_field("alice.test")), f["recipient_field_alice"].as_str().unwrap());
}

#[test]
fn empty_tree_root_matches_js() {
    let (c, _) = setup();
    // JS: new MerkleTree().root
    assert_eq!(c.get_root(), "15019797232609675441998260052101280400536945603062888308240081994073687793470");
}

#[test]
fn full_lifecycle_deposit_open_close_open_liquidate_withdraw_merge() {
    let (c, f) = run(7);
    assert_eq!(c.get_root(), f["final_root"].as_str().unwrap());
    assert_eq!(c.get_leaf_count() as u64, f["final_leaves"].as_u64().unwrap());
    let s = c.get_stats();
    assert_eq!((s.deposits, s.opens, s.closes, s.liquidations, s.withdrawals), (1, 2, 1, 1, 1));
    assert_eq!(c.get_vault().0, 1_000_000_000_000 + 100_000_000 - KEEPER_FEE - 10_000_000);
    assert_eq!(c.get_hint_count(), 2);
    assert_eq!(c.get_pq_key(acc("alice.test")).unwrap().nonce, 2);
    let h = c.get_hints(0, 10);
    assert_eq!(h[1].ct, parse::<Vec<String>>(&f["open2"]["ct"]));
    assert!(c.is_spent(f["open1"]["bal_nullifier"].as_str().unwrap().into()));
    assert!(c.is_spent(f["liquidate2"]["pos_nullifier"].as_str().unwrap().into()));
}

#[test]
#[should_panic(expected = "note already spent")]
fn open_double_spend_rejected() {
    let (mut c, f) = run(2);
    ctx("alice.test", T0 + 10_200);
    c.open_position(parse(&f["open1"]));
}

#[test]
#[should_panic(expected = "invalid open proof")]
fn open_tampered_ciphertext_rejected() {
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    let mut a = f["open1"].clone();
    a["ct"][0] = Value::String("5".into());
    ctx("alice.test", T0 + 3_000);
    c.open_position(parse(&a));
}

#[test]
#[should_panic(expected = "invalid open proof")]
fn open_with_other_round_prices_rejected() {
    // proof was generated for round 1 prices; submitting it against round 2 must fail
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    push(&mut c, &f, 1, T0 + 3_000);
    let mut a = f["open1"].clone();
    a["round_id"] = Value::from(2);
    ctx("alice.test", T0 + 4_000);
    c.open_position(parse(&a));
}

#[test]
#[should_panic(expected = "stale price")]
fn stale_price_rejected() {
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    ctx("alice.test", T0 + 1_000 + 120_001);
    c.open_position(parse(&f["open1"]));
}

#[test]
#[should_panic(expected = "price round superseded")]
fn superseded_round_rejected_after_grace() {
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    push(&mut c, &f, 1, T0 + 3_000);
    ctx("alice.test", T0 + 3_000 + 30_001);
    c.open_position(parse(&f["open1"]));
}

#[test]
fn superseded_round_accepted_within_grace() {
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    push(&mut c, &f, 1, T0 + 3_000);
    ctx("alice.test", T0 + 10_000);
    c.open_position(parse(&f["open1"]));
}

#[test]
#[should_panic(expected = "unknown merkle root")]
fn unknown_root_rejected() {
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    let mut a = f["open1"].clone();
    a["root"] = Value::String("42".into());
    ctx("alice.test", T0 + 3_000);
    c.open_position(parse(&a));
}

#[test]
#[should_panic(expected = "invalid deposit proof")]
fn deposit_amount_must_match_proof() {
    let (mut c, f) = setup();
    ctx("usdc.test", T0);
    c.ft_on_transfer(acc("alice.test"), U128(100_000_001), f["deposit"]["msg"].as_str().unwrap().into());
}

#[test]
#[should_panic(expected = "unsupported token")]
fn deposit_from_wrong_token_rejected() {
    let (mut c, f) = setup();
    ctx("fake-usdc.test", T0);
    c.ft_on_transfer(acc("alice.test"), U128(100_000_000), f["deposit"]["msg"].as_str().unwrap().into());
}

#[test]
fn anyone_can_donate_to_vault() {
    let (mut c, _) = setup();
    ctx("usdc.test", T0);
    c.ft_on_transfer(acc("alice.test"), U128(7), "{\"seed\":{}}".into());
    assert_eq!(c.get_vault().0, 7);
}

#[test]
#[should_panic(expected = "register a PQ key first")]
fn close_requires_pq_key() {
    let (mut c, f) = setup();
    seed(&mut c, T0);
    push(&mut c, &f, 0, T0 + 1_000);
    deposit(&mut c, &f, T0 + 2_000);
    ctx("alice.test", T0 + 3_000);
    c.open_position(parse(&f["open1"]));
    push(&mut c, &f, 1, T0 + 10_000);
    ctx("alice.test", T0 + 11_000);
    c.close_position(parse(&f["close1"]));
}

#[test]
#[should_panic(expected = "invalid post-quantum signature")]
fn close_with_bad_pq_sig_rejected() {
    let (mut c, f) = run(2);
    let mut a = f["close1"].clone();
    let sig = a["pq_sig"].as_str().unwrap().to_string();
    let mut raw = near_sdk::base64::Engine::decode(&near_sdk::base64::engine::general_purpose::STANDARD, sig).unwrap();
    raw[100] ^= 1;
    a["pq_sig"] = Value::String(near_sdk::base64::Engine::encode(&near_sdk::base64::engine::general_purpose::STANDARD, raw));
    ctx("alice.test", T0 + 11_000);
    c.close_position(parse(&a));
}

#[test]
#[should_panic(expected = "invalid post-quantum signature")]
fn pq_signature_from_other_account_rejected() {
    let (mut c, f) = run(2);
    // mallory registers alice's PQ public key but the signed message binds the account id
    ctx("mallory.test", T0 + 10_600);
    c.register_pq_key(Base64VecU8(near_sdk::base64::Engine::decode(&near_sdk::base64::engine::general_purpose::STANDARD, f["pq_pk"].as_str().unwrap()).unwrap()));
    ctx("mallory.test", T0 + 11_000);
    c.close_position(parse(&f["close1"]));
}

#[test]
#[should_panic(expected = "invalid post-quantum signature")]
fn pq_signature_cannot_be_replayed_for_another_action() {
    // the close signature (action=close, nonce=0) must not authorise a key rotation (action=rotate, nonce=1)
    let (mut c, f) = run(3);
    ctx("alice.test", T0 + 13_000);
    let sig = near_sdk::base64::Engine::decode(&near_sdk::base64::engine::general_purpose::STANDARD, f["close1"]["pq_sig"].as_str().unwrap()).unwrap();
    c.rotate_pq_key(Base64VecU8(vec![9u8; 32]), Base64VecU8(sig));
}

#[test]
#[should_panic(expected = "PQ key already registered")]
fn pq_key_cannot_be_overwritten_by_registration() {
    let (mut c, f) = run(1);
    register_pq(&mut c, &f, T0 + 30_000);
}

#[test]
#[should_panic(expected = "position already settled")]
fn liquidated_position_cannot_be_liquidated_again() {
    let (mut c, f) = run(5);
    ctx("keeper.test", T0 + 21_500);
    let _ = c.liquidate(parse(&f["liquidate2"]));
}

#[test]
#[should_panic(expected = "invalid liquidation proof")]
fn liquidation_proof_needs_matching_price() {
    let (mut c, f) = run(4);
    // replace round 3 with a "healthy" price: proof for round 3 prices doesn't verify against round 4
    ctx("relayer.test", T0 + 20_500);
    c.push_prices(2_600_000, 90_000_000_000);
    let mut a = f["liquidate2"].clone();
    a["round_id"] = Value::from(4);
    ctx("keeper.test", T0 + 21_000);
    let _ = c.liquidate(parse(&a));
}

#[test]
#[should_panic(expected = "note already spent")]
fn withdraw_replay_rejected() {
    let (mut c, f) = run(6);
    ctx("alice.test", T0 + 23_000);
    let _ = c.withdraw(parse(&f["withdraw"]));
}

#[test]
#[should_panic(expected = "note already spent")]
fn merge_replay_rejected() {
    let (mut c, f) = run(7);
    ctx("alice.test", T0 + 24_000);
    c.merge_notes(parse(&f["merge"]));
}

#[test]
#[should_panic(expected = "duplicate note")]
fn merge_same_nullifier_rejected() {
    let (mut c, f) = run(6);
    let mut a = f["merge"].clone();
    a["nullifier2"] = a["nullifier1"].clone();
    ctx("alice.test", T0 + 24_000);
    c.merge_notes(parse(&a));
}

#[test]
#[should_panic(expected = "not a price relayer")]
fn only_relayer_pushes_prices() {
    let (mut c, _) = setup();
    ctx("alice.test", T0 + 1);
    c.push_prices(1, 1);
}

#[test]
#[should_panic(expected = "NEAR price move too large")]
fn relayer_price_jump_guard() {
    let (mut c, f) = setup();
    push(&mut c, &f, 0, T0 + 1_000);
    ctx("relayer.test", T0 + 2_000);
    c.push_prices(3_000_000, 90_000_000_000);
}

#[test]
fn funding_accrues_and_longs_pay() {
    let (mut c, _) = setup();
    ctx("owner.test", T0);
    c.set_funding_rate(0, 10_000); // 0.001% per hour
    ctx("relayer.test", T0 + 1_000);
    let a = c.push_prices(2_500_000, 90_000_000_000);
    ctx("relayer.test", T0 + 1_000 + 3_600_000);
    let b = c.push_prices(2_500_000, 90_000_000_000);
    // +2.5 USD * 1e-5 = 25 micro-USD per unit per hour
    assert_eq!(b.f_near - a.f_near, 25);
    assert_eq!(b.f_btc, a.f_btc);
}

#[test]
#[should_panic(expected = "owner only")]
fn admin_is_owner_only() {
    let (mut c, _) = setup();
    ctx("alice.test", T0);
    c.set_paused(true);
}

#[test]
fn merkle_root_history_ring() {
    let mut t = merkle::MerkleTree::new();
    let first = t.root();
    for i in 0..(merkle::ROOT_HISTORY as u128 + 2) {
        t.insert(from_u128(i + 1));
    }
    assert!(!t.is_known_root(&first));
    assert!(t.is_known_root(&t.root()));
}

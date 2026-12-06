//! Umbra test USDC: a NEP-141 token with 6 decimals and a public faucet. TESTNET ONLY – worthless.
use near_contract_standards::fungible_token::metadata::{FungibleTokenMetadata, FungibleTokenMetadataProvider, FT_METADATA_SPEC};
use near_contract_standards::fungible_token::{FungibleToken, FungibleTokenCore, FungibleTokenResolver};
use near_contract_standards::storage_management::{StorageBalance, StorageBalanceBounds, StorageManagement};
use near_sdk::json_types::U128;
use near_sdk::store::LookupMap;
use near_sdk::{env, near, require, AccountId, NearToken, PanicOnDefault, PromiseOrValue};

pub const FAUCET_AMOUNT: u128 = 1_000_000_000; // 1,000 tUSDC
pub const FAUCET_COOLDOWN_MS: u64 = 3_600_000; // 1 hour

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct UmbraUsdc {
    token: FungibleToken,
    owner: AccountId,
    last_claim: LookupMap<AccountId, u64>,
}

#[near]
impl UmbraUsdc {
    #[init]
    pub fn new(owner: AccountId) -> Self {
        Self { token: FungibleToken::new(b"t"), owner, last_claim: LookupMap::new(b"f") }
    }

    /// Mint 1,000 tUSDC to the caller (once per hour). Registers storage automatically if a deposit is attached.
    #[payable]
    pub fn faucet(&mut self) -> U128 {
        let who = env::predecessor_account_id();
        let now = env::block_timestamp_ms();
        if let Some(t) = self.last_claim.get(&who) {
            require!(now >= t + FAUCET_COOLDOWN_MS, "faucet cooldown: try again later");
        }
        if !self.token.accounts.contains_key(&who) {
            let min = self.token.storage_balance_bounds().min;
            require!(env::attached_deposit() >= min, "attach 0.00125 NEAR to register storage");
            self.token.internal_register_account(&who);
            let refund = env::attached_deposit().saturating_sub(min);
            if !refund.is_zero() {
                near_sdk::Promise::new(who.clone()).transfer(refund);
            }
        }
        self.token.internal_deposit(&who, FAUCET_AMOUNT);
        self.last_claim.insert(who.clone(), now);
        near_contract_standards::fungible_token::events::FtMint { owner_id: &who, amount: U128(FAUCET_AMOUNT), memo: Some("faucet") }.emit();
        U128(FAUCET_AMOUNT)
    }

    /// Owner mint (used to seed the Umbra vault on testnet).
    pub fn mint(&mut self, account_id: AccountId, amount: U128) {
        require!(env::predecessor_account_id() == self.owner, "owner only");
        if !self.token.accounts.contains_key(&account_id) {
            self.token.internal_register_account(&account_id);
        }
        self.token.internal_deposit(&account_id, amount.0);
        near_contract_standards::fungible_token::events::FtMint { owner_id: &account_id, amount, memo: Some("mint") }.emit();
    }

    pub fn faucet_available_at(&self, account_id: AccountId) -> u64 {
        self.last_claim.get(&account_id).map(|t| t + FAUCET_COOLDOWN_MS).unwrap_or(0)
    }
}

#[near]
impl FungibleTokenCore for UmbraUsdc {
    #[payable]
    fn ft_transfer(&mut self, receiver_id: AccountId, amount: U128, memo: Option<String>) {
        self.token.ft_transfer(receiver_id, amount, memo)
    }
    #[payable]
    fn ft_transfer_call(&mut self, receiver_id: AccountId, amount: U128, memo: Option<String>, msg: String) -> PromiseOrValue<U128> {
        self.token.ft_transfer_call(receiver_id, amount, memo, msg)
    }
    fn ft_total_supply(&self) -> U128 {
        self.token.ft_total_supply()
    }
    fn ft_balance_of(&self, account_id: AccountId) -> U128 {
        self.token.ft_balance_of(account_id)
    }
}

#[near]
impl FungibleTokenResolver for UmbraUsdc {
    #[private]
    fn ft_resolve_transfer(&mut self, sender_id: AccountId, receiver_id: AccountId, amount: U128) -> U128 {
        let (used, _burned) = self.token.internal_ft_resolve_transfer(&sender_id, receiver_id, amount);
        used.into()
    }
}

#[near]
impl StorageManagement for UmbraUsdc {
    #[payable]
    fn storage_deposit(&mut self, account_id: Option<AccountId>, registration_only: Option<bool>) -> StorageBalance {
        self.token.storage_deposit(account_id, registration_only)
    }
    #[payable]
    fn storage_withdraw(&mut self, amount: Option<NearToken>) -> StorageBalance {
        self.token.storage_withdraw(amount)
    }
    #[payable]
    fn storage_unregister(&mut self, force: Option<bool>) -> bool {
        self.token.internal_storage_unregister(force).is_some()
    }
    fn storage_balance_bounds(&self) -> StorageBalanceBounds {
        self.token.storage_balance_bounds()
    }
    fn storage_balance_of(&self, account_id: AccountId) -> Option<StorageBalance> {
        self.token.storage_balance_of(account_id)
    }
}

#[near]
impl FungibleTokenMetadataProvider for UmbraUsdc {
    fn ft_metadata(&self) -> FungibleTokenMetadata {
        FungibleTokenMetadata {
            spec: FT_METADATA_SPEC.to_string(),
            name: "Umbra Test USDC".to_string(),
            symbol: "tUSDC".to_string(),
            icon: Some("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='15' fill='%232775CA'/%3E%3Ctext x='16' y='21' font-size='14' text-anchor='middle' fill='white' font-family='Arial'%3E$%3C/text%3E%3C/svg%3E".to_string()),
            reference: None,
            reference_hash: None,
            decimals: 6,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use near_sdk::test_utils::{accounts, VMContextBuilder};
    use near_sdk::testing_env;

    fn ctx(who: AccountId, deposit: NearToken, ts_ms: u64) {
        testing_env!(VMContextBuilder::new()
            .predecessor_account_id(who)
            .attached_deposit(deposit)
            .block_timestamp(ts_ms * 1_000_000)
            .build());
    }

    #[test]
    fn faucet_registers_mints_and_rate_limits() {
        ctx(accounts(0), NearToken::from_yoctonear(0), 1);
        let mut c = UmbraUsdc::new(accounts(0));
        ctx(accounts(1), NearToken::from_millinear(13), 1000);
        assert_eq!(c.faucet().0, FAUCET_AMOUNT);
        assert_eq!(c.ft_balance_of(accounts(1)).0, FAUCET_AMOUNT);
        ctx(accounts(1), NearToken::from_yoctonear(0), 1000 + FAUCET_COOLDOWN_MS);
        c.faucet();
        assert_eq!(c.ft_balance_of(accounts(1)).0, 2 * FAUCET_AMOUNT);
        assert_eq!(c.ft_metadata().decimals, 6);
    }

    #[test]
    #[should_panic(expected = "faucet cooldown")]
    fn faucet_cooldown() {
        ctx(accounts(0), NearToken::from_yoctonear(0), 1);
        let mut c = UmbraUsdc::new(accounts(0));
        ctx(accounts(1), NearToken::from_millinear(13), 1000);
        c.faucet();
        ctx(accounts(1), NearToken::from_yoctonear(0), 2000);
        c.faucet();
    }

    #[test]
    #[should_panic(expected = "attach 0.00125 NEAR")]
    fn faucet_requires_storage_deposit() {
        ctx(accounts(0), NearToken::from_yoctonear(0), 1);
        let mut c = UmbraUsdc::new(accounts(0));
        ctx(accounts(2), NearToken::from_yoctonear(0), 1000);
        c.faucet();
    }

    #[test]
    #[should_panic(expected = "owner only")]
    fn mint_owner_only() {
        ctx(accounts(0), NearToken::from_yoctonear(0), 1);
        let mut c = UmbraUsdc::new(accounts(0));
        ctx(accounts(1), NearToken::from_yoctonear(0), 2);
        c.mint(accounts(1), U128(5));
    }
}

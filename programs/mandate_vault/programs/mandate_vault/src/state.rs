use anchor_lang::prelude::*;

pub const VAULT_SEED: &[u8] = b"vault";
pub const RECEIPT_SEED: &[u8] = b"receipt";
pub const MAX_MERCHANTS: usize = 8;
pub const MAX_ID_LEN: usize = 32;
/// DEVGEL has 2 decimals so 1 token unit = 1 tetri (matches packages/shared money).
pub const DEVGEL_DECIMALS: u8 = 2;

/// One vault per signed IntentMandate. PDA: ["vault", mandate_hash].
/// Holds the budget in its own token account; only `pay` moves it out, within the rules below.
#[account]
#[derive(InitSpace)]
pub struct Vault {
    /// The person who signed the mandate and funded the vault. Can revoke.
    pub owner: Pubkey,
    /// Key the shopping agent (via solana-adapter) pays with.
    pub agent: Pubkey,
    /// Gateway approval key: must co-sign payments above `step_up_above`.
    pub approver: Pubkey,
    pub mint: Pubkey,
    /// sha256 of the signed mandate bytes (packages/shared mandateHash). Ties chain state to the mandate.
    pub mandate_hash: [u8; 32],
    #[max_len(MAX_ID_LEN)]
    pub mandate_id: String,
    /// All amounts in tetri (token base units).
    pub budget: u64,
    pub spent: u64,
    pub step_up_above: u64,
    /// Unix seconds.
    pub expires_at: i64,
    pub revoked: bool,
    /// Wallets (token account owners) the vault may pay.
    #[max_len(MAX_MERCHANTS)]
    pub merchants: Vec<Pubkey>,
    pub bump: u8,
}

/// One per paid order. PDA: ["receipt", vault, order_id]. Its existence blocks paying an order twice.
#[account]
#[derive(InitSpace)]
pub struct Receipt {
    pub vault: Pubkey,
    #[max_len(MAX_ID_LEN)]
    pub order_id: String,
    pub merchant: Pubkey,
    pub amount: u64,
    pub paid_at: i64,
    /// True if the approver co-signed.
    pub approved: bool,
    pub bump: u8,
}

#[event]
pub struct VaultCreated {
    pub vault: Pubkey,
    pub mandate_hash: [u8; 32],
    pub mandate_id: String,
    pub budget: u64,
    pub expires_at: i64,
}

#[event]
pub struct PaymentMade {
    pub vault: Pubkey,
    pub mandate_hash: [u8; 32],
    pub order_id: String,
    pub merchant: Pubkey,
    pub amount: u64,
    pub spent: u64,
    pub approved: bool,
}

#[event]
pub struct VaultRevoked {
    pub vault: Pubkey,
    pub refunded: u64,
}

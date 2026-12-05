use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Mandate vault was revoked")]
    Revoked,
    #[msg("Mandate has expired")]
    Expired,
    #[msg("Payment would exceed the mandate budget")]
    BudgetExceeded,
    #[msg("Merchant is not allowed by the mandate")]
    MerchantNotAllowed,
    #[msg("Payment above the approval threshold needs the approver's signature")]
    ApprovalRequired,
    #[msg("Signer is not the vault's approver")]
    WrongApprover,
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Order id must be 1-32 bytes")]
    InvalidOrderId,
    #[msg("Mandate id must be 1-32 bytes")]
    InvalidMandateId,
    #[msg("Expiry must be in the future")]
    InvalidExpiry,
    #[msg("Step-up threshold must not exceed the budget")]
    InvalidThreshold,
    #[msg("Between 1 and 8 merchants are required")]
    InvalidMerchants,
    #[msg("Mint must have 2 decimals (1 unit = 1 tetri)")]
    WrongDecimals,
    #[msg("Arithmetic overflow")]
    Overflow,
}

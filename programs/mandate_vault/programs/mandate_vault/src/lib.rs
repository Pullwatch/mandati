//! mandate_vault: lock #2 of Mandati. The budget of a signed IntentMandate sits in a PDA-owned
//! token account. Only `pay` moves it, and only within budget, before expiry, to allowed merchants,
//! with the approver's co-signature above the step-up threshold, once per order.
//! This holds even if the Gateway is bypassed and the agent key is used directly.
pub mod error;
pub mod state;

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, TransferChecked},
};

pub use error::VaultError;
pub use state::*;

declare_id!("7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp");

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateVaultArgs {
    pub mandate_hash: [u8; 32],
    pub mandate_id: String,
    pub budget: u64,
    pub step_up_above: u64,
    pub expires_at: i64,
    pub agent: Pubkey,
    pub approver: Pubkey,
    pub merchants: Vec<Pubkey>,
}

#[program]
pub mod mandate_vault {
    use super::*;

    /// Owner creates the vault for a mandate and deposits exactly `budget` tetri into it.
    pub fn create_vault(ctx: Context<CreateVault>, args: CreateVaultArgs) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(!args.mandate_id.is_empty() && args.mandate_id.len() <= MAX_ID_LEN, VaultError::InvalidMandateId);
        require!(args.budget > 0, VaultError::InvalidAmount);
        require!(args.step_up_above <= args.budget, VaultError::InvalidThreshold);
        require!(args.expires_at > now, VaultError::InvalidExpiry);
        require!(!args.merchants.is_empty() && args.merchants.len() <= MAX_MERCHANTS, VaultError::InvalidMerchants);
        require!(ctx.accounts.mint.decimals == DEVGEL_DECIMALS, VaultError::WrongDecimals);

        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.owner_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault_token.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            args.budget,
            DEVGEL_DECIMALS,
        )?;

        let vault = &mut ctx.accounts.vault;
        vault.set_inner(Vault {
            owner: ctx.accounts.owner.key(),
            agent: args.agent,
            approver: args.approver,
            mint: ctx.accounts.mint.key(),
            mandate_hash: args.mandate_hash,
            mandate_id: args.mandate_id.clone(),
            budget: args.budget,
            spent: 0,
            step_up_above: args.step_up_above,
            expires_at: args.expires_at,
            revoked: false,
            merchants: args.merchants,
            bump: ctx.bumps.vault,
        });
        emit!(VaultCreated {
            vault: vault.key(),
            mandate_hash: args.mandate_hash,
            mandate_id: args.mandate_id,
            budget: args.budget,
            expires_at: args.expires_at,
        });
        Ok(())
    }

    /// Agent pays a merchant for one order. Every limit is checked here, on-chain.
    pub fn pay(ctx: Context<Pay>, order_id: String, amount: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let vault = &ctx.accounts.vault;
        require!(!vault.revoked, VaultError::Revoked);
        require!(now < vault.expires_at, VaultError::Expired);
        require!(amount > 0, VaultError::InvalidAmount);
        require!(!order_id.is_empty() && order_id.len() <= MAX_ID_LEN, VaultError::InvalidOrderId);
        let merchant = ctx.accounts.merchant_token.owner;
        require!(vault.merchants.contains(&merchant), VaultError::MerchantNotAllowed);
        let new_spent = vault.spent.checked_add(amount).ok_or(VaultError::Overflow)?;
        require!(new_spent <= vault.budget, VaultError::BudgetExceeded);
        let approved = match &ctx.accounts.approver {
            Some(a) => {
                require_keys_eq!(a.key(), vault.approver, VaultError::WrongApprover);
                true
            }
            None => false,
        };
        require!(amount <= vault.step_up_above || approved, VaultError::ApprovalRequired);

        let hash = vault.mandate_hash;
        let bump = [vault.bump];
        let seeds: &[&[u8]] = &[VAULT_SEED, &hash, &bump];
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.merchant_token.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            DEVGEL_DECIMALS,
        )?;

        let vault = &mut ctx.accounts.vault;
        vault.spent = new_spent;
        ctx.accounts.receipt.set_inner(Receipt {
            vault: vault.key(),
            order_id: order_id.clone(),
            merchant,
            amount,
            paid_at: now,
            approved,
            bump: ctx.bumps.receipt,
        });
        emit!(PaymentMade {
            vault: vault.key(),
            mandate_hash: hash,
            order_id,
            merchant,
            amount,
            spent: new_spent,
            approved,
        });
        Ok(())
    }

    /// Owner stops the mandate and takes back whatever is left in the vault.
    pub fn revoke(ctx: Context<Revoke>) -> Result<()> {
        let refunded = ctx.accounts.vault_token.amount;
        if refunded > 0 {
            let hash = ctx.accounts.vault.mandate_hash;
            let bump = [ctx.accounts.vault.bump];
            let seeds: &[&[u8]] = &[VAULT_SEED, &hash, &bump];
            token::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        from: ctx.accounts.vault_token.to_account_info(),
                        mint: ctx.accounts.mint.to_account_info(),
                        to: ctx.accounts.owner_token.to_account_info(),
                        authority: ctx.accounts.vault.to_account_info(),
                    },
                    &[seeds],
                ),
                refunded,
                DEVGEL_DECIMALS,
            )?;
        }
        ctx.accounts.vault.revoked = true;
        emit!(VaultRevoked { vault: ctx.accounts.vault.key(), refunded });
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(args: CreateVaultArgs)]
pub struct CreateVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        init,
        payer = owner,
        space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, args.mandate_hash.as_ref()],
        bump,
    )]
    pub vault: Account<'info, Vault>,
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    #[account(
        init,
        payer = owner,
        associated_token::mint = mint,
        associated_token::authority = vault,
    )]
    pub vault_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(order_id: String)]
pub struct Pay<'info> {
    #[account(mut)]
    pub agent: Signer<'info>,
    /// Required only when amount > step_up_above.
    pub approver: Option<Signer<'info>>,
    #[account(
        mut,
        has_one = agent,
        has_one = mint,
        seeds = [VAULT_SEED, vault.mandate_hash.as_ref()],
        bump = vault.bump,
    )]
    pub vault: Account<'info, Vault>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub merchant_token: Account<'info, TokenAccount>,
    pub mint: Account<'info, Mint>,
    #[account(
        init,
        payer = agent,
        space = 8 + Receipt::INIT_SPACE,
        seeds = [RECEIPT_SEED, vault.key().as_ref(), order_id.as_bytes()],
        bump,
    )]
    pub receipt: Account<'info, Receipt>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Revoke<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut,
        has_one = owner,
        has_one = mint,
        seeds = [VAULT_SEED, vault.mandate_hash.as_ref()],
        bump = vault.bump,
    )]
    pub vault: Account<'info, Vault>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

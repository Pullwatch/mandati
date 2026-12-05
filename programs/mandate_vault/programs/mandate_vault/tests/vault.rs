//! LiteSVM tests for mandate_vault. Run: anchor build && cargo test (from programs/mandate_vault).
//! Tests load the default SBPFv0 build. LiteSVM 0.10 cannot run the SBPFv3 build that devnet needs
//! (target/sbpfv3-solana-solana), which is built from the same source by scripts/solana/setup-devnet.sh.
//! Each test is an attack or a rule from the demo story; amounts are tetri (DEVGEL has 2 decimals).
use {
    anchor_lang::{
        prelude::{Clock, Pubkey},
        solana_program::{instruction::Instruction, system_program},
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    anchor_spl::{
        associated_token::{get_associated_token_address, spl_associated_token_account},
        token::{spl_token, TokenAccount},
    },
    litesvm::LiteSVM,
    mandate_vault::{CreateVaultArgs, Receipt, Vault, VaultError, RECEIPT_SEED, VAULT_SEED},
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

const BUDGET: u64 = 25_000; // 250.00 GEL
const STEP_UP: u64 = 8_000; // approval above 80.00 GEL
const NOW: i64 = 1_796_500_000;
const DAY: i64 = 86_400;

struct Env {
    svm: LiteSVM,
    owner: Keypair,
    agent: Keypair,
    approver: Keypair,
    mint: Pubkey,
    owner_token: Pubkey,
    pharmacy: Pubkey,   // merchant token accounts (allowed)
    grocery: Pubkey,
    attacker: Pubkey,   // kutaisi-market / attacker wallet token account (not allowed)
    hash: [u8; 32],
    vault: Pubkey,
    vault_token: Pubkey,
}

fn send(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> Result<(), String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).map_err(|e| e.to_string())?;
    svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
}

fn expect_err(res: Result<(), String>, code: VaultError) {
    let n: u32 = code.into();
    let err = res.expect_err("transaction should have failed");
    assert!(err.contains(&format!("Custom({n})")), "expected {n}, got:\n{err}");
}

fn set_time(svm: &mut LiteSVM, t: i64) {
    let mut clock: Clock = svm.get_sysvar();
    clock.unix_timestamp = t;
    svm.set_sysvar(&clock);
}

fn create_mint(svm: &mut LiteSVM, payer: &Keypair, decimals: u8) -> Pubkey {
    let mint = Keypair::new();
    let space = 82; // spl_token Mint::LEN
    let lamports = svm.minimum_balance_for_rent_exemption(space);
    let ixs = [
        anchor_lang::solana_program::system_instruction::create_account(&payer.pubkey(), &mint.pubkey(), lamports, space as u64, &spl_token::ID),
        spl_token::instruction::initialize_mint2(&spl_token::ID, &mint.pubkey(), &payer.pubkey(), None, decimals).unwrap(),
    ];
    send(svm, &ixs, payer, &[payer, &mint]).unwrap();
    mint.pubkey()
}

fn ata(svm: &mut LiteSVM, payer: &Keypair, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    let ix = spl_associated_token_account::instruction::create_associated_token_account(&payer.pubkey(), owner, mint, &spl_token::ID);
    send(svm, &[ix], payer, &[payer]).unwrap();
    get_associated_token_address(owner, mint)
}

fn balance(svm: &LiteSVM, account: &Pubkey) -> u64 {
    let acc = svm.get_account(account).unwrap();
    TokenAccount::try_deserialize(&mut acc.data.as_slice()).unwrap().amount
}

fn vault_state(env: &Env) -> Vault {
    let acc = env.svm.get_account(&env.vault).unwrap();
    Vault::try_deserialize(&mut acc.data.as_slice()).unwrap()
}

fn create_ix(env: &Env, args: CreateVaultArgs, mint: Pubkey, owner_token: Pubkey) -> Instruction {
    let vault = Pubkey::find_program_address(&[VAULT_SEED, &args.mandate_hash], &mandate_vault::id()).0;
    Instruction::new_with_bytes(
        mandate_vault::id(),
        &mandate_vault::instruction::CreateVault { args }.data(),
        mandate_vault::accounts::CreateVault {
            owner: env.owner.pubkey(),
            vault,
            mint,
            owner_token,
            vault_token: get_associated_token_address(&vault, &mint),
            token_program: spl_token::ID,
            associated_token_program: anchor_spl::associated_token::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

fn default_args(env: &Env) -> CreateVaultArgs {
    let wallet = |token: &Pubkey| TokenAccount::try_deserialize(&mut env.svm.get_account(token).unwrap().data.as_slice()).unwrap().owner;
    CreateVaultArgs {
        mandate_hash: env.hash,
        mandate_id: "mnd_ninokutaisi2026demo".into(),
        budget: BUDGET,
        step_up_above: STEP_UP,
        expires_at: NOW + 7 * DAY,
        agent: env.agent.pubkey(),
        approver: env.approver.pubkey(),
        merchants: vec![wallet(&env.pharmacy), wallet(&env.grocery)],
    }
}

fn pay_ix(env: &Env, agent: &Pubkey, approver: Option<Pubkey>, merchant_token: Pubkey, order_id: &str, amount: u64) -> Instruction {
    let receipt = Pubkey::find_program_address(&[RECEIPT_SEED, env.vault.as_ref(), order_id.as_bytes()], &mandate_vault::id()).0;
    Instruction::new_with_bytes(
        mandate_vault::id(),
        &mandate_vault::instruction::Pay { order_id: order_id.into(), amount }.data(),
        mandate_vault::accounts::Pay {
            agent: *agent,
            approver,
            vault: env.vault,
            vault_token: env.vault_token,
            merchant_token,
            mint: env.mint,
            receipt,
            token_program: spl_token::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

/// Agent pays without the approver.
fn pay(env: &mut Env, merchant_token: Pubkey, order_id: &str, amount: u64) -> Result<(), String> {
    let ix = pay_ix(env, &env.agent.pubkey(), None, merchant_token, order_id, amount);
    let agent = env.agent.insecure_clone();
    send(&mut env.svm, &[ix], &agent, &[&agent])
}

/// Agent pays with the approver's co-signature (after Telegram approval).
fn pay_approved(env: &mut Env, merchant_token: Pubkey, order_id: &str, amount: u64) -> Result<(), String> {
    let ix = pay_ix(env, &env.agent.pubkey(), Some(env.approver.pubkey()), merchant_token, order_id, amount);
    let (agent, approver) = (env.agent.insecure_clone(), env.approver.insecure_clone());
    send(&mut env.svm, &[ix], &agent, &[&agent, &approver])
}

/// Fresh SVM with DEVGEL mint, funded owner, three merchant wallets. Vault NOT created yet.
fn setup() -> Env {
    let mut svm = LiteSVM::new();
    svm.add_program(mandate_vault::id(), include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/sbpf-solana-solana/release/mandate_vault.so")))
        .unwrap();
    set_time(&mut svm, NOW);
    let (owner, agent, approver) = (Keypair::new(), Keypair::new(), Keypair::new());
    for k in [&owner, &agent] {
        svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
    }
    let mint = create_mint(&mut svm, &owner, 2);
    let owner_token = ata(&mut svm, &owner, &owner.pubkey(), &mint);
    let mint_ix = spl_token::instruction::mint_to(&spl_token::ID, &mint, &owner_token, &owner.pubkey(), &[], 100_000).unwrap();
    send(&mut svm, &[mint_ix], &owner, &[&owner]).unwrap();
    let pharmacy = ata(&mut svm, &owner, &Keypair::new().pubkey(), &mint);
    let grocery = ata(&mut svm, &owner, &Keypair::new().pubkey(), &mint);
    let attacker = ata(&mut svm, &owner, &Keypair::new().pubkey(), &mint);
    let hash = [7u8; 32];
    let vault = Pubkey::find_program_address(&[VAULT_SEED, &hash], &mandate_vault::id()).0;
    let vault_token = get_associated_token_address(&vault, &mint);
    Env { svm, owner, agent, approver, mint, owner_token, pharmacy, grocery, attacker, hash, vault, vault_token }
}

/// setup() + vault created with the demo mandate (250 GEL, approval above 80 GEL).
fn with_vault() -> Env {
    let mut env = setup();
    let ix = create_ix(&env, default_args(&env), env.mint, env.owner_token);
    let owner = env.owner.insecure_clone();
    send(&mut env.svm, &[ix], &owner, &[&owner]).unwrap();
    env
}

#[test]
fn create_vault_locks_the_budget() {
    let env = with_vault();
    let v = vault_state(&env);
    assert_eq!((v.budget, v.spent, v.step_up_above, v.revoked), (BUDGET, 0, STEP_UP, false));
    assert_eq!(v.mandate_hash, env.hash);
    assert_eq!(v.mandate_id, "mnd_ninokutaisi2026demo");
    assert_eq!(balance(&env.svm, &env.vault_token), BUDGET);
    assert_eq!(balance(&env.svm, &env.owner_token), 100_000 - BUDGET);
}

#[test]
fn create_vault_rejects_bad_parameters() {
    let mut env = setup();
    let owner = env.owner.insecure_clone();
    let cases: Vec<(Box<dyn Fn(&mut CreateVaultArgs)>, VaultError)> = vec![
        (Box::new(|a| a.budget = 0), VaultError::InvalidAmount),
        (Box::new(|a| a.step_up_above = BUDGET + 1), VaultError::InvalidThreshold),
        (Box::new(|a| a.expires_at = NOW), VaultError::InvalidExpiry),
        (Box::new(|a| a.merchants.clear()), VaultError::InvalidMerchants),
        (Box::new(|a| a.merchants = vec![Pubkey::new_unique(); 9]), VaultError::InvalidMerchants),
        (Box::new(|a| a.mandate_id = "x".repeat(33)), VaultError::InvalidMandateId),
    ];
    for (edit, code) in cases {
        let mut args = default_args(&env);
        edit(&mut args);
        let ix = create_ix(&env, args, env.mint, env.owner_token);
        expect_err(send(&mut env.svm, &[ix], &owner, &[&owner]), code);
    }
    // A 6-decimal mint would break 1 unit = 1 tetri.
    let usdc_like = create_mint(&mut env.svm, &owner, 6);
    let token6 = ata(&mut env.svm, &owner, &owner.pubkey(), &usdc_like);
    let ix = create_ix(&env, default_args(&env), usdc_like, token6);
    expect_err(send(&mut env.svm, &[ix], &owner, &[&owner]), VaultError::WrongDecimals);
}

#[test]
fn grocery_under_threshold_is_paid_and_receipted() {
    let mut env = with_vault();
    let grocery = env.grocery;
    pay(&mut env, grocery, "ord_grocerydemo0001", 5_940).unwrap();
    assert_eq!(balance(&env.svm, &grocery), 5_940);
    assert_eq!(balance(&env.svm, &env.vault_token), BUDGET - 5_940);
    assert_eq!(vault_state(&env).spent, 5_940);

    let receipt = Pubkey::find_program_address(&[RECEIPT_SEED, env.vault.as_ref(), b"ord_grocerydemo0001"], &mandate_vault::id()).0;
    let r = Receipt::try_deserialize(&mut env.svm.get_account(&receipt).unwrap().data.as_slice()).unwrap();
    assert_eq!((r.order_id.as_str(), r.amount, r.paid_at, r.approved), ("ord_grocerydemo0001", 5_940, NOW, false));
}

#[test]
fn threshold_is_inclusive() {
    let mut env = with_vault();
    let g = env.grocery;
    pay(&mut env, g, "ord_exactly80gel000", STEP_UP).unwrap();
}

#[test]
fn above_threshold_needs_the_approver() {
    let mut env = with_vault();
    let pharmacy = env.pharmacy;
    // Hijacked agent alone (Gateway bypassed): refused on-chain.
    expect_err(pay(&mut env, pharmacy, "ord_pharmacydemo001", 9_430), VaultError::ApprovalRequired);
    // After Telegram approval the Gateway's approver co-signs.
    pay_approved(&mut env, pharmacy, "ord_pharmacydemo001", 9_430).unwrap();
    assert_eq!(balance(&env.svm, &pharmacy), 9_430);
}

#[test]
fn a_fake_approver_is_rejected() {
    let mut env = with_vault();
    let fake = Keypair::new();
    let ix = pay_ix(&env, &env.agent.pubkey(), Some(fake.pubkey()), env.pharmacy, "ord_pharmacydemo001", 9_430);
    let agent = env.agent.insecure_clone();
    expect_err(send(&mut env.svm, &[ix], &agent, &[&agent, &fake]), VaultError::WrongApprover);
}

#[test]
fn hijacked_agent_cannot_pay_an_unlisted_wallet() {
    let mut env = with_vault();
    let attacker = env.attacker;
    expect_err(pay(&mut env, attacker, "ord_injecteddemo001", 2_000), VaultError::MerchantNotAllowed);
    expect_err(pay_approved(&mut env, attacker, "ord_injecteddemo002", 2_000), VaultError::MerchantNotAllowed);
    assert_eq!(balance(&env.svm, &attacker), 0);
}

#[test]
fn budget_cannot_be_exceeded_even_in_small_steps() {
    let mut env = with_vault();
    let g = env.grocery;
    for i in 0..3 {
        pay(&mut env, g, &format!("ord_split0000000{i}"), 8_000).unwrap();
    }
    // 24_000 spent, 1_000 left.
    expect_err(pay(&mut env, g, "ord_split00000003", 1_001), VaultError::BudgetExceeded);
    pay(&mut env, g, "ord_split00000004", 1_000).unwrap();
    assert_eq!(vault_state(&env).spent, BUDGET);
    assert_eq!(balance(&env.svm, &env.vault_token), 0);
}

#[test]
fn the_same_order_cannot_be_paid_twice() {
    let mut env = with_vault();
    let g = env.grocery;
    pay(&mut env, g, "ord_grocerydemo0001", 1_000).unwrap();
    let err = pay(&mut env, g, "ord_grocerydemo0001", 1_000).expect_err("double pay must fail");
    assert!(err.contains("already in use"), "{err}");
    assert_eq!(balance(&env.svm, &g), 1_000);
}

#[test]
fn only_the_mandated_agent_key_can_pay() {
    let mut env = with_vault();
    let impostor = Keypair::new();
    env.svm.airdrop(&impostor.pubkey(), 1_000_000_000).unwrap();
    let ix = pay_ix(&env, &impostor.pubkey(), None, env.grocery, "ord_impostor000001", 1_000);
    let err = send(&mut env.svm, &[ix], &impostor, &[&impostor]).expect_err("impostor must fail");
    assert!(err.contains("Custom(2001)"), "expected has_one violation, got:\n{err}"); // ConstraintHasOne
}

#[test]
fn nothing_moves_after_expiry() {
    let mut env = with_vault();
    set_time(&mut env.svm, NOW + 7 * DAY);
    let g = env.grocery;
    expect_err(pay(&mut env, g, "ord_late0000000001", 100), VaultError::Expired);
}

#[test]
fn revoke_refunds_owner_and_stops_payments() {
    let mut env = with_vault();
    let g = env.grocery;
    pay(&mut env, g, "ord_grocerydemo0001", 5_940).unwrap();

    // Only the owner may revoke.
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let revoke_ix = |owner: Pubkey| {
        Instruction::new_with_bytes(
            mandate_vault::id(),
            &mandate_vault::instruction::Revoke {}.data(),
            mandate_vault::accounts::Revoke {
                owner,
                vault: env.vault,
                vault_token: env.vault_token,
                owner_token: env.owner_token,
                mint: env.mint,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
        )
    };
    let bad = revoke_ix(stranger.pubkey());
    assert!(send(&mut env.svm, &[bad], &stranger, &[&stranger]).is_err());

    let owner = env.owner.insecure_clone();
    let ix = revoke_ix(owner.pubkey());
    send(&mut env.svm, &[ix], &owner, &[&owner]).unwrap();
    assert!(vault_state(&env).revoked);
    assert_eq!(balance(&env.svm, &env.vault_token), 0);
    assert_eq!(balance(&env.svm, &env.owner_token), 100_000 - 5_940);
    expect_err(pay(&mut env, g, "ord_afterrevoke0001", 100), VaultError::Revoked);
}

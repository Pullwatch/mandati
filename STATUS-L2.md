# STATUS-L2

## Done
- programs/mandate_vault v0 (Anchor 1.1.2): create_vault / pay / revoke. On-chain: budget, expiry, allowed merchant wallets, approver co-sign above threshold, one receipt per order (no double pay), owner revoke + refund. Builds with 0 warnings; 12 LiteSVM tests green (`cd programs/mandate_vault && anchor build && cargo test`), incl. hijacked agent paying an unlisted wallet, overspending in small steps, skipping approval, fake approver, impostor agent key, double pay, expiry, revoke.
- Program id 7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp (keypair in ~/mandati-keys, not in git).

## Next
- scripts/solana: create DEVGEL mint (2 decimals), fund owner, merchant token accounts, deploy to devnet.
- services/solana-adapter (:4300): POST /vaults, POST /payments, GET /vaults/:id, revoke (per docs/API.md), using the IDL.

## Blocked
- Devnet deploy: deployer A6rD19a8dTXcXtDaHRmJFPxxkfB5RKf4YYU1dBiKERUv has 0 SOL (CLI airdrop rate-limited). A ~240 KB program needs roughly 2-4 SOL of rent (more if the deploy reserves room for upgrades): fund via https://faucet.solana.com.

## Needed from the other side
- Nothing yet.

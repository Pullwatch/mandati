# STATUS-L2

## Done
- programs/mandate_vault v0 (Anchor 1.1.2): create_vault / pay / revoke. On-chain: budget, expiry, allowed merchant wallets, approver co-sign above threshold, one receipt per order (no double pay), owner revoke + refund. Builds with 0 warnings; 12 LiteSVM tests green (`cd programs/mandate_vault && anchor build && cargo test`), incl. hijacked agent paying an unlisted wallet, overspending in small steps, skipping approval, fake approver, impostor agent key, double pay, expiry, revoke.
- Program id 7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp (keypair in ~/mandati-keys, not in git).
- DEVNET (real): mandate_vault deployed (SBPFv3, 289,344 bytes, slot 529720971, upgrade authority = deployer A6rD19a8...). DEVGEL mint 9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK (2 decimals), owner + 3 shop token accounts, 100,000 DEVGEL for the owner (simulated Nino). Public addresses in scripts/solana/devnet.json.
- scripts/solana/setup-devnet.sh: re-runnable; creates only what is missing; `--dry-run`. Deploy uses SOLANA_BIN (default ~/.local/share/solana/cli-4.3.0/solana-release/bin/solana), closes leftover buffers first; other steps use the PATH `solana`. Existence checks retry (public RPC flakes).

## Next
- services/solana-adapter (:4300): POST /vaults, POST /payments, GET /vaults/:id, revoke (per docs/API.md), using the IDL.

## Blocked
- Nothing. (Deployer has ~4.24 devnet SOL left.)

## Needed from the other side
- .env (each machine): MANDATE_VAULT_PROGRAM_ID=7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp  DEVGEL_MINT=9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK

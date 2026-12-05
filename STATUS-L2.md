# STATUS-L2

## Done
- programs/mandate_vault v0 (Anchor 1.1.2): create_vault / pay / revoke. On-chain: budget, expiry, allowed merchant wallets, approver co-sign above threshold, one receipt per order (no double pay), owner revoke + refund. Builds with 0 warnings; 12 LiteSVM tests green (`cd programs/mandate_vault && anchor build && cargo test`), incl. hijacked agent paying an unlisted wallet, overspending in small steps, skipping approval, fake approver, impostor agent key, double pay, expiry, revoke.
- Program id 7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp (keypair in ~/mandati-keys, not in git).
- DEVNET (real): mandate_vault deployed (SBPFv3, 289,344 bytes, slot 529720971, upgrade authority = deployer A6rD19a8...). DEVGEL mint 9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK (2 decimals), owner + 3 shop token accounts, 100,000 DEVGEL for the owner (simulated Nino). Public addresses in scripts/solana/devnet.json.
- scripts/solana/setup-devnet.sh: re-runnable; creates only what is missing; `--dry-run`. Deploy uses SOLANA_BIN (default ~/.local/share/solana/cli-4.3.0/solana-release/bin/solana), closes leftover buffers first; other steps use the PATH `solana`. Existence checks retry (public RPC flakes).

- services/solana-adapter v0 (:4300), REAL devnet: POST /vaults, GET /vaults/:mandateId, POST /payments, POST /vaults/:mandateId/revoke per docs/API.md. No Solana JS dependency (node:crypto Ed25519, own base58/PDA/legacy tx/JSON-RPC). Reads the signed mandate from the Gateway and verifies it (hash, budget, expiry must match); threshold + merchants come from the mandate (no merchant list = known shops in allowed categories, so kutaisi-market is never in a vault). Approver co-signs only if Gateway shows an approved approval matching order/merchant/amount; otherwise the tx goes without it and the program refuses. Retried orders return the original signature (receipt PDA). Without keys it starts "unconfigured" (503 + /health lists what is missing), so `pnpm dev` works on koiafk's machine. 20 tests green.
- Live devnet run (gateway + approver-bot mock + adapter): vault 9EYm2MDCRe2XrpoLa8wmnuE86U4RFUqzhqkEC6Q7gZ67 (250 GEL, step-up 80) -> grocery 59.40 captured -> pharmacy 94.30 approved + co-signed, captured -> direct adapter calls refused on-chain: kutaisi-market MerchantNotAllowed, 90 GEL unapproved ApprovalRequired, 100 GEL BudgetExceeded -> revoke refunded 96.30 -> pay after revoke Revoked. Shop balances on-chain 94.3 / 59.4 / 0; Gateway audit chain intact.

## Next
- Gateway (L1): POST /mandates/:id/revoke should also call solana-adapter POST /vaults/:id/revoke (today only the adapter endpoint revokes on-chain).
- Redteam hook for K1: "Gateway-off bypass" = call :4300/payments directly; expected 422 VAULT_REJECTED (ApprovalRequired / MerchantNotAllowed / BudgetExceeded).
- Web control panel: show vault + explorer links from GET /vaults/:mandateId.

## Blocked
- Nothing. (Deployer has ~4.24 devnet SOL left.)

## Needed from the other side
- Human (shared files): docs/API.md Solana section: program is deployed; merchant wallets come from scripts/solana/devnet.json (not MERCHANT_KEYS_DIR); co-sign rule above; extra response fields (explorer, merchants, approved, replayed, existing). .env.example: optional OWNER_KEYPAIR_PATH, APPROVER_KEYPAIR_PATH, MANDATI_KEYS (default ~/mandati-keys), SOLANA_DEVNET_CONFIG. pnpm-lock.yaml changed only for solana-adapter's workspace deps (hono, @hono/node-server, zod, @mandati/shared; nothing new to the repo).
- .env (each machine): MANDATE_VAULT_PROGRAM_ID=7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp  DEVGEL_MINT=9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK

# Payment path audit (2026-12-06)

Read from source only. `lib.rs` / `state.rs` = `programs/mandate_vault/programs/mandate_vault/src/`. Nothing was run against devnet, and it was not checked that the deployed binary matches this source.

**Update, same day:** findings 2 (splitting) and 3 (vault taken first) below, and "`POST /vaults` creates a vault for a revoked mandate", were later **CONFIRMED on devnet** with a second set of keys and a test mint. Evidence: STATUS-L2.md, "devnet verified with koiafk's own keys".

## How a `pay` transaction is built and signed

1. `POST /payments` (`src/app.ts:279`) validates the body, loads the Gateway's mandate and verifies its signature (`src/app.ts:86`), then reads the vault.
2. If the receipt PDA already exists, the original signature is returned and nothing is signed (`src/app.ts:294`).
3. The Gateway order is fetched; if it exists and differs from the request, the adapter refuses (`src/app.ts:305`).
4. Above the vault threshold the approver is added only with a matching approved approval (`src/app.ts:268`, `:314`).
5. `payIx` (`src/vault.ts:97`) + `compileMessage` (`src/solana.ts:148`) produce an unsigned legacy message, agent as fee payer (`src/app.ts:321`).
6. `signCheckedPay` (`src/guard.ts:280`): byte checks (`:139`), vault and token account checks on current state (`:224`, `:248`), `simulateTransaction` and balance deltas (`:248`), and only then `signTransaction` (`:290`).
7. `sendSigned` sends the same bytes with preflight and waits for `confirmed` (`src/app.ts:351`).

`POST /vaults` and `/revoke` are signed by the owner key through `sendAndConfirm`, without this guard.

## What the program enforces in `pay`

| Rule | Where | What exactly |
|---|---|---|
| Agent | `lib.rs:206-213` | `agent` signs and must equal `vault.agent` (`has_one`) |
| Vault / source | `lib.rs:210-219` | vault is the PDA `["vault", mandate_hash]`; source is its associated token account |
| Mint | `lib.rs:214`, `:218-221` | `has_one = mint`; source and destination hold that mint |
| Revocation | `lib.rs:89` | refused if `revoked` |
| Expiry | `lib.rs:90` | `now < expires_at` (cluster clock) |
| Amount, order id | `lib.rs:91-92` | amount > 0; order id 1-32 bytes |
| Merchant allowlist | `lib.rs:93-94` | the destination token account's **owner** is in `vault.merchants` (any of that wallet's accounts) |
| Remaining allowance | `lib.rs:95-96`, `:125` | `spent + amount <= budget` |
| Approver co-signature | `lib.rs:97-104` | an approver, if passed, must sign and equal `vault.approver`; required when `amount > step_up_above` |
| Receipt replay | `lib.rs:223-230` | `init` of PDA `["receipt", vault, order_id]`: one payment per order id per vault |

`revoke`: only `vault.owner` signs (`lib.rs:237`, `:240`); refunds the vault balance and sets `revoked` (`lib.rs:148-171`).
`create_vault`: parameter checks and deposit of exactly `budget` (`lib.rs:36-57`).

## Not enforced on-chain (findings, reported only; program unchanged)

1. **No per-payment maximum.** The mandate's `maxPerPaymentTetri` (`packages/shared/src/schemas.ts:35`) has no field in `Vault` (`state.rs:14-37`). Only the Gateway applies it; the adapter does not.
2. **The threshold is per transaction.** An agent key alone can pay an allowed shop several times at or under `step_up_above`, with new order ids, until the budget is gone (shown by the test at `tests/vault.rs:276-287`).
3. **Vault address can be taken first.** The PDA is seeded by `mandate_hash` only (`lib.rs:184`) and `create_vault` accepts any signer as owner with any agent, approver, threshold and merchants. Someone who learns the hash early can block the real vault. The adapter now refuses to **pay** from a vault that differs from the signed mandate; `POST /vaults` still answers `existing: true` for it.
4. The program never sees the mandate signature or the order: it does not know whether an order id or amount is real.
5. The program is upgradeable; the upgrade authority is the deployer key, which is also the demo owner (STATUS-L2). Whoever holds it can change every rule above.

## Key custody

The adapter process loads the owner, agent **and approver** keys (`src/config.ts:71-73`). The on-chain approval rule protects against a stolen agent key, **not** against a compromised adapter or its machine.

## Status after the audit fixes (branch audit-fixes, 2026-12-06)

Gateway and adapter changes only. The program was **not modified or redeployed**. Tested against mock chains and the real Gateway in-process; **nothing below was re-run on devnet**. File:line references above describe the code before these changes.

| Finding (confirmed on devnet) | Status | What changed | What remains |
|---|---|---|---|
| 2: split payments avoid the approval threshold | **Fixed in the Gateway** | R-CUMULATIVE: allowed money in a rolling 24h window plus the new payment above the threshold is `STEP_UP CUMULATIVE_STEP_UP_THRESHOLD` | **Open on-chain and in the adapter:** `POST /payments` with an order id the Gateway does not know (the "plus 40 direct" step of the devnet run), or a direct agent-key transaction, is still limited per transaction only. The adapter also does not require a known order to be approved |
| `POST /vaults` funds a vault for a revoked mandate, which can then be paid from | **Fixed in the adapter** | Vault creation and payments ask the Gateway for status and revocation first and fail closed; a revoke landing during creation closes the new vault | Anyone holding the keys can skip the adapter. Vaults left open before this change are not swept. If the Gateway is unreachable right after a creation, closing it relies on the Gateway's revocation retries |
| 3: the vault address can be taken first | **Detected and reported, not prevented** | `409 VAULT_ADDRESS_TAKEN` from `POST /vaults` and `GET /vaults`; the Gateway writes it to the audit chain, returns `railErrors` and blocks solana payments of that mandate (R-VAULT) | **Without a program change the real owner can never create the vault at that address.** The mandate cannot use Solana; the person has to sign a new one, and someone who learns the new hash first can do it again |

Not changed: no per-payment maximum on-chain or in the adapter (finding 1), findings 4 and 5, key custody.

### Follow-up for Luka (program change, not done)

1. Seed the vault with the owner as well: `["vault", owner, mandate_hash]`. `owner` signs `create_vault`, so a stranger can then only create vaults under their own key. The adapter's address derivation, pay guard and tests must change with it.
2. Seeding alone does not cover the vault's token account: anyone can create the associated token account of any address, and `vault_token` uses `init`, so creation would still fail. Use `init_if_needed` there (mint and authority stay constrained). Found by reading `lib.rs`; not tried on a chain.
3. For splitting: a cumulative unapproved-spend counter in `Vault`, and a per-payment maximum.

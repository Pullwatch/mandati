# Mandati: security model

A hackathon prototype. Do not use it with real money. Traced against `main` at `975158a` on 2026-12-06 by reading source; this is not an external audit. The summary with line numbers is in the [README](../README.md#security-model); the payment-path audit is [services/solana-adapter/AUDIT.md](../services/solana-adapter/AUDIT.md) (its `config.ts` line numbers have since moved to 84-86).

## What each compromise gets an attacker

| Compromised | Still holds | Lost |
|---|---|---|
| The agent, or the shop text steering it | Gateway rules; bank cap; on-chain budget, expiry, shop list, co-signature, single payment per order | Payments inside the rules, including repeated ones under the threshold up to the budget |
| Gateway bypassed (rails called directly) | On-chain rules; bank cap and expiry | Per-payment maximum, categories, price check, revocation not yet applied to a rail; both rails separately up to the budget; at the bank, any shop and no threshold |
| Gateway taken over | On-chain budget, expiry, shop list of existing vaults | The approval threshold, because the adapter co-signs on the Gateway's word |
| Agent private key alone | On-chain rules | Splitting up to the budget among allowed shops |
| Adapter process or its machine | Nothing that we can promise | It holds owner, agent and approver keys |
| Upgrade authority key | Nothing | The program itself can be replaced |
| Gateway database | On-chain state | The audit log can be rewritten or truncated |

An independent on-chain boundary against our own host would need the owner key in the user's wallet, the approver key on a separate machine, and a program whose upgrade authority is removed or held elsewhere. None of that is done.

## Where each boundary lives

**On-chain** (`lib.rs`): agent key and vault accounts (206-221), revoked (89), expiry (90), shop list (93-94), budget (95-96), approver co-signature (97-104), receipt per order id (223-230), owner-only revoke with refund (148-171, 235-244).

**Adapter, before signing** (`guard.ts`): only one `pay` instruction plus bounded compute-budget instructions; exact order id, amount, accounts and signers; vault fields equal to the signed mandate; a simulation that moves exactly the amount; a payment differing from an existing Gateway order is refused (`app.ts`, `ORDER_MISMATCH`). Simulation and state reads trust the RPC node. **UNVERIFIED** against real devnet.

**Gateway** (`rules.ts`): signature, status, expiry, rail, category, shop, per-payment maximum, budget, price, threshold.

**Agent**: quarantined extractor; the planner sees typed offers only; no signing keys; asks for payments only. This describes the code. Nothing enforces it, because the services do not authenticate callers.

**Bank simulator** (mock): per-mandate cap and expiry.

## Findings and open issues

| # | Issue | Consequence | Source |
|---|---|---|---|
| 1 | No per-payment maximum on-chain or in the adapter | A direct payment can exceed `maxPerPaymentTetri` | AUDIT.md 1; `state.rs:14-37` |
| 2 | Threshold is per transaction | Budget can be drained in sub-threshold steps without approval | AUDIT.md 2; `tests/vault.rs:276-287` |
| 3 | `POST /vaults` ignores mandate status | A funded vault can be created for a revoked mandate, then paid from until revoked on-chain. A revocation already confirmed as `no_vault` does not look again | STATUS-L1; `services/solana-adapter/src/app.ts:86-97`, `:138-185` |
| 4 | Vault PDA seeded by mandate hash only | Someone who learns the hash can create it first and block the real vault | AUDIT.md 3; `lib.rs:184` |
| 5 | One process holds all three keys | Compromise of the adapter defeats the approval rule | AUDIT.md; `config.ts:84-86` |
| 6 | Upgradeable program, deployer is upgrade authority and demo owner | One key controls rules and funds | AUDIT.md 5; authority read from devnet 2026-12-06 |
| 7 | Unknown order ids are paid if the program allows | Gateway order state is not required | AUDIT.md, STATUS-L2 |
| 8 | No caller authentication | See below | STATUS-L1, STATUS-K1 |
| 9 | Both rails get the full budget | Up to twice the budget with the Gateway bypassed | `services/gateway/src/rails.ts:53-68` |
| 10 | Simulator cannot withdraw a cap | Direct holds under it are accepted after revocation, released on a later pass | API.md, revocation |
| 11 | Cap and vault registration is best effort | A mandate can exist without a bank cap or vault | `services/gateway/src/rails.ts:53-68` |
| 12 | Categories and names come from the cart | A caller can mislabel an item; the price check compares prices only | `services/gateway/src/rules.ts` |
| 13 | Audit log local and unsigned | Database control allows rewriting history | by design of this version |
| 14 | Injection detection is pattern matching | New phrasings may pass | `services/agent/src/detect.ts` |

## Authentication

| Surface | Protection |
|---|---|
| `POST /approvals/:id/decide` | optional `APPROVER_TOKEN` (`x-approver-token`; 401 without, 403 wrong) |
| approver-bot `/dev/press` (mock mode only) | the same token, if set |
| Telegram buttons | only presses from `TELEGRAM_CHAT_ID` (**UNVERIFIED** with a real bot) |
| tbc-adapter | binds 127.0.0.1, local host names only except `/callback` and `/health`, JSON content type required |
| tbc-adapter `/callback` | none; the body is not trusted, the bank is asked for the status |
| Everything else: Gateway mandates, revoke, rail events, reads; bank; solana-adapter; approver `/notify`; agent; web routes | **none** |

The default bind address, 127.0.0.1, is what limits exposure. Any local process can still call everything. With `APPROVER_TOKEN` set, the web server still approves approvals of its own Attack Lab and compare mandates for anyone who can reach port 3000, because it holds the token.

## Secrets

Secrets belong in `.env`, which is not committed. Devnet private keys live outside the repository. `pnpm dev` redacts known secret values from service output. In `tbc` mode the base URL is fixed to `https://api.tbcbank.ge` and credentials are not logged.

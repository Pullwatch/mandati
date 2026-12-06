# Mandati: security model

A hackathon prototype. Do not use it with real money. Traced against `main` at `d1b759a` on 2026-12-06 by reading source (the security sections were read at `9a75c87`; the later change, PR #21, touches the web app only); this is not an external audit. The three audit findings were reproduced on devnet at `975158a` with koiafk's own keys and a test mint (not DEVGEL); the fixes were then re-run on devnet (42 records, 39 PASS, 0 FAIL, 3 OBSERVED; test mint, mock bank and shops): see [STATUS-L2.md, section "2026-12-06 post-audit devnet re-run (main 9a75c87 + devnet-flow.ts update)"](STATUS-L2.md). Narrative: [README](../README.md#audit-findings-and-what-we-did). The summary with line numbers is in the [README](../README.md#security-model); the payment-path audit is [services/solana-adapter/AUDIT.md](../services/solana-adapter/AUDIT.md) (its `config.ts` line numbers have since moved to 84-86).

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

**Adapter, before signing** (`guard.ts`, exercised on real devnet on 2026-12-06 with own keys, see the README): only one `pay` instruction plus bounded compute-budget instructions; exact order id, amount, accounts and signers; vault fields equal to the signed mandate; a simulation that moves exactly the amount; a payment differing from an existing Gateway order is refused (`app.ts`, `ORDER_MISMATCH`). Simulation and state reads trust the RPC node. Vault creation and payments also ask the Gateway whether the mandate is live and fail closed (`MANDATE_REVOKED`, `MANDATE_EXPIRED`, `GATEWAY_UNREACHABLE`; added in `9a75c87`; `409 MANDATE_REVOKED` and `502 GATEWAY_UNREACHABLE` observed on devnet in the post-audit re-run).

**Gateway** (`rules.ts`): signature, status, expiry, rail, category, shop, per-payment maximum, budget, price, threshold, and the cumulative threshold (R-CUMULATIVE, 24 h window, orders known to the Gateway only).

**Agent**: quarantined extractor; the planner sees typed offers only; no signing keys; asks for payments only. This describes the code. Nothing enforces it, because the services do not authenticate callers.

**Bank simulator** (mock): per-mandate cap and expiry.

## Findings and open issues

| # | Issue | Consequence | Source |
|---|---|---|---|
| 1 | No per-payment maximum on-chain or in the adapter | A direct payment can exceed `maxPerPaymentTetri` | AUDIT.md 1; `state.rs:14-37` |
| 2 | Threshold is per transaction on-chain | Through the Gateway, R-CUMULATIVE now asks for approval once the 24 h total passes the threshold. A direct adapter call with an unknown order id, or an agent-key transaction, still drains the budget in sub-threshold steps. **Partly fixed**; the Gateway part was confirmed on devnet (part 2 returned `STEP_UP CUMULATIVE_STEP_UP_THRESHOLD`), the direct call is KNOWN OPEN (4000 tetri still paid) | AUDIT.md 2; `tests/vault.rs:276-287` |
| 3 | `POST /vaults` ignored mandate status (**fixed**: fail closed, `409 MANDATE_REVOKED`) | Was: a funded vault for a revoked mandate, paid from until revoked by hand (reproduced twice on devnet). Remains: anyone with the keys can skip the adapter; vaults opened before the fix are not swept | STATUS-L2 2026-12-06 |
| 4 | Vault PDA seeded by mandate hash only | Someone who learns the hash can create it first and block the real vault (reproduced on devnet). Now detected (`409 VAULT_ADDRESS_TAKEN`, Gateway R-VAULT), **not prevented**; the real fix is a program change we did not make | AUDIT.md 3; `lib.rs:184` |
| 5 | One process holds all three keys | Compromise of the adapter defeats the approval rule | AUDIT.md; `config.ts:84-86` |
| 6 | Upgradeable program, deployer is upgrade authority and demo owner | One key controls rules and funds | AUDIT.md 5; authority read from devnet 2026-12-06 |
| 7 | Direct adapter calls with an order the Gateway did not authorize (**fixed** in the adapter, branch `k1-adapter-hardening`; unit and in-process tests only, not yet re-run on devnet) | The Solana adapter pays only orders the Gateway itself authorized (ALLOW, or STEP_UP with an approved approval) for the same mandate, merchant, amount and rail, and refuses everything else, including when the Gateway can't be reached; someone holding the agent key can still call the program directly, where only the on-chain limits (budget, shop list, expiry, per-transaction approval threshold) apply. A Gateway that is taken over can still mark orders authorized and approvals approved, and the adapter then pays and co-signs them | AUDIT.md, STATUS-L2; `services/solana-adapter/src/app.ts` (`gatewayVerdict`, `SIGN_REFUSED` `ORDER_UNKNOWN`) |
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
| Web proxy to the mock shops (`shop-pharmacy`, `shop-grocery`, `shop-market`, added in PR #21) | allow-listed to `GET` of `catalog` only (`apps/web/lib/proxy.ts`); the web app still cannot authorize, approve or post a rail event |

The default bind address, 127.0.0.1, is what limits exposure. Any local process can still call everything. With `APPROVER_TOKEN` set, the web server still approves approvals of its own Attack Lab and compare mandates for anyone who can reach port 3000, because it holds the token.

## Secrets

Secrets belong in `.env`, which is not committed. Devnet private keys live outside the repository. `pnpm dev` redacts known secret values from service output. In `tbc` mode the base URL is fixed to `https://api.tbcbank.ge` and credentials are not logged.

## Audit findings: status

| Finding | Reproduced on devnet | Status at `9a75c87` |
|---|---|---|
| Split payments avoid the approval threshold | Yes, 2026-12-06, `975158a` | Fixed in the Gateway (R-CUMULATIVE, `CUMULATIVE_STEP_UP_THRESHOLD`, 24 h window). Direct adapter calls with an unknown order id are still unchecked |
| Adapter pays for a revoked mandate | Yes, twice | Fixed in the adapter, fail closed (`409 MANDATE_REVOKED`). Re-run on devnet: both cases refused, no vault created; Gateway down gave `502 GATEWAY_UNREACHABLE` |
| Vault address squatting | Yes | Detection only (`409 VAULT_ADDRESS_TAKEN`, R-VAULT blocks Solana payments). Needs a program change, not made |
| No on-chain per-payment maximum | n/a | Open |

The program was not modified or redeployed. Transaction links and the plain-language account are in the [README](../README.md#audit-findings-and-what-we-did). Post-audit devnet re-run: [STATUS-L2.md, section "2026-12-06 post-audit devnet re-run (main 9a75c87 + devnet-flow.ts update)"](STATUS-L2.md); the 3 OBSERVED records are facts (squatting works at program level, `AccountAlreadyExists` for the real owner, and the KNOWN OPEN direct adapter call that paid 4000 tetri).

The test mint used for the devnet runs is koiafk's own, not DEVGEL; the bank and shops are mock; mandates were signed with the public dev fixture key.

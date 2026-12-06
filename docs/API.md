# Mandati API contracts

Shared file: changes need both humans to agree and a line in `docs/DECISIONS.md`.
Types are the Zod schemas in `packages/shared/src/schemas.ts` (`import { Cart, Decision, ... } from "@mandati/shared"`).
Example bodies are in `packages/shared/fixtures/*.json` and are checked by `pnpm test`.

## Conventions

- JSON over HTTP on localhost. Ports: web 3000, gateway 4000, tbc-sim 4100, tbc-adapter 4150, solana-adapter 4300, agent 4500, approver-bot 4600, shops 5001-5003.
- Money is integer **tetri** (`...Tetri` fields, 1 GEL = 100). Use `gelToTetri` / `tetriToGel` / `formatGel`; never floats.
- IDs: `mnd_` mandate, `ord_` order, `cart_` cart, `apr_` approval (`newId("ord")`). Timestamps: ISO 8601 with `Z`.
- Every request body is parsed with its schema; invalid input returns `400`.
- Errors always use `ApiError`: `{ "error": { "code": "CART_INVALID", "message": "...", "details": {} } }`.
  Status codes: 400 invalid input, 401/403 bad service token or signature, 404 unknown id, 409 state conflict or idempotency clash, 502 upstream rail failed.
- Every service exposes `GET /health` returning `{ "ok": true, "service": "<name>", "mode": "real" | "mock" }`.
- A Gateway decision of `BLOCK` is a normal **200** response, not an error.

### Signing and hashing

- Mandate signature: Ed25519 over `"mandati:intent-mandate:v1\n" + canonicalJson(mandate)` (keys sorted, no whitespace). Public key and signature are base64. Use `signMandate` / `verifySignedMandate`.
- `mandateHash(mandate)` = sha256 hex of those same bytes. The audit log and the Solana vault reference this hash.
- Audit entry hash: sha256 hex of `"mandati:audit:v1\n" + canonicalJson({seq, at, type, mandateId, refId, payload, prevHash})`; the first entry has `prevHash` = 64 zeros. Use `appendAudit` / `verifyAuditChain`.

---

## Gateway: `:4000` (L1)

Fixed rules, no AI. Only the Gateway writes the audit log.

| Method | Path | Body | Returns | Caller |
|---|---|---|---|---|
| POST | `/mandates` | `SignedMandate` | `201 { mandateId, mandateHash, status: "active" }` | web |
| GET | `/mandates/:mandateId` | | `{ signed: SignedMandate, status: "active"\|"revoked"\|"expired", spentTetri, heldTetri, remainingBudgetTetri }` | web, agent |
| POST | `/mandates/:mandateId/revoke` | `{}` | `{ mandateId, status: "revoked" }` | web |
| GET | `/mandates/:mandateId/revocation` | | revocation progress per rail (below) | web, scripts |
| POST | `/payments/authorize` | `PaymentRequest` | `Decision` | agent |
| GET | `/orders/:orderId` | | `Order` | agent, web |
| GET | `/orders?mandateId=mnd_...` | | `Order[]` | web |
| GET | `/approvals/:approvalId` | | `Approval` | approver-bot, web |
| POST | `/approvals/:approvalId/decide` | `ApprovalDecision` | `{ approval: Approval, order: Order }` | approver-bot |
| POST | `/rail-events` | `RailEvent` (below) | `{ order: Order }` | K1 callback relay, solana-adapter |
| GET | `/audit?mandateId=mnd_...` | | `AuditEntry[]` (in `seq` order) | web |
| GET | `/audit/verify?mandateId=mnd_...` | | `{ ok: true } \| { ok: false, seq, reason }` | web, judges |

If the adapter answers `VAULT_ADDRESS_TAKEN` while the vault is being created, the mandate is still registered (`201`), the response additionally carries `railErrors: [{ rail: "solana", code: "VAULT_ADDRESS_TAKEN", message, messageKa }]`, a `rail.failed` audit entry (`refId` = mandateId, `payload.code`) is written, and every solana payment of that mandate is a `BLOCK`. A revocation counts such a vault as `no_vault`, confirmed at once.

`POST /mandates` rejects (`403`, `MANDATE_SIGNATURE_INVALID`) unless `verifySignedMandate` passes, and records a `mandate.registered` audit entry holding `mandateHash`.

### Revocation

`POST /mandates/:mandateId/revoke` stops new payments at once (it first waits for a payment of that mandate that is in flight), then clears the rails: every held, uncaptured bank hold is released (`GET /holds?mandateId=` then `POST /holds/:id/release`, simulator calls) and the Solana vault is revoked. Failures are retried with backoff (1s up to 60s), progress is stored, and unconfirmed revocations resume when the Gateway starts. A pending approval stays pending; approving it later is blocked with `MANDATE_REVOKED`.

`GET /mandates/:mandateId/revocation`:

```
{ mandateId, status: "not_revoked" | "pending" | "confirmed",     // confirmed only when every rail of the mandate confirmed
  requestedAt, confirmedAt, attempts, nextAttemptAt, pendingApprovals,
  rails: {
    tbc:    null | { confirmed, checkedAt, lastError, capClosed: false,
                     holds: [{ holdId, orderId, amountTetri, capturedTetri, state: "held"|"captured"|"released"|"refunded" }] },
    solana: null | { confirmed, state: "pending"|"revoked"|"no_vault", signature, lastError } } }
```

`capClosed` is always false: the simulator cannot withdraw a cap, so a direct hold under it is still accepted until the mandate expires; reading this endpoint releases such a hold. `no_vault` counts as confirmed only once the mandate is older than 3 minutes (a vault creation may still be in flight).

### `POST /payments/authorize`

Request: `PaymentRequest` (`fixtures/payment-request.grocery.json`). The same `idempotencyKey` with the same body returns the first `Decision`; with a different body it returns `409 DUPLICATE_REQUEST`.

The rules run in this order. If R-MANDATE fails, evaluation stops there. Otherwise every failing BLOCK rule is reported together; STEP_UP rules only run when nothing blocks, and their reasons accumulate:

| Rule | Reason code | Result |
|---|---|---|
| R-MANDATE | `MANDATE_NOT_FOUND`, `MANDATE_SIGNATURE_INVALID`, `MANDATE_REVOKED`, `MANDATE_EXPIRED` | BLOCK |
| R-CART | `CART_INVALID` (schema, `cart.mandateId` != `mandateId`), `CURRENCY_MISMATCH` | BLOCK |
| R-RAIL | `RAIL_NOT_ALLOWED` | BLOCK |
| R-VAULT | `VAULT_ADDRESS_TAKEN` (rail `solana`, and a stranger holds the mandate's vault address) | BLOCK |
| R-CATEGORY | `CATEGORY_NOT_ALLOWED` (any item) | BLOCK |
| R-MERCHANT | `MERCHANT_NOT_ALLOWED` (not in `allowedMerchants`, or unknown shop) | BLOCK |
| R-PER-PAYMENT | `PER_PAYMENT_LIMIT_EXCEEDED` | BLOCK |
| R-BUDGET | `BUDGET_EXCEEDED` (amount > budget - spent - held) | BLOCK |
| R-PRICE | `PRICE_CHANGED` (the Gateway's own merchant quote differs from `cart`, or from `plannedTotalTetri`) | STEP_UP |
| R-STEPUP | `ABOVE_STEP_UP_THRESHOLD` (amount > `stepUpAboveTetri`) | STEP_UP |
| R-CUMULATIVE | `CUMULATIVE_STEP_UP_THRESHOLD` (amount alone is within `stepUpAboveTetri`, but amount + money allowed in the rolling window is above it) | STEP_UP |

R-CUMULATIVE counts this mandate's orders in `authorized`, `held` or `captured` (with or without a past approval, each once) created in the last 24 hours (`STEP_UP_WINDOW_HOURS` on the Gateway). Pending, blocked, denied, failed, released and refunded orders do not count; an idempotent replay creates no order. So once the total passes the threshold, every further payment in the window asks.

Effects:
- **ALLOW**: the order is created with status `authorized`. The Gateway then asks the rail to hold or pay (TBC `POST /holds`, Solana `POST /payments`) and moves the order to `held`, or to `captured` on Solana.
- **STEP_UP**: the order is `pending_approval`, an `Approval` is created, and the Gateway calls approver-bot `POST /notify`. The agent polls `GET /orders/:orderId`.
- **BLOCK**: the order is `blocked`. No rail call is made.

`remainingBudgetTetri` is the budget left after this decision: ALLOW and STEP_UP reserve `amountTetri` (pending approvals hold budget), BLOCK does not.

Every decision writes a `payment.decided` audit entry. Examples: `fixtures/decision.{allow,step-up,block}.json`.

### `POST /approvals/:approvalId/decide`

With `APPROVER_TOKEN` set on the Gateway, this call needs the header `x-approver-token` (missing: `401 APPROVER_TOKEN_REQUIRED`; different: `403 APPROVER_TOKEN_INVALID`). Without it the endpoint is open. approver-bot sends the header, and its mock `/dev/press` then requires it too (`401`).

If approved, the Gateway re-runs every BLOCK rule. If they still pass, it proceeds as for ALLOW. If denied, or if `expiresAt` has passed, the order becomes `blocked` with reason `APPROVAL_DENIED` / `APPROVAL_EXPIRED`. A second decide returns `409`.

### `RailEvent` (Gateway-local schema; to be moved to shared once K1 confirms)

```json
{ "orderId": "ord_...", "rail": "tbc", "event": "held" | "captured" | "released" | "refunded" | "failed",
  "railRef": "hold_... or tx signature", "amountTetri": 6140, "at": "2026-12-05T09:40:00.000Z", "detail": "optional" }
```

---

## TBC simulator: `:4100` (K1, draft; owner to confirm)

This is lock #1: the bank enforces a per-mandate cap even if the Gateway is bypassed.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/caps` | `{ mandateId, capTetri, expiresAt }` | `201 { mandateId, capTetri, usedTetri: 0 }` |
| POST | `/holds` | `{ orderId, mandateId, merchantId, amountTetri, idempotencyKey }` | `201 { holdId, status: "held" }`, or `402 { error: { code: "CAP_EXCEEDED" } }` |
| POST | `/holds/:holdId/capture` | `{ amountTetri }` (≤ held amount) | `{ holdId, status: "captured" }` |
| POST | `/holds/:holdId/release` | `{}` | `{ holdId, status: "released" }` |
| POST | `/refunds` | `{ holdId, amountTetri, reason }` | `{ refundId, status: "refunded" }` |
| GET | `/holds/:holdId` | | `{ holdId, orderId, mandateId, amountTetri, status }` |

The Gateway calls `/caps` when a mandate is registered and `/holds` on ALLOW. The callback relay sends state changes of these direct holds to Gateway `POST /rail-events`.

Also: `GET /holds?mandateId=` (optional filter) lists holds with `capturedTetri`, `refundedTetri` and `payId` (**simulator only**, used by the reconciler). Every simulator response carries the header `X-Mandati-Mode: mock`; the routes below also carry `sim: { mock: true, notice }` in the body.

### TBC Checkout-shaped routes (simulator, **MOCK**)

Shaped after the public TBC Checkout docs. Money here is **GEL decimals** (max 2 places); inside it is tetri. Mock credentials: `apikey: sim-apikey`, `client_id=sim-client`, `client_secret=sim-secret`.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/v1/tpay/access-token` | form-urlencoded `client_id`, `client_secret`; header `apikey` | `{ access_token, token_type: "Bearer", expires_in: 86400 }` |
| POST | `/v1/tpay/payments` | `{ amount: { currency: "GEL", total, subTotal?, tax?, shipping? }, preAuth: true, returnurl, callbackUrl?, methods?, extra?, extra2?, merchantPaymentId?, expirationMinutes? }` | `{ payId, status: "Created", amount, links: [{ uri, method, rel: "approval_url" }] }` |
| GET | `/v1/tpay/payments/:payId` | | `{ payId, status, resultCode?, amount, confirmedAmount, returnedAmount, links }` |
| POST | `/v1/tpay/payments/:payId/completion` | `{ amount? }` | payment. Partial allowed, remainder released, within 30 days |
| POST | `/v1/tpay/payments/:payId/cancel` | `{ amount? }` | payment. Uncompleted preAuth: full amount only (`400 PARTIAL_CANCEL_NOT_ALLOWED`). Completed: refunds |
| POST | `/v1/tpay/payments/:payId/refund` | `{ amount }` | payment. Partial allowed. Simulator alias: the public TBC docs refund through `/cancel` |
| GET, POST | `/sim/payments/:payId/approve` | `{ cardNumber? }` | **simulator only**: the customer paying on the bank page |

All `/v1/tpay/payments` routes need the `apikey` header and `Authorization: Bearer`.

- Statuses: `Created, Processing, Succeeded, Failed, Expired, WaitingConfirm, CancelPaymentProcessing, PaymentCompletionProcessing, Returned, PartialReturned`. The simulator is synchronous and never emits the three `...Processing` ones.
- preAuth maps onto a hold: `WaitingConfirm` = held, completion = capture, cancel = release (`Returned`).
- `extra` must hold the mandateId, otherwise approval is declined (no cap to pay under). `merchantPaymentId` = orderId, `extra2` = merchantId.
- Callback: `POST callbackUrl { "PaymentId" }` on approve, decline, completion, cancel, refund and expiry (expiry is noticed on the next read). Non-200 is retried after 2s, 60s, 300s, kept in memory. The receiver GETs the payment. The simulator only calls loopback URLs. These holds report by callback, not through `/rail-events`.

Decline triggers, applied at approval (a test card wins over the amount):

| resultCode | test card | amount ends in |
|---|---|---|
| `approved` | `4000000000000000` | anything else |
| `decline_general` | `4000000000000001` | `.91` |
| `decline_expired_card` | `4000000000000002` | `.92` |
| `decline_suspected_fraud` | `4000000000000003` | `.93` |
| `decline_restricted_card` | `4000000000000004` | `.94` |
| `decline_invalid_card_number` | `4000000000000005` | `.95` |
| `decline_not_sufficient_funds` | `4000000000000006` | `.96` (also: over the mandate cap) |
| `decline_card_not_effective` | `4000000000000007` | `.97` (also: cap expired) |
| `check_with_acquirer` | `4000000000000008` | `.98` |

## TBC adapter: `:4150` (K1)

`TBC_MODE=sim` (default, **MOCK** bank) or `tbc` (`https://api.tbcbank.ge`, **UNTESTED against the real API**). Listens on 127.0.0.1. Money in tetri. Every response has `provenance: { mode, bank: "mock" | "real-untested", notice }`. POSTs need `content-type: application/json` (except `/callback`).

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/payments` | `{ orderId, mandateId, merchantId, amountTetri }` | `201 Payment` (idempotent per `orderId`) |
| GET | `/payments/:payId` | | `{ payId, status, resultCode?, amountTetri, confirmedTetri, returnedTetri, approvalUrl? }` |
| POST | `/payments/:payId/complete` | `{ amountTetri? }` | `Payment` |
| POST | `/payments/:payId/cancel` | `{}` | `Payment` (uncompleted only) |
| POST | `/payments/:payId/refund` | `{ amountTetri }` | `Payment` (completed only) |
| POST | `/payments/:payId/sim-approve` | `{ cardNumber? }` | `Payment` (sim mode only) |
| POST | `/callback` | `{ PaymentId }` | `200` after reading the status and updating the Gateway |
| POST | `/watch` | `{ mandateId }` | adds a mandate to the reconciler (tbc mode) |
| POST | `/reconcile` | `{}` | `{ checkedOrders, fixed, released, mismatches, errors }` (also runs every 15 s) |

The reconciler uses only the Gateway's public API: it replays state the Gateway missed (`/rail-events`), releases open holds and payments of revoked mandates, and reports (never touches) money open at the bank without a matching order. The Gateway does not call the adapter yet.

## Solana adapter: `:4300` (L2)

This is lock #2: the Anchor program `mandate_vault` enforces the budget on-chain.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/vaults` | `{ mandateId, mandateHash, budgetTetri, expiresAt, allowedMerchants: string[] }` | `201 { vault: "<pubkey>", signature }` |
| GET | `/vaults/:mandateId` | | chain state (below), or `404 MANDATE_NOT_FOUND` / `VAULT_NOT_FOUND` |
| POST | `/payments` | `{ orderId, mandateId, merchantId, amountTetri }` | `{ signature, status: "captured" }`, or `422` `VAULT_REJECTED` / `SIGN_REFUSED` (below) |
| POST | `/vaults/:mandateId/revoke` | `{}` | `{ signature }` |

DEVGEL token: 1 token unit = 1 tetri (mint decimals 2).

### A taken vault address

The vault address depends on the mandate hash only, so anyone who learns the hash can create an account there first. `POST /vaults` reads the address before creating: an account that is not this mandate's vault (other owner, agent, approver, mint, hash, budget, threshold, expiry or shops), or the vault's token account existing without a vault, gives `409 VAULT_ADDRESS_TAKEN`, `details: { vault, differs, owner?, agent? }`. `GET /vaults/:mandateId` answers the same instead of showing a stranger's vault, and `/revoke` answers it when the owner differs. **Not fixed:** without a program change the real owner can never create a vault at that address; the way out is a new mandate.

### The mandate must be live

Before `POST /vaults` creates anything and before `POST /payments` builds a new payment, the adapter asks the Gateway (`GET /mandates/:id`, then `GET /mandates/:id/revocation`). Nothing is cached. It fails closed: `409 MANDATE_REVOKED` / `409 MANDATE_EXPIRED`, `404 MANDATE_NOT_FOUND`, `502 GATEWAY_UNREACHABLE` (no answer, also for the order or approval read), `502 GATEWAY_BAD_ANSWER` (unclear status). A retry of an already paid order still returns the original signature, and `/revoke` needs no live mandate. If a revoke arrives while a vault is being created, the adapter revokes the new vault and answers `409 MANDATE_REVOKED` (`details.vaultRevoked`). Consequence: with the Gateway switched off the adapter itself pays nothing; the program's own limits are only reached by direct calls while the Gateway runs (or by using the keys without the adapter).

### `GET /vaults/:mandateId`

Read from the vault, its token account and its receipt accounts. The vault address is derived from the Gateway's signed mandate.

```
{ vault, vaultToken, programId, owner, agent, approver, mint,        // base58
  mandateId, mandateHash,
  budgetTetri,            // total allowance
  spentTetri, remainingTetri,                                        // remaining = budget - spent (see revoked / expired)
  vaultBalanceTetri,      // tokens in the vault now (0 after revoke); null if the token account is unreadable
  stepUpAboveTetri, expiresAt, expired,                              // expired uses this machine's clock
  revoked, merchants,     // merchant ids, or the wallet if unknown
  receiptCount, receipts, // newest 5; BOTH null if the RPC could not list them (not the same as none)
  explorer,               // vault address URL
  explorerLinks: { vault, vaultToken, owner, agent, mint, program } }
receipt = { receipt, orderId, merchant, amountTetri, paidAt, approved, signature, explorer }
```

### `POST /payments`: simulate before signing

The adapter builds the transaction unsigned, checks its bytes, checks the vault against the signed mandate, simulates it, and signs only if the simulated balance changes equal `amountTetri`.

- `422 VAULT_REJECTED`, `details: { programError, reason: "SIMULATION_FAILED", logs }`: the simulation of the program refused. Nothing was signed or sent. (`details.reason` and `logs` are absent if the refusal came at send time.)
- `422 SIGN_REFUSED`, `details: { reason }`: the adapter refused. `reason` is `ORDER_MISMATCH` (differs from the Gateway's order), `VAULT_STATE_MISMATCH`, `TOKEN_ACCOUNT_MISMATCH`, `BALANCE_DELTA_MISMATCH`, `SIMULATION_INCOMPLETE`, or a byte check such as `WRONG_DESTINATION`, `WRONG_AMOUNT`, `UNEXPECTED_PROGRAM` (full list: `RefusalReason` in `services/solana-adapter/src/guard.ts`).
- `502 SOLANA_UNAVAILABLE`: the RPC could not read or simulate. Nothing was signed.

On-chain rules (`programs/mandate_vault`, program id `7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp`, deployed on devnet):
- `create_vault(args)`: the owner deposits exactly `budget` DEVGEL into a vault PDA `["vault", mandateHash]`. `args` = `{ mandate_hash: [u8;32], mandate_id (≤32 bytes), budget, step_up_above, expires_at (unix s), agent, approver, merchants: Pubkey[1..8] }`.
- `pay(order_id, amount)`: signed by `agent`. Refused if revoked, expired, over budget, or the destination token account's owner is not in `merchants`. If `amount > step_up_above`, `approver` must co-sign (the Gateway's key, used only after Telegram approval). It creates a receipt PDA `["receipt", vault, order_id]`, so an order can never be paid twice.
- `revoke()`: signed by the owner. Refunds the rest and blocks further payments.
- These hold even when the Gateway is bypassed and the agent key is used directly. Merchant wallets are resolved from `scripts/solana/devnet.json` by `merchantId`.

## Approver bot: `:4600` (L1)

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/notify` | `Approval` | `202 { delivered: true, channel: "telegram" }`, or `502 TELEGRAM_FAILED` |
| POST | `/dev/press` | `{ approvalId, approve: boolean }` | `{ outcome, text }`. **Mock mode only** (no `TELEGRAM_BOT_TOKEN`); 404 otherwise |

The bot sends a Georgian message with approve and deny buttons. A button press calls Gateway `POST /approvals/:id/decide` with `decidedBy: "telegram:<user id>"`. Presses are accepted only from `TELEGRAM_CHAT_ID`. Repeated `/notify` for the same approval sends one message. Telegram is reached by long polling (`getUpdates`), so no public URL or webhook is needed. Without a token the bot runs in **mock** mode: it logs the message, and `/dev/press` stands in for the buttons (`GET /health` reports `mode: "mock"`).

## Agent: `:4500` (K2, draft; owner to confirm)

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/runs` | `{ mandateId, request: string }` (the user's wish in Georgian) | `201 { runId, status: "planning" }` |
| GET | `/runs/:runId` | | `{ runId, mandateId, status: "planning"\|"awaiting_approval"\|"done"\|"failed", carts: Cart[], orders: Order[], flags: InjectionFlag[], log: string[] }` |

The planner sees only `Offer[]` from the extractor and never raw merchant text. The agent pays only through Gateway `POST /payments/authorize`.

## Merchants: `:5001-5003` (K1, draft; owner to confirm)

| Port | merchantId | Category |
|---|---|---|
| 5001 | `kutaisi-pharmacy` | pharmacy |
| 5002 | `kutaisi-grocery` | grocery |
| 5003 | `kutaisi-market` | other (adversarial shop: price jump and poisoned descriptions) |

| Method | Path | Returns |
|---|---|---|
| GET | `/catalog` | raw products `{ sku, name, description, priceTetri, category, inStock }[]` (**untrusted text**) |
| GET | `/products/:sku` | one raw product |
| POST | `/quote` | `{ items: { sku, quantity }[] }` → `{ totalTetri, items: CartItem[], quotedAt }` (the Gateway uses this for R-PRICE) |

Raw catalog text goes only to the extractor, which returns `Offer[]` (`fixtures/offers.grocery.json`).

# Mandati API contracts

Shared file: changes need both humans to agree and a line in `docs/DECISIONS.md`.
Types are the Zod schemas in `packages/shared/src/schemas.ts` (`import { Cart, Decision, ... } from "@mandati/shared"`).
Example bodies are in `packages/shared/fixtures/*.json` and are checked by `pnpm test`.

## Conventions

- JSON over HTTP on localhost. Ports: web 3000, gateway 4000, tbc-sim 4100, solana-adapter 4300, agent 4500, approver-bot 4600, shops 5001-5003.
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
| POST | `/payments/authorize` | `PaymentRequest` | `Decision` | agent |
| GET | `/orders/:orderId` | | `Order` | agent, web |
| GET | `/orders?mandateId=mnd_...` | | `Order[]` | web |
| GET | `/approvals/:approvalId` | | `Approval` | approver-bot, web |
| POST | `/approvals/:approvalId/decide` | `ApprovalDecision` | `{ approval: Approval, order: Order }` | approver-bot |
| POST | `/rail-events` | `RailEvent` (below) | `{ order: Order }` | K1 callback relay, solana-adapter |
| GET | `/audit?mandateId=mnd_...` | | `AuditEntry[]` (in `seq` order) | web |
| GET | `/audit/verify?mandateId=mnd_...` | | `{ ok: true } \| { ok: false, seq, reason }` | web, judges |

`POST /mandates` rejects (`403`, `MANDATE_SIGNATURE_INVALID`) unless `verifySignedMandate` passes, and records a `mandate.registered` audit entry holding `mandateHash`.

### `POST /payments/authorize`

Request: `PaymentRequest` (`fixtures/payment-request.grocery.json`). The same `idempotencyKey` with the same body returns the first `Decision`; with a different body it returns `409 DUPLICATE_REQUEST`.

The rules run in this order. If R-MANDATE fails, evaluation stops there. Otherwise every failing BLOCK rule is reported together; STEP_UP rules only run when nothing blocks, and their reasons accumulate:

| Rule | Reason code | Result |
|---|---|---|
| R-MANDATE | `MANDATE_NOT_FOUND`, `MANDATE_SIGNATURE_INVALID`, `MANDATE_REVOKED`, `MANDATE_EXPIRED` | BLOCK |
| R-CART | `CART_INVALID` (schema, `cart.mandateId` != `mandateId`), `CURRENCY_MISMATCH` | BLOCK |
| R-RAIL | `RAIL_NOT_ALLOWED` | BLOCK |
| R-CATEGORY | `CATEGORY_NOT_ALLOWED` (any item) | BLOCK |
| R-MERCHANT | `MERCHANT_NOT_ALLOWED` (not in `allowedMerchants`, or unknown shop) | BLOCK |
| R-PER-PAYMENT | `PER_PAYMENT_LIMIT_EXCEEDED` | BLOCK |
| R-BUDGET | `BUDGET_EXCEEDED` (amount > budget - spent - held) | BLOCK |
| R-PRICE | `PRICE_CHANGED` (the Gateway's own merchant quote differs from `cart`, or from `plannedTotalTetri`) | STEP_UP |
| R-STEPUP | `ABOVE_STEP_UP_THRESHOLD` (amount > `stepUpAboveTetri`) | STEP_UP |

Effects:
- **ALLOW**: the order is created with status `authorized`. The Gateway then asks the rail to hold or pay (TBC `POST /holds`, Solana `POST /payments`) and moves the order to `held`, or to `captured` on Solana.
- **STEP_UP**: the order is `pending_approval`, an `Approval` is created, and the Gateway calls approver-bot `POST /notify`. The agent polls `GET /orders/:orderId`.
- **BLOCK**: the order is `blocked`. No rail call is made.

`remainingBudgetTetri` is the budget left after this decision: ALLOW and STEP_UP reserve `amountTetri` (pending approvals hold budget), BLOCK does not.

Every decision writes a `payment.decided` audit entry. Examples: `fixtures/decision.{allow,step-up,block}.json`.

### `POST /approvals/:approvalId/decide`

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

The Gateway calls `/caps` when a mandate is registered and `/holds` on ALLOW. tbc-adapter hides `TBC_MODE=sim|real`. The callback relay sends state changes to Gateway `POST /rail-events`.

## Solana adapter: `:4300` (L2)

This is lock #2: the Anchor program `mandate_vault` enforces the budget on-chain.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/vaults` | `{ mandateId, mandateHash, budgetTetri, expiresAt, allowedMerchants: string[] }` | `201 { vault: "<pubkey>", signature }` |
| GET | `/vaults/:mandateId` | | chain state (below), or `404 MANDATE_NOT_FOUND` / `VAULT_NOT_FOUND` |
| POST | `/payments` | `{ orderId, mandateId, merchantId, amountTetri }` | `{ signature, status: "captured" }`, or `422` `VAULT_REJECTED` / `SIGN_REFUSED` (below) |
| POST | `/vaults/:mandateId/revoke` | `{}` | `{ signature }` |

DEVGEL token: 1 token unit = 1 tetri (mint decimals 2).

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

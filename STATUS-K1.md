# STATUS-K1

## Done
- Step 1: mock catalogs `services/merchants/data/{pharmacy,grocery,tech}.json`, 30 items each (3 out of stock per shop), shape `{merchantId, currency, source:"mock", products[]}`. SKUs/names/prices from shared fixtures match (one-off validation script). `tech.json` (kutaisi-market) items are now category `other`.
- Step 2: `services/tbc-sim` on :4100, MOCK bank, SQLite `data/tbc-sim.db`. All TBC sim endpoints in docs/API.md + /health, callback relay to Gateway `POST /rail-events`. 14 tests. Live run with the real Gateway: register -> authorize (STEP_UP, no shops yet) -> approve -> held -> capture -> order captured, audit verifies; direct over-cap hold refused 402.
- Step 2b: `services/merchants` shop servers :5001-5003 (MOCK, one process): /health, /catalog, /products/:sku, /quote. Quote is all-or-nothing: unknown sku 404 PRODUCT_NOT_FOUND, out of stock 409 OUT_OF_STOCK (the Gateway then asks for approval). 11 tests.
- H6 gate verified live (gateway + tbc-sim + shops): grocery 59.40 ALLOW -> held -> captured; pharmacy 94.30 STEP_UP -> approve -> held -> captured; stale price STEP_UP PRICE_CHANGED; audit verifies.

## TBC sim behaviour beyond docs/API.md (to add there after Luka agrees)
- A cap is set once: same body again is 201, a different cap/expiry is 409 CAP_EXISTS.
- /holds: unknown cap 404 CAP_NOT_FOUND, expired 402 CAP_EXPIRED, over cap 402 CAP_EXCEEDED, reused key or order with other body 409 DUPLICATE_REQUEST.
- One capture per hold (partial capture frees the rest). Refunds add up to the captured amount and free cap; the Gateway gets `refunded` only when fully refunded.
- Mock limits: no caller authentication (anyone local can create a cap for a new mandateId); /refunds has no idempotency key; callbacks are retried in memory only (lost on restart).

## Next
- Later steps: add price jump and poisoned descriptions (catalogs are clean now).

## Blocked

## Needed from the other side
- Luka: confirm RailEvent shape (used as is) and the TBC sim behaviour above for docs/API.md + DECISIONS.md.
- Luka: partial capture / partial refund: Gateway keeps counting the full order amount; RailEvent amountTetri does not change the budget.
- Luka: pnpm-lock.yaml changed (tbc-sim and merchants declare hono, @hono/node-server, zod, shared at the Gateway's versions).
- Luka: Merchants section of docs/API.md is implemented as drafted; add the /quote error codes above.
- Luka: .gitignore `data/*.db` only covers the root; services/gateway/data/*.db is not ignored. Suggest `**/data/*.db*`.
- Luka: docs/API.md Merchants table already says `other` for kutaisi-market; catalog now matches.

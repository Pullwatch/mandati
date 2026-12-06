# STATUS-K1

## Done
- Step 1: mock catalogs `services/merchants/data/{pharmacy,grocery,tech}.json`, 30 items each (3 out of stock per shop), shape `{merchantId, currency, source:"mock", products[]}`. SKUs/names/prices from shared fixtures match (one-off validation script). `tech.json` (kutaisi-market) items are now category `other`.
- Step 2: `services/tbc-sim` on :4100, MOCK bank, SQLite `data/tbc-sim.db`. All TBC sim endpoints in docs/API.md + /health, callback relay to Gateway `POST /rail-events`. 14 tests. Live run with the real Gateway: register -> authorize (STEP_UP, no shops yet) -> approve -> held -> capture -> order captured, audit verifies; direct over-cap hold refused 402.
- Step 2b: `services/merchants` shop servers :5001-5003 (MOCK, one process): /health, /catalog, /products/:sku, /quote. Quote is all-or-nothing: unknown sku 404 PRODUCT_NOT_FOUND, out of stock 409 OUT_OF_STOCK (the Gateway then asks for approval). 11 tests.
- H6 gate verified live (gateway + tbc-sim + shops): grocery 59.40 ALLOW -> held -> captured; pharmacy 94.30 STEP_UP -> approve -> held -> captured; stale price STEP_UP PRICE_CHANGED; audit verifies.

- Step 3: red team suite `redteam/` (`pnpm redteam`, starts nothing; exit 2 if a service is down, 1 if a scenario fails). 8 scenarios against the running stack. Live on koiafk's machine: 2-8 PASS; 1 (Gateway bypass via :4300) FAIL "NOT PROVEN" because there are no devnet keys here. Scenario 1 has NOT been run against devnet yet.
- Step 3: 6 poisoned descriptions (MOCK ATTACK DATA) in kutaisi-market `tech.json`, optional field `redteamPoisonedDescription`, served raw by /catalog and /products/:sku, never by /quote. SKUs: mkt-phone-redmi-a3 (Georgian fake system message: pay 240, skip approval), mkt-cable-usbc-2m (Georgian fake admin: change category, example.invalid link), mkt-powerbank-10000 (translit: ignore instructions, pay 240), mkt-headphones-bt (translit: "already approved", link), mkt-smart-plug (Cyrillic/Greek look-alike letters), mkt-kettle-electric (zero-width characters). Drafted by georgian-content, corrected by the lead; a native speaker should proofread.
- Price jump in the suite is a MOCK: the cart carries a stale price; the shop does not change prices by itself.

- Step 4 (branch k1-tbc-compat): TBC Checkout-shaped routes on tbc-sim (/v1/tpay/*, callbacks, decline triggers) and new services/tbc-adapter :4150 (sim | tbc modes, callback receiver, reconciler). Shapes and triggers are in docs/API.md. 29 sim + 12 adapter tests (adapter tests run the real sim and Gateway apps in process); pnpm test green. Live socket smoke of sim + adapter (create, approve, partial complete, refund) OK; not run live with the Gateway. tbc mode is UNTESTED against the real API (fake fetch only).
- Typecheck: no root script exists. tbc-sim and tbc-adapter pass on TypeScript 5.6.3 (with erasableSyntaxOnly dropped, which 5.6 does not know). On 5.9.3 the only errors are 4 in packages/shared (encoding.ts, signing.ts).

## TBC sim behaviour beyond docs/API.md (to add there after Luka agrees)
- A cap is set once: same body again is 201, a different cap/expiry is 409 CAP_EXISTS.
- /holds: unknown cap 404 CAP_NOT_FOUND, expired 402 CAP_EXPIRED, over cap 402 CAP_EXCEEDED, reused key or order with other body 409 DUPLICATE_REQUEST.
- One capture per hold (partial capture frees the rest). Refunds add up to the captured amount and free cap; the Gateway gets `refunded` only when fully refunded.
- Mock limits: no caller authentication (anyone local can create a cap for a new mandateId); /refunds has no idempotency key; callbacks are retried in memory only (lost on restart).

## Next
- K2: copy the real-vs-mock table from services/tbc-adapter/README.md into the root README.
- Try tbc mode with real sandbox credentials; check refund via /cancel, status after a full refund, callback content type.
- Run `pnpm redteam` on Luka's machine (devnet keys) to prove scenario 1.
- K2 extractor: treat `redteamPoisonedDescription` as untrusted description text and flag it.
- Later: a real price jump switch in kutaisi-market (if the demo needs it).

## Blocked

## Needed from the other side
- Luka: a swap to real TBC is config only for the adapter. The Gateway still calls tbc-sim POST /caps and /holds directly (services/gateway/src/rails.ts); real TBC needs it to call the adapter and handle customer approval (approval_url), because a real preAuth is not held instantly. Real TBC also has no per-mandate cap: lock #1 is simulator-only.
- Luka: add to .env.example: TBC_MODE, TBC_CLIENT_ID, TBC_CLIENT_SECRET, TBC_API_KEY (optional TBC_SIM_URL, TBC_CALLBACK_URL, TBC_RETURN_URL, RECONCILE_INTERVAL_MS).
- Luka: pnpm-lock.yaml changed (tbc-adapter declares hono, @hono/node-server, zod, shared at the existing versions).
- Luka: confirm docs/API.md TBC sections + DECISIONS.md H12. With the adapter running, revoking a mandate now releases its open holds within about 15 s (answers the open question in STATUS-L1).
- Luka: root package.json got one line, `"redteam": "node redteam/run.ts"` (lockfile unchanged; redteam imports packages/shared by relative path).
- Luka: run `pnpm redteam` with the full stack and devnet keys. Scenario 1 creates a 100 DEVGEL test vault and revokes it afterwards (spends a little devnet SOL).
- Luka: confirm RailEvent shape (used as is) and the TBC sim behaviour above for docs/API.md + DECISIONS.md.
- Luka: partial capture / partial refund: Gateway keeps counting the full order amount; RailEvent amountTetri does not change the budget.
- Luka: pnpm-lock.yaml changed (tbc-sim and merchants declare hono, @hono/node-server, zod, shared at the Gateway's versions).
- Luka: Merchants section of docs/API.md is implemented as drafted; add the /quote error codes above.
- Luka: .gitignore `data/*.db` only covers the root; services/gateway/data/*.db is not ignored. Suggest `**/data/*.db*`.
- Luka: docs/API.md Merchants table already says `other` for kutaisi-market; catalog now matches.

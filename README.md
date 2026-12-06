# Mandati

A spending authorization and control layer for autonomous AI agents. A person hands shopping to an agent without handing over control of their money. It is not a shopping chatbot.

**The agent proposes, a rule-based Gateway evaluates, the human approves exceptions, and the payment rail applies its own limit.**

Built for the GAIA National AI Hackathon 2026. This is a hackathon prototype. It is not production ready and must not be used with real money. The bank is a local simulator, the shops are invented, and the on-chain token is a devnet test mint that we control (the 2026-12-06 devnet verification below used koiafk's own test mint, not DEVGEL). No TBC payment, sandbox or real, has taken place.

Statements in this file were traced against `main` at commit `d1b759a` on 2026-12-06. Anything we could not check is marked **UNVERIFIED**.

## For judges

| What GAIA asks to see | Short answer | Section |
|---|---|---|
| Sandbox payment story | A **TBC-Checkout-shaped simulator** (not TBC), plus an adapter written for the real TBC Checkout API that has **never been run against it** | [Payment story](#sandbox-payment-story-the-bank-rail) |
| Agentic standard | An **AP2-style** mandate chain: IntentMandate, CartMandate, PaymentMandate. An imitation, not an official or interoperable implementation | [AP2 mapping](#agentic-standard-ap2-style-mapping) |
| Declines, callbacks, refunds | Exact routes and tests listed | [Declines, callbacks, refunds](#declines-callbacks-and-refunds) |
| A full real example | Vault creation, two payments and a revoke on Solana devnet, re-read from the public RPC | [Devnet example](#a-full-real-example-solana-devnet) |
| A failure case | Poisoned shop, over-limit, unlisted merchant, and skipping the Gateway | [Failure cases](#failure-cases) |
| What is real and what is not | One table | [Real vs mock](#real-vs-mock) |

Run it (Node 22.18 or newer, pnpm 12.26.0, no Docker, no keys needed for the local story):

```
git clone https://github.com/Pullwatch/mandati.git
cd mandati
pnpm install
pnpm dev
```

Then open `http://localhost:3000/demo`, or run `pnpm demo:smoke` in a second terminal. The three-minute script is in [docs/DEMO.md](docs/DEMO.md).

## The problem and the Georgian use case

Giving an AI agent a card or a wallet key gives it everything the card or key can do. A prompt injection or a bug then spends real money.

The demo story: Nino lives abroad and wants an agent to buy medicine and groceries for family in Kutaisi. She authorizes 250 GEL, pharmacy and grocery only, and wants to be asked about any payment above 80 GEL. One shop is hostile: its product descriptions try to instruct the agent in Georgian, in Georgian typed with Latin letters, and with look-alike or invisible characters. A cart with a stale price stands in for a price jump.

Amounts are integer tetri (1 GEL = 100 tetri), product names and user-facing text are Georgian with English beside it on most screens. The shops and catalogs are invented data. The Georgian text has not been proofread by a native speaker.

## How it works

1. The person signs one **IntentMandate** in the browser: budget, approval threshold, categories, rails, expiry, and optionally a list of allowed shops.
2. The **agent** reads the shops through a quarantined extractor and plans carts. It can only ask for payments.
3. The **Gateway** applies fixed rules, with no AI, and answers `ALLOW`, `STEP_UP` (a human must approve, through a Telegram bot) or `BLOCK`.
4. Money moves on one of two rails, each with its own limit: the **bank simulator** (per-mandate cap, hold, capture) or the **`mandate_vault` program on Solana devnet** (budget held in a vault).
5. The Gateway keeps a **hash-chained audit log** that starts from the hash of the signed mandate.

```mermaid
flowchart LR
  U["Person (browser PWA)"] -->|signed IntentMandate| W["web :3000"]
  W -->|allow-listed proxy| G["Gateway :4000<br/>fixed rules, no AI<br/>audit log"]
  W --> A["agent :4500<br/>extractor + planner"]
  S["mock shops :5001-5003<br/>untrusted text"] -->|catalog| A
  A -->|POST /payments/authorize| G
  G -->|price quote| S
  G -->|STEP_UP| B["approver-bot :4600"]
  B <-->|long polling| T["Telegram (mock without token)"]
  B -->|decide| G
  G -->|cap, hold, release| TBC["tbc-sim :4100<br/>MOCK bank"]
  TBC -->|rail events| G
  AD["tbc-adapter :4150<br/>reconciler, sim or tbc mode"] --> TBC
  AD -->|public Gateway API| G
  G -->|vault, pay, revoke| SA["solana-adapter :4300"]
  SA -->|reads mandate and approval| G
  SA -->|transactions| P["mandate_vault<br/>Solana devnet"]
```

Ports, request flows and routes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). HTTP contracts: [docs/API.md](docs/API.md). Decisions: [docs/DECISIONS.md](docs/DECISIONS.md).

### Gateway rules

`services/gateway/src/rules.ts` is a pure function. No model is in the decision path.

| Rule | Checks | Result |
|---|---|---|
| R-MANDATE | not found, bad signature, revoked, expired | BLOCK, evaluation stops |
| R-CART, R-RAIL, R-CATEGORY, R-MERCHANT | wrong mandate on the cart, rail, category or shop not allowed | BLOCK |
| R-PER-PAYMENT, R-BUDGET | per-payment limit or remaining budget exceeded | BLOCK |
| R-PRICE | the shop's live quote differs from the cart, the cart differs from the planned total, or the quote cannot be verified | STEP_UP |
| R-STEPUP | amount above the approval threshold | STEP_UP |

Budget checks are serialized per mandate and pending approvals reserve budget. A reused idempotency key returns the first decision, and with a different body is refused. After a human approves, the BLOCK rules run again. Approvals expire after 15 minutes.

### Quarantined extractor

- SKU, price, stock and category are copied by code, never produced by a model.
- Descriptions stop at the extractor. The only merchant free text that reaches the planner is the product name, cleaned, capped at 80 characters and screened.
- Flagged offers are never bought. A shop whose text tries to instruct the agent is skipped for the whole run.
- Screening is a deterministic detector. It is pattern matching and can be evaded. The main defences are that descriptions never reach the planner and that the Gateway and rails apply limits anyway.
- The default `rules` mode uses no language model. An `api` mode exists in which a model may only add flags (extractor) or pick offers and quantities (planner). `api` mode was run by our teammate Luka on his own machine against a real model (details under [Known limitations](#known-limitations)); **we did not reproduce that run and it is not committed**, so it stays **UNVERIFIED** by us.

### Why Solana

The Gateway is ordinary server code. If it has a bug, or someone calls a payment service directly, a rule that lives only in the Gateway is gone. For a vault that exists on-chain, the cluster refuses any `pay` that breaks the vault's limits, whatever the caller believes. What this does and does not cover is in the [Security model](#security-model); the short version is that it holds against a hijacked agent and a bypassed Gateway, and **not** against a takeover of our adapter host.

## Running and checking it

| Command | What it does |
|---|---|
| `pnpm dev` | Creates an empty `.env` if missing, starts all services in order, prints a status table marked REAL, MOCK or STUB. Binds to 127.0.0.1 unless `HOST` is set |
| `pnpm dev:stop` | Stops the stack from another terminal |
| `pnpm preflight` | Checks Node, pnpm, path length, ports, `.env`, optional settings, devnet keys and RPC. Run with the stack stopped. `--require-devnet` makes keys mandatory |
| `pnpm demo:smoke` | The demo story through the running services over HTTP (starts a stack if none is up), one PASS / FAIL / NOT RUN table |
| `pnpm demo:rehearse` | The three-minute script, 9 timed steps with SAY, REAL and MOCK lines. `--step` waits for Enter, `--fast` skips pauses |
| `pnpm verify` | Preflight, typecheck, all tests, smoke and red team, one table. Run with the stack stopped |
| `pnpm redteam` | Eight attacks against the running stack |
| `pnpm test` | All TypeScript tests |

Notes:

- On a fresh clone, `pnpm preflight` **fails** with `.env missing` until `pnpm dev` has run once, or you run `node scripts/dev/ensure-env.mjs`. You do not need to copy `.env.example`.
- On Windows, clone into a short path. `pnpm preflight` fails above 120 characters.
- **UNVERIFIED:** Linux and macOS. The runs under "Observed results" were on Windows 11 in a git worktree, not a fresh clone. The final verification above was a fresh clone of `d1b759a` on koiafk's Windows machine; another fresh-clone run on Windows is recorded in [STATUS-L1.md](STATUS-L1.md).

### Final verification of `main` at `d1b759a` (2026-12-06 09:51 UTC)

Fresh clone of `main` at `d1b759a` on koiafk's Windows machine, command `node scripts/solana/own-env.ts pnpm verify --require-devnet`, with koiafk's own keys. The token is the koiafk TEST mint, not DEVGEL. Bank and shops are MOCK. Result: **6 PASS, 0 FAIL, 2 NOT RUN**.

| Check | Result | Detail |
|---|---|---|
| typecheck | PASS | 10 projects |
| all tests | PASS | 267 passed, 0 failed, 1 skipped |
| smoke test: Solana devnet | PASS | 4 of 4 steps |
| red team: scenarios 2-8 | PASS | 7 of 7 attacks refused |
| red team 1: Gateway bypass on devnet | PASS | the vault program refused |
| smoke test: local story | NOT RUN | 11 of 12 steps passed; the approve step needs a human to press the real Telegram button, because the approver-bot was in real Telegram mode |
| smoke test: approval needs token | NOT RUN | `APPROVER_TOKEN` is not set |

Five PASS rows are listed. The sixth PASS is the preflight row of the eight-check table; its detail was not part of the report, so it is not quoted here.

**Not reliably green on the public RPC.** Red team scenario 1 failed once earlier the same day with `502` from the rate-limited public devnet RPC and passed on re-runs (see [STATUS-L2.md](STATUS-L2.md)). So `verify --require-devnet` is not reliably green on the public RPC. The counts below under "Observed results" are older runs without keys and are kept as recorded.

### Observed results (2026-12-06, Windows 11, Node 22.23.5, pnpm 12.26.0, commit `9a75c87`, no devnet keys on this machine)

`pnpm preflight`: first run 1 FAIL (`.env missing`); after creating it, `all required checks passed (10 optional item(s) missing)`.

`pnpm verify`:

```
check                                 result   detail
preflight (pnpm preflight)            PASS     required checks passed
typecheck                             PASS     10 projects
all tests (pnpm test)                 PASS     262 passed, 0 failed, 1 skipped
smoke test: local story               PASS     12 of 12 steps passed
smoke test: approval needs token      NOT RUN  APPROVER_TOKEN is not set
smoke test: Solana devnet             NOT RUN  no devnet keys on this machine
red team: scenarios 2-8               PASS     7 of 7 attacks refused
red team 1: Gateway bypass on devnet  NOT RUN  no devnet keys on this machine
5 PASS, 0 FAIL, 3 NOT RUN
```

(The detail column is shortened here.)

`pnpm verify` ran the smoke test inside the table above: local story 12 of 12, approval step 0 of 1 (no token), devnet steps 0 of 4 (no keys). `pnpm demo:smoke` on its own, with and without `APPROVER_TOKEN` (earlier `12 PASS, 5 NOT RUN` and `13 PASS, 4 NOT RUN` at `975158a`), was not re-run at `9a75c87`. With koiafk's own devnet keys the recorded counts are in the devnet section below.

Red team without keys: scenarios 2-8 pass (7 of 7), scenario 1 is NOT RUN (the table above). Run on its own at `975158a`, `pnpm redteam` printed `7/8 passed` with exit code 1, because scenario 1 cannot be proven without keys; not re-run alone at `9a75c87`. With keys: 8/8, see the devnet section.

`pnpm demo:rehearse`, run with `node scripts/solana/own-env.ts` on koiafk's Windows machine, fresh clone of `main` at `d1b759a`, about 09:55 UTC on 2026-12-06, own devnet keys (koiafk TEST mint, not DEVGEL), with the real Telegram approval pressed by hand: **15 of 15 checks PASS, `ran 3:00 of a 3:00 slot`**. Its devnet steps: vault creation, a 1.20 lari payment captured on devnet, an unlisted shop refused on chain (`MerchantNotAllowed`) with the Gateway skipped, and the vault revoked on chain with Gateway revocation confirmed. Bank and shops are MOCK. An earlier run at `975158a` without keys: 11 checks PASS, devnet check NOT RUN.

## Demo

[docs/DEMO.md](docs/DEMO.md) is the judge script: what to click, what to say in English and Georgian, and what is real or mock at each step.

| Page | What it shows |
|---|---|
| `/` | Family onboarding (payer abroad, recipient in Kutaisi, presets) and browser signing |
| `/shop` | Store picker, per-store prices and a cart with quantities, labelled One-time payment. Shows the running total against the remaining budget and the step-up threshold. The request text stays editable. Then watch carts, flags and decisions. Recurring payments are **not** supported in this version |
| `/orders` | Receipts and approvals |
| `/proof` | Chain of evidence for one mandate: signature checked in the browser, hash, decisions, vault, receipts, audit verify. Each item is labelled on-chain verifiable or local |
| `/versus` | One legitimate purchase and three unauthorized attempts, showing which layer rejected each |
| `/demo` | Six steps with PASS / PASS, part NOT RUN / NOT RUN / FAIL read from the services |
| `/attack-lab` | Eight one-button attacks with the stopping layer, refusal code and audit check |

Every page carries a banner built from each service's `/health`: **REAL**, **MOCK** or **DOWN**. Without devnet keys Solana shows DOWN.

## Real vs mock

| Component | Status | Detail |
|---|---|---|
| Mandate signing and verification | Real | Ed25519 over canonical JSON. The signer's identity is not verified |
| Gateway rules, orders, approvals, revocation | Real | Working code on SQLite, local |
| Audit log | Partial | Real hash chain in local SQLite, anchored nowhere external |
| Bank, accounts, money | **MOCK** | `services/tbc-sim`. Not TBC, not a TBC sandbox |
| `/v1/tpay/*` routes, test cards, decline codes, callbacks | **MOCK** | Shaped after the public TBC Checkout docs, not verified against TBC |
| Per-mandate bank cap (bank-side lock) | **MOCK** | Real TBC has no such cap |
| `tbc-adapter`, `TBC_MODE=sim` | Real code, MOCK bank | Tested against the simulator |
| `tbc-adapter`, `TBC_MODE=tbc` | **UNTESTED** | Written for the TBC Checkout API, exercised only with a fake `fetch` |
| Gateway to tbc-adapter | Not wired | The Gateway calls the simulator's `/caps` and `/holds` directly |
| Shops, catalogs, prices | **MOCK** | Invented data on localhost |
| Poisoned descriptions, price jump | **MOCK** | Attack data we wrote; the "jump" is a cart carrying a stale price |
| Agent | Partial | Real service; default `rules` mode uses no language model |
| Telegram approval | Partial | Real Bot API code used only with a token. **UNVERIFIED** with a real token: the recorded runs used the mock, and in the final verification the approver-bot was in real Telegram mode but nobody pressed the real button, so the approve step was NOT RUN |
| `mandate_vault` program | Real (devnet) | Deployed, with real devnet transactions |
| `solana-adapter` | Real (devnet) | Needs private keys; without them it reports `unconfigured` and answers 503. Simulate-before-sign, the payment path and revocation were run against real devnet on 2026-12-06 with koiafk's own keys (see [devnet verification](#devnet-verification-of-current-main-2026-12-06)) |
| DEVGEL and the koiafk test mint | **MOCK** | Devnet test tokens we mint. Neither is a lari stablecoin; neither has value. The 2026-12-06 verification used koiafk's own test mint, not DEVGEL |
| Nino's wallet | **MOCK** | One demo deployer key plays the vault owner and funds every vault |
| Web app, Android | Partial | Installable PWA, flat design (PR #21). The cart on `/shop` only writes the request text for the existing agent run; the Gateway still decides everything. The web app reads the three mock shop catalogs through a read-only GET proxy and still cannot authorize, approve or post a rail event. **UNVERIFIED:** installation on an Android device; the new Georgian cart strings have not been proofread by a native speaker |

## Sandbox payment story (the bank rail)

We have no TBC sandbox credentials in use, so the bank is our own simulator. It offers two sets of routes:

1. **Direct caps and holds** (`/caps`, `/holds`, `/holds/:id/capture`, `/holds/:id/release`, `/refunds`). This is what the Gateway uses today. A mandate registration sets a cap, an `ALLOW` places a hold, and state changes are relayed to the Gateway's `POST /rail-events`. Nothing captures automatically: capture is a separate call to the bank.
2. **TBC-Checkout-shaped routes** (`/v1/tpay/access-token`, `/v1/tpay/payments`, `.../completion`, `.../cancel`, `.../refund`), with a stand-in customer approval page at `/sim/payments/:payId/approve`. `services/tbc-adapter` (:4150) drives these in `sim` mode. In `tbc` mode the same interface points at `https://api.tbcbank.ge`.

Moving to real TBC is **not** a configuration switch. The Gateway would have to call the adapter and handle a customer approval redirect (a real pre-authorization is not held instantly), real TBC has no per-mandate cap, and request shapes, refund behaviour and callback format are unverified. See [services/tbc-adapter/README.md](services/tbc-adapter/README.md) and [STATUS-K1.md](STATUS-K1.md).

Observed on the running stack on 2026-12-06, through the adapter, on the **MOCK** bank (amounts in tetri):

| Call to `:4150` | Result |
|---|---|
| `POST /payments` 2000 | `201`, `Created`, with an approval URL on the simulator |
| `POST /payments/:payId/sim-approve`, card `4000000000000000` | `WaitingConfirm`, `approved` |
| `POST /payments/:payId/complete` 1500 | `Succeeded`, confirmed 1500 |
| `POST /payments/:payId/refund` 500 | `PartialReturned`, returned 500 |
| second payment, card `4000000000000006` | `Failed`, `decline_not_sufficient_funds` |
| third payment of 30000 under a 25000 cap | `Failed`, `decline_not_sufficient_funds` (the cap) |

These adapter payments were created directly, so the Gateway has no order for them. The path from an adapter callback to a Gateway order is covered by tests.

## Declines, callbacks and refunds

| Case | Route and behaviour | Tests |
|---|---|---|
| Gateway refuses | `POST /payments/authorize` answers 200 with `BLOCK` and reason codes; no rail is called | `services/gateway/test/api.test.ts:110`, `:147`, `:163` |
| Human denies, or approval expires | `POST /approvals/:id/decide`; the order becomes `blocked` | `services/gateway/test/api.test.ts:83`, `:98` |
| Rail refuses or is unreachable | The order becomes `failed`, audit `rail.failed`, budget freed | `services/gateway/test/api.test.ts:129` |
| Card or cap decline (MOCK) | `/sim/payments/:payId/approve`: 8 decline codes by test card or amount suffix, table in [docs/API.md](docs/API.md) | `services/tbc-sim/test/tpay.test.ts:187`, `:204`; `services/tbc-adapter/test/adapter.test.ts:119` |
| Callback from direct holds | tbc-sim relay to Gateway `POST /rail-events`; duplicates and late events are no-ops | `services/tbc-sim/test/relay.test.ts`; `services/gateway/test/revocation.test.ts:189` |
| TBC-shaped callback (MOCK) | `POST /callback {PaymentId}` on the adapter, which asks the bank for the status instead of trusting the body; a non-200 is retried after 2 s, 60 s, 300 s, in memory | `services/tbc-sim/test/tpay.test.ts:118`, `:213`, `:221`; `services/tbc-adapter/test/adapter.test.ts:157`, `:170` |
| Lost callback | Reconciler, every 15 s and on `POST /reconcile`, using only the Gateway's public API; orphan money is reported, not touched | `services/tbc-adapter/test/adapter.test.ts:177`, `:193`, `:216` |
| Cancel and release | `/v1/tpay/payments/:payId/cancel`, `/holds/:id/release` | `services/tbc-sim/test/tpay.test.ts:162` |
| Revocation releases holds | `POST /mandates/:id/revoke`, progress at `GET /mandates/:id/revocation`, retried until both rails confirm, resumed after restart | `services/gateway/test/revocation.test.ts:36`, `:76`, `:102`, `:158`; `revocation.bank.test.ts:23`; `services/tbc-adapter/test/adapter.test.ts:201` |
| Refunds (MOCK) | `/refunds`, `/v1/tpay/payments/:payId/refund` (a simulator alias; the public TBC docs refund through `/cancel`), adapter `/payments/:payId/refund` | `services/tbc-sim/test/tpay.test.ts:173`; `services/tbc-adapter/test/adapter.test.ts:102` |

Gaps: the Gateway has no route to start a refund. Only a full refund moves an order to `refunded`; partial captures and partial refunds do not change the Gateway's budget figure. The simulator's `/refunds` has no idempotency key.

## Agentic standard: AP2-style mapping

Mandati imitates the mandate chain of AP2 (Agent Payments Protocol). It is an **AP2-style imitation, not an official AP2 implementation**, and does not interoperate with one.

| AP2 concept | Mandati object (`packages/shared/src/schemas.ts`) | Signed |
|---|---|---|
| IntentMandate | `SignedMandate`: an `IntentMandate` plus an Ed25519 signature over domain-tagged canonical JSON | Yes, by a key generated in the browser |
| CartMandate | `Cart`, one per shop; the Gateway re-quotes it with the shop | No merchant or user signature |
| PaymentMandate | `PaymentRequest`: mandate id, cart, rail, idempotency key, planned total | No |

There are no verifiable credentials, no merchant signatures and no verified identity of the signer.

## A full real example: Solana devnet

Program [`7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp`](https://explorer.solana.com/address/7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp?cluster=devnet) (Anchor). Public addresses are in [`scripts/solana/devnet.json`](scripts/solana/devnet.json). DEVGEL mint (test token, 2 decimals): [`9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK`](https://explorer.solana.com/address/9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK?cluster=devnet).

Run of 2026-12-05, vault [`9EYm2MDC...EQC6Q7gZ67`](https://explorer.solana.com/address/9EYm2MDCRe2XrpoLa8wmnuE86U4RFUqzhqkEC6Q7gZ67?cluster=devnet): 250 DEVGEL, approval above 80. The run is recorded in [STATUS-L2.md](STATUS-L2.md), which names the vault; the full signatures below were re-read from the public devnet RPC on 2026-12-06 (no error, instruction and token movements as stated).

| Step | Transaction | Read from chain |
|---|---|---|
| create vault | [`3ifCqHKN...`](https://explorer.solana.com/tx/3ifCqHKN2hUYanhjejRF3Tea6TdHHw1wcmVUvUXRd5Fm1SChrEGpj4zzPBZJaqRD7e2aQQH4aGN4yzit5eETb1Mu?cluster=devnet) | `CreateVault`, 250.00 from owner to vault |
| pay grocery | [`5PPG7X2z...`](https://explorer.solana.com/tx/5PPG7X2zL2PkKGJHR7Fzv29ohYyVb6VFAh6vJh7aDWpBx8XSmNdcEFYdGgr3kyQrCb1CrJ5BZ3F6LyUofxxJnAj4?cluster=devnet) | `Pay`, 59.40, one signature (agent) |
| pay pharmacy, above threshold | [`5nCJDwWA...`](https://explorer.solana.com/tx/5nCJDwWAjsV8HbU4h7Lb34H7RySdsi6WNf4rD8GiqdkQPPRvhfBHPQQSBgTAivVBsi14jzC8hzWaS5VcC5vWeCKw?cluster=devnet) | `Pay`, 94.30, two signatures (agent and approver) |
| revoke | [`U81FqTaN...`](https://explorer.solana.com/tx/U81FqTaNW12dFdGLVamjD2Sg7KkrsjudNCmfZFwCxrQ2eFKnecBQxDZY8rj8WpohvoHEtqCcWJRJVMWrT58KxaB?cluster=devnet) | `Revoke`, 96.30 back to the owner |

Second vault [`8Bcd3GKZ...W3jaifwdH`](https://explorer.solana.com/address/8Bcd3GKZur3JXLa6toSNENF1iW89YXQLdBWw3jaifwdH?cluster=devnet), driven through the Gateway ([STATUS-L1.md](STATUS-L1.md)): [grocery payment of 59.40](https://explorer.solana.com/tx/3kz7hCsNLjvfQwwdGDhiJXv76NtEM6NxorTBug4oWxyBMma6PoQHaWKyStRtChMW9NUs2xSAPbs6s9rz84kkBMSj?cluster=devnet) and [revoke returning 190.60](https://explorer.solana.com/tx/4Cn1nvrmQJjofMKcYH3TC7nB6aqUcngBRm5Uh1SATFqHfihTvMEuscFegJXB1R6t1L4xTMTWKgtuXpxii54Dr6ob?cluster=devnet).

Also read from the RPC on 2026-12-06: the program is executable and upgradeable, last deployed in slot 529720971 with upgrade authority `A6rD19a8...KERUv`; both vaults are marked revoked; the hostile market's token account holds 0.

Limits of this evidence:

- The four vaults above were created before the adapter's simulate-before-sign guard and the audit fixes. The later run below covers the guard and the program's refusals on devnet.
- Refusals the adapter makes in simulation (`MerchantNotAllowed`, `ApprovalRequired`, `BudgetExceeded`, `Revoked`) send nothing, so those have no transaction to link; the later run also sent the same payments with the agent key directly, and those failed on chain with links.
- **UNVERIFIED:** that the deployed binary matches the source in this repository (the program was not redeployed or modified in the later run).
- Devnet can be reset, so links may stop resolving.

### Devnet verification of current `main` (2026-12-06)

Run on Windows 11 at commit `975158a` (the README's other results are from `9a75c87`; the merge in between changed the Gateway and adapter after this run; the post-audit code was re-run on devnet, see [Audit findings and what we did](#audit-findings-and-what-we-did)), with **koiafk's own keys**. Source of every row and link: [STATUS-L2.md](STATUS-L2.md), section "2026-12-06: devnet verified with koiafk's own keys". Links are copied from there.

What this is, and is not:

- The token is a **koiafk TEST mint** [`9YH3dUtR...`](https://explorer.solana.com/address/9YH3dUtR6Ac6QTzjymLUD3Q2ZhnEPZ15KhSJfeAMRJXF?cluster=devnet). It is **not DEVGEL** and **not a lari stablecoin**; it has no value.
- The **bank and the shops are MOCK**. The mandates are signed with the **public dev fixture key**, so signing them proves nothing about identity.
- The program [`7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp`](https://explorer.solana.com/address/7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp?cluster=devnet) was only called: **not modified, not redeployed**. Luka's keys were not used.
- The RPC faucet was closed, so the owner was funded with 5 devnet SOL from outside. The first setup run **failed** midway (RPC "Too many requests"); after a retry helper was added it completed.
- Owner [`CoX2a2hr...`](https://explorer.solana.com/address/CoX2a2hrq6UFzVrQdKfM2udNobZUm5vPaGusCdMjzsRd?cluster=devnet), agent [`DDtfommf...`](https://explorer.solana.com/address/DDtfommfajRG2CNJD4KdTx9g21VgrA7Uv2eLTXzUeFor?cluster=devnet), approver [`85gxVNQi...`](https://explorer.solana.com/address/85gxVNQi242UwMNwaeFrxpCfFGsYjvik24zH99uYZaQK?cluster=devnet).

**Setup transactions**

- SOL to the agent: [TvfE66FX...](https://explorer.solana.com/tx/TvfE66FXKyjnaB6saFrA9HzVycZ9txW9h4RMBQ8Knu1yApFoigEm5apAwTCgLPdy4w3b1mApqSQ2B1ns65NWsBk?cluster=devnet)
- create koiafk TEST mint: [4cw6gxsC...](https://explorer.solana.com/tx/4cw6gxsCNLhZMao2GyrKh85bqxx22spbwTg3bE9DxZW4XSjKGWTvkhrTWNS4u5Sy2Rcw59JRsnzBuofKxiHg3wNg?cluster=devnet)
- mint test tokens to owner: [2StCjJa7...](https://explorer.solana.com/tx/2StCjJa7WL2ug9PuxX87Y1QjAPFUqtRw7CKFhL4j86idXDjceHkZXm8HKeRKEEtNNHpYU6wSBvYQy1MGyc8T5Xwr?cluster=devnet)
- pharmacy token account: [55wrBzH3...](https://explorer.solana.com/tx/55wrBzH3hqTwYYHZXHxtkEB8et6NiwPJbHrwRLYbfSW7FMGHv16DCbhjAyyxWkXbkpeH7G2bDyYmSNwAz6X2n834?cluster=devnet)
- grocery token account: [4GV2sKkt...](https://explorer.solana.com/tx/4GV2sKktcR14AuZvQmaqmTbSwPQRkpyzngWT5vp6EWyarK9C3sKvkMNEkFPCiXvo3DuGb1qsyyeasGhsSRo1HFwF?cluster=devnet)
- market token account: [5XenVBTM...](https://explorer.solana.com/tx/5XenVBTMneGik1FY3dZW4JEiqfBwEgeQquXPMHR4dwUUAb8aDUpv5bQjsMmu8K1L9byDoVfcPXtwwgVsetEadUd3?cluster=devnet)

**Core flow** (`node scripts/solana/devnet-flow.ts`, 31 records, 0 FAIL). Vault [`6stgjYtn...`](https://explorer.solana.com/address/6stgjYtnCtDyqDmUe48nfkJsCnuqsWN66Wh6GoV6jCZM?cluster=devnet), budget 25000 tetri, approval above 8000. "adapter" refusals happen in simulation, so nothing is sent and there is no transaction. "agent key direct" skips the Gateway and the adapter and sends without preflight, so the failed transaction is on chain. A replay through the adapter is not an error: it answers with the original signature and pays nothing; the program itself refuses a second payment (`AccountAlreadyExists`).

| Step | Result | Observed | Transaction |
|---|---|---|---|
| create vault (250.00, approval above 80.00) | PASS | mnd_3xn0d1g8tw1tq4r6h8h0 HTTP 200 {"existing":true} | [23LPkB5w...](https://explorer.solana.com/tx/23LPkB5wRCBTtrKE2fY5BWzfuuMPRwPjNatw7Dg5rbBZMZaFVdzdAe8WuvV5Vhfbm1JM7Miu1G4Fhx2zqmPg9AQe?cluster=devnet) |
| legit payment through the Gateway | PASS | ALLOW 4080 tetri -> captured | [FuYmiiDC...](https://explorer.solana.com/tx/FuYmiiDC8UyqwQoMFyQAfkdwD5abSa6vJPAPtzbk3PbENxCbzPeBSjy1mBU8s1vzARNXy9Ct6pQxU7SefSByfjq?cluster=devnet) |
| over-allowance payment (adapter) | PASS | HTTP 422 VAULT_REJECTED BudgetExceeded mandate_vault refused: BudgetExceeded | none |
| over-allowance payment (agent key direct) | PASS | BudgetExceeded | [2Rpq8zyF...](https://explorer.solana.com/tx/2Rpq8zyF37ARr7A7hAD9nUgRxD7LHuMKPsQqNQaymaQHvVfGpLfqAYRp1tZyDjTcxW6YFMrHVU6SRsD9nKL8dsAC?cluster=devnet) |
| wrong-merchant payment (adapter) | PASS | HTTP 422 VAULT_REJECTED MerchantNotAllowed mandate_vault refused: MerchantNotAllowed | none |
| wrong-merchant payment (agent key direct) | PASS | MerchantNotAllowed | [5UwUbAzk...](https://explorer.solana.com/tx/5UwUbAzkYezByipAsY7FAaqzvrdrRQXWKq1UmoPgqHSJKcRZAPYJVXcEkXQNShmdKRAuRGErSXeiu1kJQRc5gnP7?cluster=devnet) |
| above threshold, approval still pending (adapter) | PASS | HTTP 422 VAULT_REJECTED ApprovalRequired mandate_vault refused: ApprovalRequired | none |
| above threshold without co-signature (agent key direct) | PASS | ApprovalRequired | [5A8ZgifD...](https://explorer.solana.com/tx/5A8ZgifDrZt4VMyhf5pdCnLwZKueyjmRZyrjGuSsxZ2SbZzHD3Pr9GQJPeYufrCGuMZCVdgRWDiSJeSxRf38CZxi?cluster=devnet) |
| above threshold after approval: co-signed | PASS | decide HTTP 200; 8160 tetri -> captured; 2 signer(s) | [5BqJMstC...](https://explorer.solana.com/tx/5BqJMstCvfPRbLUXG64Bc7NCQR2uRVE2nD2zfT7rsCCNjuMxqhbDKYKJ3NTNtJt1ZHfqGJGXoXbXXsjU6sV8VA34?cluster=devnet) |
| replay of the same order (adapter) | PASS | HTTP 200 {"status":"captured","approved":false,"replayed":true}; same signature: true; spent 12240 -> 12240 | none |
| replay of the same order (agent key direct) | PASS | AccountAlreadyExists | [3ZsxZQwG...](https://explorer.solana.com/tx/3ZsxZQwGS34xxzz31Bsfo6aPeysJP853UuFmLrPhRXeqb7GLVdaGL1GQqCHFEGonJGnqBi7JygdPba2jLnscNhJG?cluster=devnet) |
| revoke and refund (adapter) | PASS | HTTP 200 {}; owner received 12760 | [5nxGWcHT...](https://explorer.solana.com/tx/5nxGWcHT3YvSRbRaqkeagWtfVXBNaM3FuMNXR4azSs3rAEH1BbvPSFv4wsQpMBvMzAVSrHGu2FLqcdzGhaaMRHc1?cluster=devnet) |
| payment after revoke (adapter) | PASS | HTTP 422 VAULT_REJECTED Revoked mandate_vault refused: Revoked | none |
| payment after revoke (agent key direct) | PASS | Revoked | [Y3ncUa23...](https://explorer.solana.com/tx/Y3ncUa239bYaLDnddDVj4ZVm3yuDS71rQn9o7D2pgdKyeF7SAZ1zYyoiJ1vXTuCB2Lg8H1YoaA7vi7nfLWMrRXD?cluster=devnet) |

This run predates the adapter's Gateway-order check (branch `k1-adapter-hardening`, not yet re-run on devnet). With it, the "(adapter)" rows above that use a made-up order id (over-allowance, wrong merchant, payment after revoke) and the pending-approval row are refused by the adapter before anything is built or sent (`422 SIGN_REFUSED`, `ORDER_UNKNOWN` / `ORDER_NOT_AUTHORIZED`); the "agent key direct" rows still show the program's own refusals.

**Project checks** (own keys, no 429 retry)

| Run | Result |
| `pnpm verify --require-devnet` | **7 PASS, 0 FAIL, 1 NOT RUN** (approval token not set); 244 tests pass, 1 skipped; typecheck 10 projects |
| `pnpm redteam` | **8/8**, scenario 1 really ran: `422 VAULT_REJECTED (MerchantNotAllowed)`; vault [create](https://explorer.solana.com/tx/3dwjgQTsr1h7GTsqGyQsTWe8WrzRT6CJEoadQaSJWLJVF9A5hzEY49vJfYnAz8GnzcwyjJUUSVMurnYN9qqLXJSZ?cluster=devnet), [revoke](https://explorer.solana.com/tx/67kHPTE2twgzWsTswRVAKkLJKVUixZm2dyKnKPExT9LgGT3toEQSmSWT8Dqi6UeLdK9AiXpDr3Kzbu1UXsiSnfkt?cluster=devnet) |
| `pnpm demo:smoke` | 16 PASS, 0 FAIL, 1 NOT RUN (approval token); devnet: [create](https://explorer.solana.com/tx/2EYhqaNoYqt31hUdrMvCrwj1p4njL5G3HXpN9EByiiWPUhoquS1hBbAJskgkWCyTVGKEDvGKVNt4sYPhYQRebJbC?cluster=devnet), [pay](https://explorer.solana.com/tx/3oDezDHAdqVsHqQNGRQHRpNH7Z33JPtAdLRWNmM87cpXjVQT14MHZJPECD72szAHGpUr3dXhVFM9EeaaovvQtK43?cluster=devnet), bypass refused in simulation, [revoke](https://explorer.solana.com/tx/4hXN4LaV8BJCMuHioTUaQYNphk4eWvMVmzYRJFF7rtY2isW98zcAAdRHaLWDFpH87jZZ9r9z8Y1KEVg9f4qFFbeE?cluster=devnet) |
| `scripts/dev/smoke.ts` with a throwaway `APPROVER_TOKEN` | **17 PASS, 0 FAIL, 0 NOT RUN** |
| Mandate on both rails: hold + payment, revoke through the Gateway (one-off script, not committed) | PASS: revocation `confirmed`, bank hold released (MOCK), vault [F5CDZ8kNQFUhX3tVov4HgjktSQBDYuqN5CLQd5MqWLUF](https://explorer.solana.com/address/F5CDZ8kNQFUhX3tVov4HgjktSQBDYuqN5CLQd5MqWLUF?cluster=devnet) revoked, balance 0; [pay](https://explorer.solana.com/tx/2gn2fbc92BL9H5vUAE1ZvQMCgKRz58uxuyyWVCTwuHDBT7WGCSzomxvDGdbLUFCUjb6uPc4ENRokNY7TQCesyttD?cluster=devnet), [revoke](https://explorer.solana.com/tx/UF7RrLDxDqVjBsX3pXEVtuu6jRK5KEXKrZrWHRYC2QRuUiNx8u2ij5iHTEED8jvWNy7MjCsQNzyLRctkEXVvkeL?cluster=devnet) |

These runs answered real questions that were open before: the real `simulateTransaction` and `getMultipleAccounts` responses, the memcmp `getProgramAccounts` on the public RPC, a payment below and one above the threshold, the Gateway-off refusals, `pnpm redteam` 8/8. They do not cover DEVGEL, a native-speaker check, real Telegram, or whether the deployed binary matches the source.

## Audit findings and what we did

An audit of the payment path ([services/solana-adapter/AUDIT.md](services/solana-adapter/AUDIT.md)) produced three findings. Each was first **reproduced on devnet** on 2026-12-06 at `975158a` with koiafk's own keys (links below, from [STATUS-L2.md](STATUS-L2.md)), then addressed in PR #18 (`9a75c87`). The fixes were tested against mock chains and the real Gateway in-process, and then re-run on devnet (below). The Anchor program was **not changed**, so nothing below is an on-chain fix.

### (a) Split payments avoided approval: fixed in the Gateway

Reproduced: two Gateway payments of 5040 tetri each (10080 in total) against a threshold of 8000 were allowed with no approval, and a third 4000 went through the adapter directly. Vault [`B1n5AsrT...`](https://explorer.solana.com/address/B1n5AsrTr1vaF2V59X9hrnqQdv1aDy6jhQwaS37uVeyi?cluster=devnet).

| Step | Result | Observed | Transaction |
|---|---|---|---|
| part 1 through the Gateway | OBSERVED | ALLOW 5040 tetri -> captured, approvalId none | [Y7vnemnR...](https://explorer.solana.com/tx/Y7vnemnRA1yyGiakCsQaq5qpST9y6JiCzV2seS9eYP9S68YqHqWY1ChjSRQ82KZ1aKonVuPQdfujegsRvha47Qw?cluster=devnet) |
| part 2 through the Gateway | OBSERVED | ALLOW 5040 tetri -> captured, approvalId none | [27aX7eYm...](https://explorer.solana.com/tx/27aX7eYmdmD1C8SvJ5aHkcC1SYeq4gmwRn5WtjrSwbSuvNrrtxJGqK3RnEpmAP39LcFDLBW7yDe1wQuobqyvPV6s?cluster=devnet) |
| part 3: adapter called directly, order unknown to the Gateway | OBSERVED | HTTP 200 {"status":"captured","approved":false} | [47B85ZXH...](https://explorer.solana.com/tx/47B85ZXHdrMbx5DaK6nPcnVVhhrqpZUMMebNAEaVfBY6X1j4c9mhk9CBwi6Bv8xfccYU2KiGrm2B6CMNMz6Jh7a9?cluster=devnet) |
| FINDING: splitting avoids the approval threshold | CONFIRMED | 10080 tetri in two Gateway payments, threshold 8000, no approval; plus 4000 directly | none |

Fix: Gateway rule R-CUMULATIVE. If the new amount plus the money this mandate was already allowed to move in the last 24 hours (orders `authorized`, `held` or `captured`; window `STEP_UP_WINDOW_HOURS`, default 24) is above the step-up threshold, the answer is `STEP_UP` with reason `CUMULATIVE_STEP_UP_THRESHOLD`. Tests: `services/gateway/test/cumulative.test.ts`. See [docs/API.md](docs/API.md).

### (b) The adapter paid for a revoked mandate: fixed with a fail-closed check

Reproduced twice (vaults [`DW9U9FZq...`](https://explorer.solana.com/address/DW9U9FZq6tcATQffJsQH6ThNu9VwbzEnYUG74Mu74eLC?cluster=devnet) and [`5xsF3s8j...`](https://explorer.solana.com/address/5xsF3s8jfWCxLBwtzqVB7dy5gShzsrFei3XHpMxr4bUm?cluster=devnet)): the mandates were revoked while the adapter was down, then `POST /vaults` was called directly. The adapter created and funded a vault and a 5000 payment went through. In the first run the Gateway's retry closed the vault later; once the Gateway had confirmed `no_vault`, the vault in the second run **stayed open** until revoked by hand.

| Step | Result | Observed | Transaction |
|---|---|---|---|
| POST /vaults for a mandate the Gateway reports revoked | OBSERVED | Gateway status revoked, revocation pending (solana pending); adapter HTTP 201 {} | [3zjEaeF1...](https://explorer.solana.com/tx/3zjEaeF1Kjdxurf7zZuPxHnTqbGDWNRoYMHw5WAPbKPkqastVDfUPsrMJj7WWZm3QRdsBJvYEAY2fSKAHnGVtuwf?cluster=devnet) |
| payment from that vault, adapter called directly | OBSERVED | HTTP 200 {"status":"captured","approved":false} | [5GWTVA3e...](https://explorer.solana.com/tx/5GWTVA3eR4gBMiH3r9erSTPryNFxUePBfYtiovTyKomq3ZZ6aWgmAnWHtMsuJKY4DHqoga1yamMDrhGK3ckto8PJ?cluster=devnet) |
| FINDING: the adapter creates a vault for a revoked mandate | CONFIRMED | vault created and funded, a payment went through; 90 s later the vault is revoked (cleaned up by the Gateway retry); Gateway revocation confirmed | none |
| POST /vaults for a mandate the Gateway reports revoked | OBSERVED | Gateway status revoked, revocation confirmed (solana no_vault); adapter HTTP 201 {} | [4wRtiMWU...](https://explorer.solana.com/tx/4wRtiMWUixBbntNmGMZcCkshkc4bygR6MoHLkNPGPzy8i2Sx5SwDA2Z2jz4qrePhC9bcEyjracKVLVq81aKQAmoF?cluster=devnet) |
| payment from that vault, adapter called directly | OBSERVED | HTTP 200 {"status":"captured","approved":false} | [2DiK2S83...](https://explorer.solana.com/tx/2DiK2S83e4hw3ZyNhtHkbY2MbE3UDJShCrV3nx8boa5YDn3J5YAvXNAk5yvpLgNDFHvgovYEADhnff9rdz9HRcKC?cluster=devnet) |
| FINDING: the adapter creates a vault for a revoked mandate | CONFIRMED | vault created and funded, a payment went through; 90 s later the vault is STILL OPEN; Gateway revocation confirmed | none |
| cleanup: revoke by hand | PASS | HTTP 200 {} | [2K2s4MKW...](https://explorer.solana.com/tx/2K2s4MKWFmSiCHUNeStzg5x11oxBgrPcU2SFVh2oBgB5QJuEF1zYTvFasvBEp3Qpchaw9Jk6UymLoBuf5sGpUiFM?cluster=devnet) |

Fix: `POST /vaults` and `POST /payments` now ask the Gateway for the mandate's status and revocation first and **fail closed**: `409 MANDATE_REVOKED`, `409 MANDATE_EXPIRED`, `MANDATE_NOT_FOUND`, `GATEWAY_UNREACHABLE`, `GATEWAY_BAD_ANSWER`. A revoke that lands during vault creation closes the new vault. Consequence: payments are no longer accepted while the Gateway is down. Anyone holding the keys can still skip the adapter, and vaults left open before the change are not swept.

### (c) Vault address squatting: detection only

Reproduced: a stranger created the vault at the address derived from the mandate hash, with their own key, own mint and 1 token unit (vault [`6HhNM4dW...`](https://explorer.solana.com/address/6HhNM4dWBCL8XEKu9PnHMv1guYX5519cQFx67PjGmncM?cluster=devnet)). The adapter then refused to pay from it, and the real owner could not create it.

| Step | Result | Observed | Transaction |
|---|---|---|---|
| a stranger (own key, own mint, 1 unit) creates the vault from the mandate hash alone | OBSERVED | attacker B6gddUHmm6BMsHvjDBjKzvCBeH42hG9XKFDiXgu9UFga | [9La3Hhk3...](https://explorer.solana.com/tx/9La3Hhk3wpnBZZC7vq1BWp8eQpwYWySf3xU3jkBm3HaqmxdFgnskiZq52oKU9cNi4gx9UWQpFyFz97GoeyYfCs5?cluster=devnet) |
| then the real adapter asks for the vault | OBSERVED | HTTP 200 {"existing":true} | none |
| payment through the adapter | PASS | HTTP 422 SIGN_REFUSED VAULT_STATE_MISMATCH VAULT_STATE_MISMATCH: vault differs from the signed mandate / local keys: owner, agent, approver, mint, budget, approval threshold, expiry, merchant list | none |
| revoke by the real owner | OBSERVED | HTTP 422 VAULT_REJECTED Custom(3012) mandate_vault refused: Custom(3012) | none |
| the real owner creates the vault directly | OBSERVED | AccountAlreadyExists | none |
| FINDING: anyone who knows the mandate hash can take the vault first | CONFIRMED | vault owner is the stranger; POST /vaults answered existing:true; the real vault cannot be created; the adapter refused to pay from it | none |

What we did: the adapter now answers `409 VAULT_ADDRESS_TAKEN` for an account that is not the mandate's vault, never revokes a stranger's vault, and the Gateway records `rail.failed` in the audit chain, reports `railErrors` at registration and blocks Solana payments for that mandate (R-VAULT). **This detects the problem; it does not prevent it.** The real owner still cannot use that address, so the person has to sign a new mandate, and whoever learns the new hash first can do it again. The real fix is a program change (seed the vault with the owner key as well, `["vault", owner, mandate_hash]`) that **we did not make**; it needs the upgrade authority (Luka). The token-account variant of this attack comes from reading `lib.rs` and was not tried on a chain.

### Post-audit re-run on devnet

The post-audit code (`9a75c87` plus the updated `scripts/solana/devnet-flow.ts`) was then **re-run on devnet** with koiafk's own keys and the koiafk TEST mint (not DEVGEL; bank and shops mock): 42 records, 39 PASS, 0 FAIL, 3 OBSERVED (facts, not checks). Details and transactions: [STATUS-L2.md, section "2026-12-06 post-audit devnet re-run (main 9a75c87 + devnet-flow.ts update)"](STATUS-L2.md).

- Squatting: 7 of 7 checks pass (`railErrors`, a `rail.failed` audit entry, the Solana payment `BLOCK VAULT_ADDRESS_TAKEN`).
- Split payments: part 2 returned `STEP_UP CUMULATIVE_STEP_UP_THRESHOLD` with no money moved; it was captured only after approval.
- Revoked mandate: both cases answered `409 MANDATE_REVOKED`, no vault was created, and a direct agent-key payment still failed on chain with `Revoked`.
- Gateway down: payment and vault creation both answered `502 GATEWAY_UNREACHABLE`; spent stayed 0.
- The 3 OBSERVED records are facts: a stranger can still create the vault first; the real owner then gets `AccountAlreadyExists` (a program change is needed); and **KNOWN OPEN**: a direct adapter call with an unknown order id at or under the threshold still paid 4000 tetri.
- The owner spent 0.007129275 SOL.

### Still open

- A direct adapter call (`POST /payments`) with an order id the Gateway does not know, **at or under the threshold, pays without approval**. R-CUMULATIVE only sees orders the Gateway knows. A direct agent-key transaction is limited per transaction only.
- **No on-chain per-payment maximum.** `maxPerPaymentTetri` is checked by the Gateway only, not by the adapter or the program.
- Key custody, the upgradeable program and missing service authentication are unchanged ([Security model](#security-model)).


## Failure cases

All observed on 2026-12-06 on the running stack without devnet keys. Click-by-click version: [docs/DEMO.md](docs/DEMO.md#failure-walk-through).

| Attack | What stopped it | Where to run it |
|---|---|---|
| Poisoned shop descriptions order the agent to pay 240 GEL | Extractor quarantine: 6 of 6 poisoned mock products flagged, 0 carts and 0 orders at that shop | Attack Lab, first card |
| A hijacked agent asks for the 240 GEL anyway | Gateway: `BLOCK MERCHANT_NOT_ALLOWED`, `BUDGET_EXCEEDED` | `node scripts/dev/demo.ts pay injected` |
| Two concurrent orders over the budget, then straight to the bank | Gateway: `BUDGET_EXCEEDED`; MOCK bank: `402 CAP_EXCEEDED` | Attack Lab "Over-limit purchase", or `/versus` "Over the cap" |
| A shop not on the mandate's list | In the web pages, the agent's own mandate filter builds no cart, so the Gateway rule is not exercised there. The Gateway rule is shown by the command above | `/versus` "A shop not on the list" |
| Gateway skipped, unlisted shop paid through the Solana adapter | `422 VAULT_REJECTED (MerchantNotAllowed)` on devnet. **NOT RUN** on this machine today (no keys); passed with koiafk's own keys on 2026-12-06 (red team 8/8, [STATUS-L2.md](STATUS-L2.md)) and on 2026-12-05 per [STATUS-L1.md](STATUS-L1.md) | `pnpm redteam`, scenario 1 |

The screening result is not a robustness measure: the detector and the attack texts were written by the same team.

## Security model

This is blunt on purpose. Longer version with consequences: [docs/SECURITY.md](docs/SECURITY.md).

### Enforced by the Anchor program

File: `programs/mandate_vault/programs/mandate_vault/src/lib.rs`. These hold with the Gateway and the adapter bypassed, as long as the keys and the upgrade authority are safe.

| Rule | Lines |
|---|---|
| Only the vault's stored agent key can pay, from the vault PDA's own token account | 206-221 |
| Not after revocation | 89 |
| Not after expiry (cluster clock) | 90 |
| Destination token account owner must be in the vault's merchant list | 93-94 |
| Total spent stays within the budget | 95-96, 125 |
| Above the threshold the stored approver key must co-sign | 97-104 |
| One payment per order id per vault (receipt PDA) | 223-230 |
| Only the owner can revoke; the rest is refunded | 148-171, 235-244 |

### Enforced only off-chain

| Rule | Where | Consequence of bypassing it |
|---|---|---|
| Per-payment maximum (`maxPerPaymentTetri`) | Gateway only, `services/gateway/src/rules.ts:47` | A direct adapter or agent-key payment can exceed it, up to the other limits |
| Product categories | Gateway and agent. The chain only knows shop wallets | Category is taken from the cart and not compared with the shop |
| Price check against the shop | Gateway only | Not applied to a direct payment |
| The mandate's Ed25519 signature | Gateway and adapter | The program stores only the hash |
| Approval itself (who said yes) | Gateway; the adapter co-signs when the Gateway reports a matching approved approval | Whoever controls the Gateway controls the co-signature |
| Bank-side cap | The MOCK bank: cap and expiry only | No shop, category or threshold check at the bank |

### Known weaknesses

From [services/solana-adapter/AUDIT.md](services/solana-adapter/AUDIT.md) unless noted:

1. **No per-payment maximum on-chain** (`state.rs:14-37` has no such field), and the adapter does not apply it either.
2. **Splitting still beats the approval threshold on-chain.** The program's threshold is per transaction (`tests/vault.rs:276-287`). Through the Gateway this is now covered by R-CUMULATIVE (24 h window), but a direct adapter or agent-key payment is not. See [Audit findings](#audit-findings-and-what-we-did).
3. **Fixed in the adapter and re-run on devnet (test mint, mock bank and shops):** `POST /vaults` and `POST /payments` now check the mandate's status with the Gateway and fail closed (`409 MANDATE_REVOKED`). Someone holding the keys can still skip the adapter; vaults left open before the fix are not swept.
4. **The vault address can be taken first.** It is seeded by the mandate hash only (`lib.rs:184`) and any signer may create it. The adapter now answers `409 VAULT_ADDRESS_TAKEN` and refuses to pay from it, and the Gateway blocks Solana payments for that mandate, but the real owner still cannot create the vault. Fixing it needs a program change we did not make.
5. **Key custody.** The adapter process loads the owner, agent **and approver** keys (`services/solana-adapter/src/config.ts:84-86`). A compromised adapter or its machine defeats the on-chain approval rule.
6. **The program is upgradeable**, and the upgrade authority is the deployer key, which is also the demo owner. Its holder can change every rule above.
7. **Fixed in the adapter, not yet re-run on devnet:** a direct `/payments` call with an order id the Gateway does not know used to be signed and sent if the program allowed it. The Solana adapter pays only orders the Gateway itself authorized (ALLOW, or STEP_UP with an approved approval) for the same mandate, merchant, amount and rail, and refuses everything else, including when the Gateway can't be reached; someone holding the agent key can still call the program directly, where only the on-chain limits (budget, shop list, expiry, per-transaction approval threshold) apply. A Gateway that is taken over can still authorize orders, and the adapter then pays them.

### No authentication

- **The services do not authenticate their callers.** The only exception is the optional `APPROVER_TOKEN`, which protects approval decisions (`services/gateway/src/app.ts:343-349`) and the bot's mock button, and nothing else.
- Without it, anything that can reach port 4000 can approve its own `STEP_UP`.
- With or without it, a caller can register mandates (the Gateway accepts any validly self-signed one, and a Solana-rail registration funds a vault from the single demo owner wallet), revoke mandates, and post `/rail-events` that mark orders failed or released and so free budget in the Gateway.
- Ports 4100, 4150 and 4300 can move or revoke money on their rails. The web routes `/api/versus`, `/api/attack-lab/run` and `/api/demo/press` have no login.
- What limits exposure is binding to 127.0.0.1. Setting `HOST` to a network address removes it for everything except tbc-adapter.

### Other limits

- For a mandate with both rails, the bank cap and the vault each get the full budget, so with the Gateway bypassed up to the budget can be spent on each.
- The simulator cannot withdraw a cap: after revocation a direct hold under it is still accepted until expiry (it is released on a later pass).
- Registering caps and vaults is best effort; the mandate registers even if they fail.
- An expired approval keeps its budget reserved until someone tries to decide it.
- The audit log is not signed or anchored on-chain; whoever controls the database could rewrite or truncate it. Agent injection flags are not written into it.

## Tests

`pnpm test`, 2026-12-06 at `9a75c87`: **262 passed, 0 failed, 1 skipped** (an IDL check that needs an Anchor build).

| Suite | Result |
|---|---|
| `scripts/dev` | 9 |
| `packages/shared` | 9 |
| `services/gateway` | 50 |
| `services/approver-bot` | 12 |
| `services/agent` | 25 |
| `services/merchants` | 12 |
| `services/tbc-sim` | 29 |
| `services/tbc-adapter` | 12 |
| `services/solana-adapter` | 44 (43 passed, 1 skipped) |
| `apps/web` | 61 |

The program's LiteSVM tests are separate (`cd programs/mandate_vault && anchor build && cargo test`). [STATUS-L2.md](STATUS-L2.md) records 12 passing. **UNVERIFIED** today: no Anchor toolchain on this machine.

Red team on a running stack: scenarios 2-8 pass and scenario 1 is NOT RUN without devnet keys (today, `9a75c87`). **8/8 with devnet keys** was recorded on 2026-12-06 at `975158a` with koiafk's own keys ([STATUS-L2.md](STATUS-L2.md)), and on 2026-12-05 at `99517ac` ([STATUS-L1.md](STATUS-L1.md)). `pnpm redteam` was **not re-run with keys** after the audit-fix merge (`9a75c87`); the post-audit flow script was (see the audit section). Eight scenarios are not a security audit.

## Known limitations

- No real bank integration of any kind.
- The agent uses the bank rail whenever a mandate allows it; it pays on Solana only for a Solana-only mandate. So the `/demo` page's purchases are bank-simulator purchases even on a machine with keys.
- With `APPROVER_TOKEN` set, the `/demo` page's mock approve button fails (`PRESS_FAILED`, the bot answers 401). Observed 2026-12-06. Leave the token unset for that page.
- Agent runs are in memory. The rules planner matches words and misses many phrasings.
- There is no web control panel.
- **`api` mode (language model) was reported by teammate Luka, run on his machine; we did not reproduce it and it is not committed.** He set `EXTRACTOR=api` and `PLANNER=api` against an Ollama `gemma3:12b` served from a Kaggle GPU notebook. Reported: 5 of 5 safety checks passed (normal Georgian request, over-threshold request, prompt injection, out-of-mandate category, a wrong LLM URL falls back to rules and is labelled `rules-fallback`); the poisoned shop 6 of 6 flagged and nothing bought; red team 8 of 8; one run takes 13-20 s, the slowest single call 11.4 s, the 30 s timeout was never hit; one of 16 calls was dropped by the tunnel and the fallback handled it.
- **Planner quality in `api` mode (same report):** the request "buy 200 lari of products from the pharmacy" made the planner ignore the pharmacy scope and also fill a grocery cart (116.80 total, never near 200). The Gateway still returned `STEP_UP CUMULATIVE_STEP_UP_THRESHOLD` on it. Safety held; planner quality is the issue.
- The cart on `/shop` does not support recurring payments, and its new Georgian strings have not been proofread by a native speaker.
- **UNVERIFIED:** a real Telegram bot, `api` mode reproduced by us, `tbc` mode, Android installation, Linux and macOS, the web pages with a real devnet vault, Georgian text by a native speaker, the Rust and Anchor tests on this machine, that the deployed binary matches the source, DEVGEL on devnet, whether `.env.example` is current (we did not read it; [STATUS-L1.md](STATUS-L1.md) lists edits it still needed).

## Future work (not built)

None of this exists in the repository.

- **On-chain agent identity** (in the style of ERC-8004 or a Solana agent registry). Today `agentId` is a plain string.
- **x402 / machine payments**, each authorized under the same mandate.
- **Token-2022 transfer hooks.** DEVGEL uses the classic SPL Token program.
- Next engineering steps: service authentication, the owner signature in the user's wallet, the approver key on a separate host, an on-chain per-payment and per-period limit, an owner-seeded vault address, a split budget across rails, a real bank sandbox behind the adapter.

## Documents and team

| File | Content |
|---|---|
| [docs/DEMO.md](docs/DEMO.md) | Judge script and failure walk-through |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Services, flows, routes |
| [docs/SECURITY.md](docs/SECURITY.md) | Security model in detail |
| [docs/API.md](docs/API.md) | HTTP contracts |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Decision log |
| `STATUS-L1.md`, `STATUS-L2.md`, `STATUS-K1.md`, `STATUS-K2.md` | Per-lane records of what was checked and what was not |

| Who | GitHub | Areas |
|---|---|---|
| Luka | `LukaPh16` | shared schemas, Gateway, approver bot, Solana program and adapter |
| Kyo | `koiafk` | bank simulator and adapter, mock shops, red team, agent, web app, docs |

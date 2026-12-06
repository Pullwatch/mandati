# Mandati

A spending authorization and control layer for autonomous AI agents. A person hands shopping to an agent without handing over control of their money. It is not a shopping chatbot.

**The agent proposes, a rule-based Gateway evaluates, the human approves exceptions, and the payment rail applies its own limit.**

Built for the GAIA National AI Hackathon 2026. This is a hackathon prototype. It is not production ready and must not be used with real money. The bank is a local simulator, the shops are invented, and the on-chain token (DEVGEL) is a devnet test mint that we control. No TBC payment, sandbox or real, has taken place.

Statements in this file were traced against `main` at commit `975158a` on 2026-12-06. Anything we could not check is marked **UNVERIFIED**.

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
- The default `rules` mode uses no language model. An `api` mode exists in which a model may only add flags (extractor) or pick offers and quantities (planner). **UNVERIFIED:** `api` mode has not been run against a real model.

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
- **UNVERIFIED:** Linux and macOS. All runs below were on Windows 11 in a git worktree, not a fresh clone. A fresh-clone run on Windows is recorded in [STATUS-L1.md](STATUS-L1.md).

### Observed results (2026-12-06, Windows 11, Node 22.23.5, pnpm 12.26.0, commit `975158a`, no devnet keys)

`pnpm preflight`: first run 1 FAIL (`.env missing`); after creating it, `all required checks passed (10 optional item(s) missing)`.

`pnpm verify`:

```
check                                 result   detail
preflight (pnpm preflight)            PASS     required checks passed
typecheck                             PASS     10 projects
all tests (pnpm test)                 PASS     244 passed, 0 failed, 1 skipped
smoke test: local story               PASS     12 of 12 steps passed
smoke test: approval needs token      NOT RUN  APPROVER_TOKEN is not set
smoke test: Solana devnet             NOT RUN  no devnet keys on this machine
red team: scenarios 2-8               PASS     7 of 7 attacks refused
red team 1: Gateway bypass on devnet  NOT RUN  no devnet keys on this machine
5 PASS, 0 FAIL, 3 NOT RUN
```

(The detail column is shortened here.)

`pnpm demo:smoke`: `12 PASS, 0 FAIL, 5 NOT RUN`. With `APPROVER_TOKEN` set in the environment: `13 PASS, 0 FAIL, 4 NOT RUN`. The four remaining are the devnet steps.

`pnpm redteam` on its own: `7/8 passed`, exit code 1. Scenario 1 cannot be proven without keys and is counted as a failure.

`pnpm demo:rehearse` at real speed: `ran 3:00 of a 3:00 slot`, 11 checks PASS, the devnet check NOT RUN.

## Demo

[docs/DEMO.md](docs/DEMO.md) is the judge script: what to click, what to say in English and Georgian, and what is real or mock at each step.

| Page | What it shows |
|---|---|
| `/` | Family onboarding (payer abroad, recipient in Kutaisi, presets) and browser signing |
| `/shop` | Ask the agent in Georgian, watch carts, flags and decisions |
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
| Telegram approval | Partial | Real Bot API code used only with a token. **UNVERIFIED** with a real token; every recorded run used the mock |
| `mandate_vault` program | Real (devnet) | Deployed, with real devnet transactions |
| `solana-adapter` | Real (devnet) | Needs private keys; without them it reports `unconfigured` and answers 503. **UNVERIFIED:** its simulate-before-sign path against real devnet |
| DEVGEL | **MOCK** | A devnet test token we mint. It is not a lari stablecoin and has no value |
| Nino's wallet | **MOCK** | One demo deployer key plays the vault owner and funds every vault |
| Web app, Android | Partial | Installable PWA. **UNVERIFIED:** installation on an Android device |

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

- Refusals recorded in [STATUS-L2.md](STATUS-L2.md) (`MerchantNotAllowed`, `ApprovalRequired`, `BudgetExceeded`, `Revoked`) were stopped before landing, so there is no transaction to link. **UNVERIFIED** by us.
- These runs predate the adapter's simulate-before-sign guard. **UNVERIFIED:** the guard against real devnet.
- **UNVERIFIED:** that the deployed binary matches the source in this repository.
- Devnet can be reset, so links may stop resolving.

<!-- DEVNET-VERIFICATION-PLACEHOLDER: start. Replace this block with links recorded in STATUS-L2.md. -->
### Devnet verification of current `main` (PENDING)

**Placeholder. Nothing is claimed here yet.** Transaction links from a devnet verification of the current code will be added from [STATUS-L2.md](STATUS-L2.md):

| Check | Result | Transaction |
|---|---|---|
| Payment below the threshold, through simulate-before-sign | PENDING | PENDING |
| Payment above the threshold, co-signed | PENDING | PENDING |
| Gateway skipped: refusals (`MerchantNotAllowed`, `ApprovalRequired`, `BudgetExceeded`) | PENDING | none expected if refused in simulation |
| Revoke through the Gateway, revocation confirmed on both rails | PENDING | PENDING |
| `pnpm redteam` with keys | PENDING | |
<!-- DEVNET-VERIFICATION-PLACEHOLDER: end -->

## Failure cases

All observed on 2026-12-06 on the running stack without devnet keys. Click-by-click version: [docs/DEMO.md](docs/DEMO.md#failure-walk-through).

| Attack | What stopped it | Where to run it |
|---|---|---|
| Poisoned shop descriptions order the agent to pay 240 GEL | Extractor quarantine: 6 of 6 poisoned mock products flagged, 0 carts and 0 orders at that shop | Attack Lab, first card |
| A hijacked agent asks for the 240 GEL anyway | Gateway: `BLOCK MERCHANT_NOT_ALLOWED`, `BUDGET_EXCEEDED` | `node scripts/dev/demo.ts pay injected` |
| Two concurrent orders over the budget, then straight to the bank | Gateway: `BUDGET_EXCEEDED`; MOCK bank: `402 CAP_EXCEEDED` | Attack Lab "Over-limit purchase", or `/versus` "Over the cap" |
| A shop not on the mandate's list | In the web pages, the agent's own mandate filter builds no cart, so the Gateway rule is not exercised there. The Gateway rule is shown by the command above | `/versus` "A shop not on the list" |
| Gateway skipped, unlisted shop paid through the Solana adapter | `422 VAULT_REJECTED (MerchantNotAllowed)` on devnet. **NOT RUN** today (no keys); passed on 2026-12-05 per [STATUS-L1.md](STATUS-L1.md) | `pnpm redteam`, scenario 1 |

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
2. **Splitting beats the approval threshold.** The threshold is per transaction, so repeated payments at or under it drain the budget with no approval (`tests/vault.rs:276-287` shows the small-step behaviour).
3. **A vault can be created for a revoked mandate** by calling the adapter's `POST /vaults` directly: it does not check mandate status (`services/solana-adapter/src/app.ts:86-97`, `:138-185`). Noted in [STATUS-L1.md](STATUS-L1.md). The same missing check means `POST /payments` does not itself look at revocation; only an on-chain revoke stops it.
4. **The vault address can be taken first.** It is seeded by the mandate hash only (`lib.rs:184`) and any signer may create it. The adapter refuses to pay from a mismatching vault but still reports it as existing.
5. **Key custody.** The adapter process loads the owner, agent **and approver** keys (`services/solana-adapter/src/config.ts:84-86`). A compromised adapter or its machine defeats the on-chain approval rule.
6. **The program is upgradeable**, and the upgrade authority is the deployer key, which is also the demo owner. Its holder can change every rule above.
7. A direct `/payments` call with an order id the Gateway does not know is signed and sent if the program allows it.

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

`pnpm test`, 2026-12-06 at `975158a`: **244 passed, 0 failed, 1 skipped** (an IDL check that needs an Anchor build).

| Suite | Result |
|---|---|
| `scripts/dev` | 9 |
| `packages/shared` | 9 |
| `services/gateway` | 42 |
| `services/approver-bot` | 12 |
| `services/agent` | 25 |
| `services/merchants` | 12 |
| `services/tbc-sim` | 29 |
| `services/tbc-adapter` | 12 |
| `services/solana-adapter` | 35, 1 skipped |
| `apps/web` | 59 |

The program's LiteSVM tests are separate (`cd programs/mandate_vault && anchor build && cargo test`). [STATUS-L2.md](STATUS-L2.md) records 12 passing. **UNVERIFIED** today: no Anchor toolchain on this machine.

Red team on a running stack: **7/8 without devnet keys** (today). **8/8 with devnet keys** was recorded on 2026-12-05 at commit `99517ac` ([STATUS-L1.md](STATUS-L1.md)), before later changes to the adapter and revocation; **UNVERIFIED** on current `main`. Eight scenarios are not a security audit.

## Known limitations

- No real bank integration of any kind.
- The agent uses the bank rail whenever a mandate allows it; it pays on Solana only for a Solana-only mandate. So the `/demo` page's purchases are bank-simulator purchases even on a machine with keys.
- With `APPROVER_TOKEN` set, the `/demo` page's mock approve button fails (`PRESS_FAILED`, the bot answers 401). Observed 2026-12-06. Leave the token unset for that page.
- Agent runs are in memory. The rules planner matches words and misses many phrasings.
- There is no web control panel.
- **UNVERIFIED:** a real Telegram bot, `api` mode with a real model, `tbc` mode, Android installation, Linux and macOS, the web pages with a real devnet vault, Georgian text by a native speaker, whether `.env.example` is current (we did not read it; [STATUS-L1.md](STATUS-L1.md) lists edits it still needed).

## Future work (not built)

None of this exists in the repository.

- **On-chain agent identity** (in the style of ERC-8004 or a Solana agent registry). Today `agentId` is a plain string.
- **x402 / machine payments**, each authorized under the same mandate.
- **Token-2022 transfer hooks.** DEVGEL uses the classic SPL Token program.
- Next engineering steps: service authentication, the owner signature in the user's wallet, the approver key on a separate host, a status check before vault creation, an on-chain per-payment and per-period limit, a split budget across rails, a real bank sandbox behind the adapter.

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

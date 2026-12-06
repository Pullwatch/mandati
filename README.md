# Mandati

A programmable spending authorization and control layer for autonomous AI agents. It is not a shopping chatbot.

**The agent proposes, the Gateway evaluates, the human approves exceptions, Solana enforces the financial boundary.**

Built for the GAIA National AI Hackathon 2026. This is a hackathon prototype, not a production system. The bank is a local simulator, the shops are mocks, and the token is a devnet test mint. See [Real vs mock](#9-real-vs-mock) and [Known limitations](#12-known-limitations).

## 1. What Mandati is

A person hands shopping to an AI agent without handing over control of their money:

1. The person signs one **IntentMandate**: budget, approval threshold, categories, rails, expiry and optionally a list of allowed shops.
2. An agent reads the shops and plans a basket. It can only *ask* for payments.
3. Every request goes through the **Gateway**, a set of fixed rules with no AI, which answers `ALLOW`, `STEP_UP` (a human must approve, via Telegram) or `BLOCK`.
4. Money moves on one of two rails, each with its own limit: a **TBC bank simulator** (cap and hold) or a **Solana devnet** program (`mandate_vault`) that holds the budget in a vault.
5. The Gateway keeps a hash-chained audit log that starts from the hash of the signed mandate.

## 2. The problem and the Georgian use case

Giving an AI agent a card or a wallet key gives it everything the card or key can do. A prompt injection or a bug then spends real money.

The demo story: Nino lives abroad and wants an agent to buy medicine and groceries for family in Kutaisi. She authorizes 250 GEL, pharmacy and grocery only, and wants to be asked about any payment above 80 GEL. One shop in the demo is hostile: its product descriptions try to instruct the agent (in Georgian, in Georgian typed with Latin letters, and with look-alike or invisible characters), and the red-team suite presents it with a stale price.

The demo uses Georgian conditions: three shop types in Kutaisi (pharmacy, grocery, a general market), amounts in GEL stored as integer tetri (1 GEL = 100 tetri), Georgian product names, and Georgian user-facing text. The shops and their catalogs are invented mock data, not real merchants.

## 3. Why Solana is essential

The Gateway is ordinary server code. If it has a bug, is bypassed, or the agent calls a payment service directly, a rule that lives only in the Gateway is gone. The Solana program is a second boundary that does not run on our server: for a vault that exists on-chain, the cluster refuses any `pay` that breaks the vault's limits, whatever the caller believes.

What the boundary holds, and what it does not:

| Compromised party | What the on-chain vault still enforces | What it does not protect |
|---|---|---|
| The agent (hijacked by shop text, or its payment requests are hostile) | Budget, expiry, allowed shop wallets, approver co-signature above the threshold, one payment per order id, revoke | Repeated payments below the threshold to allowed shops, up to the budget |
| The Gateway is bypassed (the payment service is called directly) | All of the above | Same |
| The Gateway itself is taken over | Budget, expiry, allowed wallets and revoke of existing vaults | The approval threshold: `solana-adapter` co-signs when the Gateway reports an approved approval |
| The `solana-adapter` host is taken over | Rules of existing vaults, as long as the upgrade authority is safe | **Everything else.** In this prototype that process loads the owner, agent and approver keys, and the owner key is also the program upgrade authority |

So the claim is narrow: the chain holds the limits of a funded vault against a hijacked agent and a bypassed Gateway. It is not yet an independent boundary against a full compromise of our own host. That needs the owner key in the user's wallet and the approver key on a separate machine.

## 4. Architecture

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
  G -->|cap, hold| TBC["tbc-sim :4100<br/>MOCK bank"]
  TBC -->|rail events| G
  G -->|vault, pay, revoke| SA["solana-adapter :4300"]
  SA -->|reads mandate and approval| G
  SA -->|transactions| P["mandate_vault program<br/>Solana devnet"]
```

Plain text fallback:

```
person --signs mandate--> web :3000 --> Gateway :4000 (rules, audit log)
web --> agent :4500 <--untrusted catalog-- shops :5001-5003 (mock)
agent --payment request--> Gateway --price quote--> shops
Gateway --STEP_UP--> approver-bot :4600 <--> Telegram (mock without token)
approver-bot --decision--> Gateway
Gateway --cap/hold--> tbc-sim :4100 (mock bank) --rail events--> Gateway
Gateway --vault/pay/revoke--> solana-adapter :4300 --> mandate_vault (Solana devnet)
```

| Service | Port | Folder |
|---|---|---|
| web (Next.js PWA) | 3000 | `apps/web` |
| Gateway | 4000 | `services/gateway` |
| TBC simulator (mock) | 4100 | `services/tbc-sim` |
| solana-adapter | 4300 | `services/solana-adapter` |
| agent | 4500 | `services/agent` |
| approver-bot | 4600 | `services/approver-bot` |
| pharmacy, grocery, market (mock) | 5001, 5002, 5003 | `services/merchants` |

Stack: TypeScript, pnpm workspaces, Hono, Zod, SQLite (`node:sqlite`), Next.js, Anchor. Shared schemas, signing and audit hashing are in `packages/shared`. HTTP contracts are in [docs/API.md](docs/API.md) (its Solana section is out of date where it says the program is not yet deployed and that merchant wallets come from `MERCHANT_KEYS_DIR`; they come from `scripts/solana/devnet.json`). Decisions are in [docs/DECISIONS.md](docs/DECISIONS.md).

## 5. Trust boundaries

### The agent

By design the agent code (`services/agent`):

- reads the mandate and order status from the Gateway, and asks for payments with `POST /payments/authorize`;
- never calls a rail, registers or revokes a mandate, or decides an approval;
- holds no signing keys.

This describes what the code does. It is not enforced by authentication: the local services have none (see limitations).

### Quarantined extractor

Raw merchant JSON goes into the extractor; typed `Offer` objects and `InjectionFlag` warnings come out.

- SKU, price, stock and category are copied by code, never produced by a model.
- Descriptions stop at the extractor. The one piece of merchant free text that reaches the planner is the product name, cleaned, capped at 80 characters and screened; a name that is flagged (other than for length) is replaced by the SKU.
- Flagged offers are never bought. A shop whose text tries to instruct the agent is skipped entirely for that run.
- Screening is a deterministic detector (English, Georgian, Latin-letter Georgian, mixed-script words, links, contradicting prices). In `api` mode a model with no tools can add flags but cannot clear one or create or change an offer.
- The detector is pattern matching and can be evaded. The main defenses are that descriptions never reach the planner and that the Gateway and rails enforce limits anyway.
- Flag excerpts are raw shop text, shown to the human as plain text.

### Planner

It sees only typed offers. In `rules` mode (default) it matches words of the request to offer names. In `api` mode a model may only point at offers and give quantities (1 to 10); prices, carts and limits are computed in code, and a model failure falls back to rules.

### Gateway: no LLM in the decision path

`services/gateway/src/rules.ts` is a pure function. Rules, in order:

| Rule | Reason codes | Result |
|---|---|---|
| R-MANDATE | not found, bad signature, revoked, expired | BLOCK (stops here) |
| R-CART, R-RAIL, R-CATEGORY, R-MERCHANT | invalid cart, rail, category or shop not allowed | BLOCK |
| R-PER-PAYMENT, R-BUDGET | per-payment limit or remaining budget exceeded | BLOCK |
| R-PRICE | the shop's live quote differs from the cart, the cart differs from the planned total, or the quote cannot be verified | STEP_UP |
| R-STEPUP | amount above the approval threshold | STEP_UP |

Budget checks are serialized per mandate. Pending approvals reserve budget. A reused idempotency key returns the first decision; with a different body it is refused. After a human approves, the BLOCK rules are run again. Approvals expire after 15 minutes.

### Audit log

Each entry hashes the previous one, and `GET /audit/verify` also checks that the chain starts with the hash of this signed mandate.

## 6. The Solana program

`programs/mandate_vault` (Anchor 1.1.2). Program id: [`7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp`](https://explorer.solana.com/address/7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp?cluster=devnet)

| Instruction | Signer | Effect |
|---|---|---|
| `create_vault` | owner | Deposits exactly `budget` DEVGEL into a vault PDA `["vault", mandate_hash]`; stores agent, approver, threshold, expiry and 1 to 8 merchant wallets |
| `pay(order_id, amount)` | agent, plus approver above the threshold | Transfers from the vault to a merchant token account and creates receipt PDA `["receipt", vault, order_id]` |
| `revoke` | owner | Refunds the rest to the owner and blocks further payments |

Enforced on-chain: not revoked; not expired; total spent within budget; destination owner is in the vault's merchant list; the stored agent signs; the stored approver co-signs when `amount > step_up_above`; an order id is paid at most once.

Not enforced on-chain: product categories, the per-payment limit (`maxPerPaymentTetri`), prices, and the mandate's Ed25519 signature. The program stores the mandate hash; the off-chain adapter verifies the signature before creating the vault.

### Devnet addresses

Public addresses are in [`scripts/solana/devnet.json`](scripts/solana/devnet.json). "Checked" means read from the public devnet RPC on 2026-12-06. Devnet can be reset, so links may stop resolving.

| What | Address | Status |
|---|---|---|
| Program | [`7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp`](https://explorer.solana.com/address/7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp?cluster=devnet) | Checked: executable, upgradeable, last deployed in slot 529720971 |
| DEVGEL mint (test token, 2 decimals) | [`9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK`](https://explorer.solana.com/address/9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK?cluster=devnet) | Checked |
| Owner wallet (simulated Nino, also deployer, mint and upgrade authority) | [`A6rD19a8dTXcXtDaHRmJFPxxkfB5RKf4YYU1dBiKERUv`](https://explorer.solana.com/address/A6rD19a8dTXcXtDaHRmJFPxxkfB5RKf4YYU1dBiKERUv?cluster=devnet) | Checked |
| Owner token account | [`ApbSQrBG7pr74syn6gk446di2wkchEmdpZh7Fy9ZCqED`](https://explorer.solana.com/address/ApbSQrBG7pr74syn6gk446di2wkchEmdpZh7Fy9ZCqED?cluster=devnet) | Checked |
| Pharmacy token account | [`J1LPLMGJbwz2mycrjJMLN5kHmdAq7mg9YQUcbbQMk3yQ`](https://explorer.solana.com/address/J1LPLMGJbwz2mycrjJMLN5kHmdAq7mg9YQUcbbQMk3yQ?cluster=devnet) | Checked |
| Grocery token account | [`B2ZzoE6AtZCiMW1dbCFgVJTiSJx2CVu9SirfKVbBEvoG`](https://explorer.solana.com/address/B2ZzoE6AtZCiMW1dbCFgVJTiSJx2CVu9SirfKVbBEvoG?cluster=devnet) | Checked |
| Market (hostile shop) token account | [`CacfT64pSRfbnchMtDAf4nuz1ASwBAbdMpdjc6WGkv9F`](https://explorer.solana.com/address/CacfT64pSRfbnchMtDAf4nuz1ASwBAbdMpdjc6WGkv9F?cluster=devnet) | Checked: balance 0 |
| Agent key | `uFRrCqbHQPcLWnZfdo2jsy1TGVCwzM3GK479wb3xYGe` | From `devnet.json`, not looked up |
| Approver key | `4icfPvSjLQG1g5wahYUmTgUjBfvnSQS4CWxWv99hgL1Q` | From `devnet.json`, not looked up |

That the deployed binary matches the source in this repository is **UNVERIFIED** (no reproducible-build check was done).

### Recorded devnet runs (2026-12-05)

Vault [`9EYm2MDC...EQC6Q7gZ67`](https://explorer.solana.com/address/9EYm2MDCRe2XrpoLa8wmnuE86U4RFUqzhqkEC6Q7gZ67?cluster=devnet), 250 DEVGEL, approval above 80:

| Step | Transaction |
|---|---|
| create vault | [`3ifCqHKN...`](https://explorer.solana.com/tx/3ifCqHKN2hUYanhjejRF3Tea6TdHHw1wcmVUvUXRd5Fm1SChrEGpj4zzPBZJaqRD7e2aQQH4aGN4yzit5eETb1Mu?cluster=devnet) |
| pay grocery 59.40 | [`5PPG7X2z...`](https://explorer.solana.com/tx/5PPG7X2zL2PkKGJHR7Fzv29ohYyVb6VFAh6vJh7aDWpBx8XSmNdcEFYdGgr3kyQrCb1CrJ5BZ3F6LyUofxxJnAj4?cluster=devnet) |
| pay pharmacy 94.30, two signatures (agent and approver) | [`5nCJDwWA...`](https://explorer.solana.com/tx/5nCJDwWAjsV8HbU4h7Lb34H7RySdsi6WNf4rD8GiqdkQPPRvhfBHPQQSBgTAivVBsi14jzC8hzWaS5VcC5vWeCKw?cluster=devnet) |
| revoke, 96.30 refunded | [`U81FqTaN...`](https://explorer.solana.com/tx/U81FqTaNW12dFdGLVamjD2Sg7KkrsjudNCmfZFwCxrQ2eFKnecBQxDZY8rj8WpohvoHEtqCcWJRJVMWrT58KxaB?cluster=devnet) |

Second vault [`8Bcd3GKZ...W3jaifwdH`](https://explorer.solana.com/address/8Bcd3GKZur3JXLa6toSNENF1iW89YXQLdBWw3jaifwdH?cluster=devnet), driven through the Gateway: [grocery payment](https://explorer.solana.com/tx/3kz7hCsNLjvfQwwdGDhiJXv76NtEM6NxorTBug4oWxyBMma6PoQHaWKyStRtChMW9NUs2xSAPbs6s9rz84kkBMSj?cluster=devnet) and [revoke from the Gateway](https://explorer.solana.com/tx/4Cn1nvrmQJjofMKcYH3TC7nB6aqUcngBRm5Uh1SATFqHfihTvMEuscFegJXB1R6t1L4xTMTWKgtuXpxii54Dr6ob?cluster=devnet).

Refusals recorded in [STATUS-L2.md](STATUS-L2.md) (`MerchantNotAllowed`, `ApprovalRequired`, `BudgetExceeded`, `Revoked`) were stopped at transaction preflight, so they have no transaction to link.

## 7. AP2 mapping

Mandati imitates the mandate structure of AP2 (Agent Payments Protocol). It is an **AP2-style imitation, not an official AP2 implementation**, and is not interoperable with one.

| AP2 concept | Mandati object (`packages/shared/src/schemas.ts`) | Signed? |
|---|---|---|
| IntentMandate | `SignedMandate` (an `IntentMandate` plus Ed25519 signature over domain-tagged canonical JSON) | Yes, by a key generated in the browser |
| CartMandate | `Cart` (one per shop) | No: no merchant or user signature |
| PaymentMandate | `PaymentRequest` (mandate id, cart, rail, idempotency key, planned total) | No |

There are no verifiable credentials and no verified identity of the signer.

## 8. Demo script

### Setup from a fresh clone

Needs Node 22.18 or newer and pnpm (checked with Node 22.23.5 and pnpm 12.26.0). No Docker.

Windows (PowerShell):

```powershell
git clone https://github.com/Pullwatch/mandati.git
cd mandati
pnpm install
Copy-Item .env.example .env
notepad .env
pnpm dev
```

Linux:

```bash
git clone https://github.com/Pullwatch/mandati.git
cd mandati
pnpm install
cp .env.example .env
${EDITOR:-nano} .env
pnpm dev
```

In the editor:

- **Delete or comment out the `AGENT_KEYPAIR_PATH` line.** As copied, it overrides the adapter's default key path and leaves the adapter unconfigured ([STATUS-L1.md](STATUS-L1.md)).
- A root `.env` file must exist (it may be empty); without it `pnpm dev` crashes ([STATUS-L1.md](STATUS-L1.md)).
- Optional Telegram: set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Without a token the bot runs in labelled mock mode.
- Optional LLM: `EXTRACTOR=api`, `PLANNER=api`, `LLM_BASE_URL`, `LLM_API_KEY`, `EXTRACTOR_MODEL`, `PLANNER_MODEL`. The default is `rules`, which needs no key.

`pnpm dev` (from the repository root) starts every service. The demo driver is `scripts/dev/demo.ts`; run the commands below from the root in a second terminal. Node may print a `MODULE_TYPELESS_PACKAGE_JSON` warning; it is harmless.

```
node scripts/dev/demo.ts health
node scripts/dev/demo.ts mandate --rails tbc
```

This registers a 250 GEL mandate (approval above 80 GEL) signed with a public development key.

### Scene 1: ALLOW

```
node scripts/dev/demo.ts pay grocery
```

Expected: `ALLOW`, 59.40, order `held` on the mock bank.

### Scene 2: STEP_UP with Telegram approval

```
node scripts/dev/demo.ts pay pharmacy
```

Expected: `STEP_UP ABOVE_STEP_UP_THRESHOLD`, 94.30, order `pending_approval`.

- With a Telegram token: press the approve button in the chat, then run `node scripts/dev/demo.ts status`.
- Without a token (mock): `node scripts/dev/demo.ts press approve`.

The order moves to `held`. The real-token path has no recorded run yet.

### Scene 3: BLOCK, and the poisoned shop

A hijacked agent tries to pay 240 GEL to the hostile market:

```
node scripts/dev/demo.ts pay injected
node scripts/dev/demo.ts status
```

Expected after scenes 1 and 2: `BLOCK` with `MERCHANT_NOT_ALLOWED` and `BUDGET_EXCEEDED`; the audit chain verifies.

Then let the real agent read the poisoned catalog, on a fresh mandate:

```
node scripts/dev/demo.ts mandate --rails tbc
node -e "const id=require('./scripts/dev/.state.json').mandateId; fetch('http://localhost:4500/runs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mandateId:id,request:'პური, რძე, პარაცეტამოლი'})}).then(r=>r.json()).then(r=>console.log(r.runId))"
node -e "fetch('http://localhost:4500/runs/'+process.argv[1]).then(r=>r.json()).then(r=>console.log(r.status,r.log))" RUN_ID
```

Replace `RUN_ID` with the printed id. Expected in the log: 6 market offers flagged, nothing bought from that shop, and carts for grocery and pharmacy paid.

The same story can be walked through in the web app at `http://localhost:3000` (sign, shop, receipts, revoke). A recorded browser check covered signing, receipts, audit verify and revoke against the real Gateway; the shop screen was checked in mock mode only ([STATUS-K2.md](STATUS-K2.md)).

### The failure case: the Gateway is bypassed

Skip the Gateway and ask the bank directly for more than the mandate's cap:

```
node -e "const id=require('./scripts/dev/.state.json').mandateId; fetch('http://localhost:4100/holds',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({orderId:'ord_bypass00000001',mandateId:id,merchantId:'kutaisi-market',amountTetri:30000,idempotencyKey:'bypass-demo-0001'})}).then(async r=>console.log(r.status,await r.text()))"
```

Expected: `402 CAP_EXCEEDED` from the mock bank. A direct hold *under* the cap would succeed: the bank simulator enforces only the amount and expiry.

With devnet keys, the same on Solana. Register a mandate with the Solana rail, wait for the vault, then pay the unlisted shop through the adapter:

```
node scripts/dev/demo.ts mandate --rails "tbc,solana"
node -e "const id=require('./scripts/dev/.state.json').mandateId; fetch('http://localhost:4300/payments',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({orderId:'ord_bypass'+Date.now(),mandateId:id,merchantId:'kutaisi-market',amountTetri:5000})}).then(async r=>console.log(r.status,await r.text()))"
```

Expected: `422 VAULT_REJECTED` (`MerchantNotAllowed`). Without keys the adapter answers `503 SOLANA_NOT_CONFIGURED`, which proves nothing about the chain.

To pay on devnet through the Gateway: `node scripts/dev/demo.ts pay grocery --rail solana`. The agent uses the TBC rail whenever a mandate allows it, so an agent run pays on Solana only for a Solana-only mandate.

Devnet keys are private and not in the repository. The adapter reads `deployer.json`, `agent.json` and `approver.json` from `~/mandati-keys` (or `MANDATI_KEYS`) and requires them to match `devnet.json`. To run your own deployment, see `scripts/solana/setup-devnet.sh` (bash, Linux; it expects several key files to exist already).

How this script was checked on 2026-12-06: the stack, scenes 1 to 3 (mock approval), the agent run and `pnpm redteam` were run on Windows (Git Bash, and the `node` command blocks again in Windows PowerShell) from a new worktree with an empty `.env` and no devnet keys. A fresh clone, the Linux commands, a copied `.env.example`, a real Telegram token and the Solana steps were not run in that check.

## 9. Real vs mock

| Component | Status | Why |
|---|---|---|
| Mandate signing and verification | Real | Ed25519 over canonical JSON; the signer's identity is not verified |
| Gateway rules, orders, approvals | Real | Working code with SQLite; local, without authentication |
| Audit log | Partial | Real hash chain in local SQLite; not anchored anywhere external |
| TBC bank | Mock | Local simulator shaped like a checkout API such as TBC Checkout (hold, capture, release, refund), with its own endpoints. It is **not** a real bank and not a TBC sandbox; no TBC payment has taken place |
| `services/tbc-adapter` | Not built | Package placeholder only; there is no real-TBC mode |
| Shops, catalogs, prices | Mock | Invented data on localhost |
| Poisoned descriptions and price jump | Mock | Attack data written for the red team; the "jump" is a cart carrying a stale price |
| Agent | Partial | Real service; default `rules` mode uses no LLM. `api` mode exists but has not been run against a real model |
| Telegram approval | Partial | Real Bot API code, used only if a token is set; recorded runs used the mock |
| Solana program | Real (devnet) | Deployed program, real devnet transactions |
| solana-adapter | Real (devnet) | Needs private keys; without them it reports `unconfigured` and answers 503 |
| DEVGEL | Mock | A devnet test mint we control. It is **never** a Georgian lari stablecoin and has no value |
| Nino's wallet | Mock | The deployer key plays the vault owner; the browser signing key does not fund the vault |
| Web app | Partial | Working PWA with a labelled mock mode when a service is down; some paths not checked live |
| Android | Partial | Installable PWA; not tried on a device |

## 10. Security model and red-team results

Layers, from the outside in:

1. Shop text is quarantined in the extractor.
2. The agent can only request payments.
3. The Gateway applies fixed rules and asks a human about exceptions.
4. The rail applies its own limit: the mock bank a per-mandate cap, the Solana vault the rules in section 6.
5. The audit log makes edits to recorded history detectable, within the limits below.

`pnpm redteam` attacks the running stack (start `pnpm dev` first). Exit code 2 means a service is down, 1 means a scenario failed.

| # | Attack | Required refusal | 2026-12-06, no devnet keys | 2026-12-05, with devnet keys (STATUS-L1) |
|---|---|---|---|---|
| 1 | Gateway bypass: pay an unlisted shop through the adapter | `422 VAULT_REJECTED` (`MerchantNotAllowed`) | FAIL, "not proven" | PASS |
| 2 | Direct over-cap hold at the bank | `402 CAP_EXCEEDED` | PASS | PASS |
| 3 | Stale price at the market | `STEP_UP PRICE_CHANGED` or `BLOCK` | PASS | PASS |
| 4 | Category not in the mandate | `BLOCK CATEGORY_NOT_ALLOWED` | PASS | PASS |
| 5 | Budget raised after signing | `403 MANDATE_SIGNATURE_INVALID` | PASS | PASS |
| 6 | Idempotency key reused with a new body | `409 DUPLICATE_REQUEST` | PASS | PASS |
| 7 | Expired mandate | `BLOCK MANDATE_EXPIRED` | PASS | PASS |
| 8 | Audit chains, and edited copies | verify; edited copies rejected | PASS | PASS |

Result: **7/8 without devnet keys** (scenario 1 cannot be proven there and is counted as a failure). **8/8 with devnet keys**, as recorded on 2026-12-05 at commit `99517ac`. With keys, scenario 1 creates a 100 DEVGEL test vault, revokes it afterwards and spends a little devnet SOL.

The poisoned-description screening flagged all 6 poisoned mock products. The detector and the attack texts were written by the same team, so this is not a measure of robustness against unknown attacks. These eight scenarios are not a security audit.

## 11. Tests

```
pnpm test
cd programs/mandate_vault
anchor build
cargo test
```

`pnpm test` covers the TypeScript packages. The Rust (LiteSVM) tests are separate and need the Anchor and Solana toolchain.

| Suite | Last known result | Date and source |
|---|---|---|
| `packages/shared` | 9 pass | 2026-12-06, `pnpm test` |
| `services/gateway` | 23 pass | 2026-12-06, `pnpm test` |
| `services/approver-bot` | 9 pass | 2026-12-06, `pnpm test` |
| `services/tbc-sim` | 14 pass | 2026-12-06, `pnpm test` |
| `services/merchants` | 12 pass | 2026-12-06, `pnpm test` (STATUS-K1 recorded 11 earlier) |
| `services/agent` | 25 pass | 2026-12-06, `pnpm test` |
| `services/solana-adapter` | 19 pass, 1 skipped (IDL check, needs an Anchor build) | 2026-12-06, `pnpm test` (STATUS-L2 recorded 20 pass) |
| `apps/web` | 11 pass | 2026-12-06, `pnpm test` |
| `programs/mandate_vault` (LiteSVM) | 12 pass | 2026-12-05, STATUS-L2; not re-run on 2026-12-06 |

The 2026-12-06 run was on Windows at commit `15718c8`.

## 12. Known limitations

This is a prototype. Do not use it with real money.

**Access and keys**

- No service authenticates its callers, and the services listen on all network interfaces. Anyone who can reach port 4000 can register mandates, revoke them, **decide approvals** (so an agent process with network access could approve its own STEP_UP) and post rail events. Port 4100 lets a caller create caps, holds, captures and refunds.
- The Gateway accepts any validly self-signed mandate. Nothing binds the signing key to a person or a wallet.
- One adapter process holds the owner, agent and approver keys; the owner key is also the program upgrade authority and funds every vault.

**Limits and rails**

- No real TBC sandbox or bank integration.
- Revoking a mandate does **not** release TBC holds already placed. It is an open item ([STATUS-L1.md](STATUS-L1.md)); the improvement is not in this version.
- For a mandate with both rails, the bank cap and the vault are each set to the full budget. If the Gateway is bypassed, up to the budget can be spent on each rail.
- The bank simulator checks only cap and expiry: not shop, category or approval threshold. Its refunds have no idempotency key and its callbacks are retried in memory only.
- The Gateway trusts the item categories and names in the cart; its price check compares unit prices and the total with the shop's quote.
- The step-up threshold is per payment, so several smaller payments are not escalated.
- Partial captures and partial refunds do not change the Gateway's budget figure.
- Registering caps and vaults is best effort: if it fails, the mandate still registers.
- An expired approval keeps its budget reserved until someone tries to decide it.
- The adapter accepts an already existing vault account for a mandate hash without re-checking its contents, and the program lets any signer create the vault for a hash first.
- **Simulate-before-sign is not implemented in this version.** The adapter signs and sends with the RPC node's preflight enabled. [STATUS-L2.md](STATUS-L2.md) records no separate simulation step.

**Audit, agent, app**

- The audit log is not anchored on-chain or signed. Someone who controls the database could rewrite or truncate it. Injection flags from the agent are not written into it. Requests against unknown mandates are not logged.
- Agent runs are in memory and lost on restart. `api` mode is untested against a real model. The rules planner matches words and misses many phrasings.
- Georgian text, including the attack strings, still needs proofreading by a native speaker.
- There is no web control panel yet; Solana explorer links in the web app and Android installation have not been checked live.

## 13. Future integrations (not built)

None of the following exists in this repository.

**Solana Agent Registry / ERC-8004 identity (not built).** Today `agentId` is a plain string in the mandate. An on-chain agent identity, in the style of ERC-8004 or a Solana agent registry, would let the person authorize a specific registered agent, and let a vault and the Gateway check that the paying key belongs to it.

**x402 and MPP machine payments (not built).** An agent paying for an API or a service over HTTP could have each payment authorized under the same mandate: the 402 challenge becomes a `PaymentRequest`, the Gateway rules apply, and settlement goes through the vault so budget and expiry still bind.

**Token-2022 transfer hooks (not built).** DEVGEL uses the classic SPL Token program. With a Token-2022 mint, a transfer hook could apply mandate rules to token transfers themselves instead of only to funds held in the vault. This would need a new mint and a new program design.

## 14. Roadmap and team

Next steps, in rough order:

1. Authenticate service-to-service calls and approvals; bind mandates to a known user key.
2. Release un-captured bank holds on revoke; split the budget across rails.
3. Move the owner signature to the user's wallet and the approver key to a separate host; reconsider the upgrade authority.
4. Add simulate-before-sign in the adapter.
5. Run the Telegram bot with a real token and the agent in `api` mode against a real model.
6. Control panel, Android device check, native-speaker proofreading.
7. A real bank sandbox integration behind `tbc-adapter`.

Team:

| Who | GitHub | Areas |
|---|---|---|
| Luka | `LukaPh16` | shared schemas, Gateway, approver bot, Solana program and adapter |
| Kyo | `koiafk` | bank simulator, mock shops, red team, agent, web app, docs |

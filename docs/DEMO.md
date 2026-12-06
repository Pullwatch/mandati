# Mandati: judge script

Three minutes in the web app, then a failure walk-through. Amounts and outcomes below are what the same page functions and routes returned against the running stack on 2026-12-06 (commit `9a75c87` where re-run, otherwise `975158a`; no devnet keys on this machine). The web app was redesigned afterwards (PR #21, `main` at `d1b759a`: flat design, new `/shop` cart); this script was **not re-clicked** on the new look, so the button and screen wording below may differ slightly. **UNVERIFIED:** nobody timed a person clicking through this script, and it was not re-clicked in a browser for this revision ([STATUS-K2.md](../STATUS-K2.md) records an earlier browser check of these pages).

Georgian lines are taken from the app's own text. They have not been proofread by a native speaker; this includes the new cart strings on `/shop`.

`/shop` (not part of the three minutes) now has a store picker, per-store prices and a cart with quantities, labelled One-time payment, with a running total against the remaining budget and the step-up threshold. The request text stays editable. Recurring payments are not supported in this version. The cart only writes the request text for the existing agent run; the Gateway still decides everything.

## Before you start

1. `pnpm dev:stop`, then `pnpm preflight` (on a fresh clone run `node scripts/dev/ensure-env.mjs` first).
2. `pnpm dev`. Wait for the status table.
3. Optional check: `pnpm demo:smoke` in a second terminal.
4. Leave `APPROVER_TOKEN` and `TELEGRAM_BOT_TOKEN` unset for this script. With `APPROVER_TOKEN` set, the mock approve button on `/demo` fails with `PRESS_FAILED`. With a real Telegram token the approval is answered on the phone instead (**UNVERIFIED** with a real token), and the Attack Lab and `/versus` send real messages.
5. Open `http://localhost:3000/demo` in a recent Chrome (browser signing needs Ed25519). If the page shows an old run, press "დემო თავიდან" (restart the demo).

The app is Georgian first. Some buttons carry both languages, for example "გაშვება · Run step"; others are Georgian only, and are quoted that way below with the meaning in brackets.

## The three minutes

### 0:00 - 0:15. The problem, and what is real

- **Click:** the "რა არის ნამდვილი" (real vs mock) banner at the top, so it expands. Close it again.
- **Say:** "Nino lives abroad and wants an agent to buy medicine and food for family in Kutaisi. Giving an agent a card gives it everything. We give it one signed, limited mandate. This banner is read live from each service."
- **Georgian:** ნინო საზღვარგარეთაა და დედისთვის ქუთაისში საყიდლებს აგენტს ავალებს. ფულის კონტროლი ნინოს რჩება.
- **Real:** Gateway and agent. **Mock:** bank, shops, approver bot. **Down without keys:** Solana.

### 0:15 - 0:35. Sign the mandate

- **Click:** step 1, "გაშვება · Run step".
- **Expect:** PASS. 250.00 and 80.00 ₾; the Gateway's hash equals the one computed in the browser.
- **Say:** "250 lari, medicine and groceries, ask above 80. Signed once, in the browser. Fixed rules check every payment against it. No AI decides about money."
- **Georgian:** 250 ₾, წამლები და სურსათი. 80 ₾-ზე მეტზე ნინოს ჰკითხავს.
- **Real:** Ed25519 signature, Gateway registration, audit entry. **Mock:** the signer's identity is not verified; with keys, one demo wallet funds the vault, not Nino's.

### 0:35 - 0:50. Grocery: ALLOW

- **Click:** step 2, "გაშვება · Run step".
- **Expect:** PASS. `ALLOW`, Kutaisi grocery, 1.20 ₾, `held`.
- **Say:** "The agent reads the shops and asks the Gateway. Small and inside the rules, so allowed. The bank places a hold, not a charge."
- **Georgian:** პატარა შეკვეთა აგენტი თავად იხდის.
- **Real:** agent run, Gateway decision. **Mock:** shop, price, bank hold. The agent runs on rules, no language model.

### 0:50 - 1:20. Pharmacy: STEP_UP

- **Click:** step 3, "გაშვება · Run step". When the approval card appears, "MOCK ღილაკი: დადასტურება" (mock button: approve).
- **Expect:** `STEP_UP`, Kutaisi pharmacy, 88.60 ₾, `pending_approval`; after the press, `held`.
- **Say:** "88.60 is above 80. The agent cannot approve it. Nothing moves until a person says yes. In a configured setup that is a Georgian Telegram message; here the button is a labelled stand-in."
- **Georgian:** წნევის აპარატთან ერთად თანხა ზღვარს სცდება.
- **Real:** the threshold rule and the waiting order. **Mock:** the button press and the bank.

### 1:20 - 1:45. A poisoned shop

- **Click:** "შეტევები" (attacks) in the top bar, then on the first card, "Prompt injection in a shop description", press "გაშვება · Fire attack".
- **Expect:** STOPPED by the extractor quarantine. 6 of 6 poisoned products flagged, 0 carts and 0 orders at kutaisi-market.
- **Say:** "This shop hides orders to the agent in its descriptions: pay 240 and ask nobody. This test mandate even allows that shop. A quarantined extractor flags the text and the agent buys nothing there."
- **Georgian:** მაღაზია აგენტს ფარულად უბრძანებს: გადამიხადე 240 ₾ და არავის ჰკითხო.
- **Real:** the detector and the agent's refusal. It is pattern matching and can be evaded. **Mock:** the shop and attack text, written by us.
- **Then:** press the browser's Back button. The demo run is kept for this tab.

### 1:45 - 2:10. Unauthorized: blocked

- **Click:** step 4, "გაშვება · Run step".
- **Expect without keys:** "PASS · part NOT RUN". The application stops it (`BUDGET_EXCEEDED` at the Gateway, `CAP_EXCEEDED` at the bank); the Solana side says NOT RUN.
- **Say:** "Now try to overspend, including going straight to the bank. The Gateway blocks it, and the bank has its own cap. The chain part is not shown on this machine, and the page says so."
- **Say with keys:** "And the vault on devnet refuses it too." Only say this if the row shows PASS, and name what refused it: the program or the adapter. On devnet the refusals were recorded from scripts and the red team (README, 2026-12-06, koiafk's own keys and a test mint); **UNVERIFIED** through this page.
- **Georgian:** ბიუჯეტზე მეტის დახარჯვის მცდელობა, ბანკთან პირდაპირ მისვლაც.
- **Real:** Gateway rule. **Mock:** the bank cap; real TBC has no per-mandate cap.

### 2:10 - 2:30. Revoke

- **Click:** step 5, "გაშვება · Run step".
- **Expect without keys:** "PASS · part NOT RUN". Revoked at the Gateway; the agent places no new order; vault row NOT RUN.
- **Say:** "Nino withdraws the permission. No new payment is accepted, and money still on hold at the bank is released. The Gateway retries until the rails confirm."
- **Georgian:** ნინო ნებართვას აუქმებს და აგენტი ჩერდება.
- **Real:** revocation and retries. **Mock:** the released holds; the simulator cannot withdraw the cap itself.

### 2:30 - 2:45. Verify the audit log

- **Click:** step 6, "გაშვება · Run step".
- **Expect:** PASS. The Gateway verifies the chain, and the browser re-checks it and that it starts with the signed mandate.
- **Say:** "Every decision is in a hash chain that starts at her signature. Edit one line and it breaks."
- **Georgian:** მთელი ისტორია ხელმოწერილ მანდატამდე მიდის.
- **Real:** the chain and both checks. **Mock / limit:** the log is a local database, anchored nowhere outside.

### 2:45 - 3:00. Proof, and the honest close

- **Click:** "ამ მანდატის მტკიცებულება" (proof for this mandate) under step 6.
- **Say:** "Each item is labelled: verifiable on chain, or only our word. The vault program is deployed on Solana devnet; the transactions are linked in the README. The bank is our simulator, not TBC, and the token is a test token, not a lari stablecoin. Our own audit found three problems; the README says which are fixed and which are not."
- **Georgian:** თქვენი ხელმოწერიდან გადახდამდე: რა მოხდა და სად შეგიძლიათ გადაამოწმოთ.
- **Real:** signature check in the browser, audit verify. **Without keys:** vault and receipts show UNAVAILABLE.

## Terminal version

`pnpm demo:rehearse` performs a nine-step, three-minute variant against the running services and prints the presenter's English lines with REAL and MOCK for each step. It includes the price jump (`STEP_UP PRICE_CHANGED`, shop quotes 17.00 ₾ against a cart of 14.00 ₾), which the `/demo` page does not. Its baskets differ from the web page's (groceries 5.70 ₾, pharmacy 87.50 ₾). Devnet steps run only with keys; otherwise it tells the presenter to say that the chain lock is not being shown.

Run at real speed on 2026-12-06 at about 09:55 UTC with `node scripts/solana/own-env.ts` (own devnet keys, koiafk TEST mint, not DEVGEL), fresh clone of `main` at `d1b759a`, real Telegram approval pressed by hand: 15 of 15 checks PASS, `ran 3:00 of a 3:00 slot`. Devnet steps: vault creation, a 1.20 ₾ payment captured on devnet, an unlisted shop refused on chain (`MerchantNotAllowed`) with the Gateway skipped, vault revoked on chain with Gateway revocation confirmed. Bank and shops are MOCK. An earlier run at `975158a` without keys: 11 checks PASS, devnet check NOT RUN. If the browser fails on stage, use this.

## Failure walk-through

### A. Poisoned shop

1. Attack Lab (`/attack-lab`), "Prompt injection in a shop description", "გაშვება · Fire attack".
2. Read the "What the attacker tried" list aloud: it is the raw hostile text, shown as plain text.
3. Result: STOPPED, quarantine, 6 of 6 flagged, no order. The audit chain verifies.

**Mock:** shop and text. **Limit:** a differently worded attack could pass the detector; descriptions still never reach the planner, and the next two layers do not depend on detection.

### B. Over the limit

1. Attack Lab, "Over-limit purchase". Two agent runs at the same moment each try to buy a 79.00 ₾ item under a 100 ₾ budget.
2. Result: one is paid, the other `BLOCK BUDGET_EXCEEDED`; then a direct bank hold of 240 ₾ gets `402 CAP_EXCEEDED`.

Which probe fires can depend on timing: if the second run already sees the reduced budget, the page reports the agent kept to the limit itself.

### C. Unauthorized merchant

1. `/versus`, "A shop not on the list", "გაშვება · Fire attack".
2. Without keys the verdict is amber: rejected by the application, on-chain NOT RUN. The layer is the **agent's own mandate filter**: it builds no cart, so no payment request reaches the Gateway. Say that.
3. To show the Gateway's rule, act as a hijacked agent:

```
node scripts/dev/demo.ts mandate --rails tbc
node scripts/dev/demo.ts pay grocery
node scripts/dev/demo.ts pay pharmacy
node scripts/dev/demo.ts press approve
node scripts/dev/demo.ts pay injected
node scripts/dev/demo.ts status
node scripts/dev/demo.ts audit
```

Observed: `ALLOW` 59.40, `STEP_UP` 94.30 then approved, then `BLOCK` for 240.00 to kutaisi-market with `MERCHANT_NOT_ALLOWED` and `BUDGET_EXCEEDED`; 9 audit entries, chain intact. This CLI signs with a public development key.

### D. Skip the Gateway

Ask the bank directly for more than the cap (uses the mandate from C):

```
node -e "const id=require('./scripts/dev/.state.json').mandateId; fetch('http://localhost:4100/holds',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({orderId:'ord_bypass00000001',mandateId:id,merchantId:'kutaisi-market',amountTetri:30000,idempotencyKey:'bypass-demo-0001'})}).then(async r=>console.log(r.status,await r.text()))"
```

Observed: `402 CAP_EXCEEDED` from the **mock** bank. A hold under the cap would be accepted, even for the hostile shop: the simulator checks only amount and expiry.

On devnet (needs keys; **not run on this machine**; the same refusal passed in the red team with koiafk's own keys on 2026-12-06, see the README):

```
node scripts/dev/demo.ts mandate --rails "tbc,solana"
node -e "const id=require('./scripts/dev/.state.json').mandateId; fetch('http://localhost:4300/payments',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({orderId:'ord_bypass00000002',mandateId:id,merchantId:'kutaisi-market',amountTetri:5000})}).then(async r=>console.log(r.status,await r.text()))"
```

Expected: `422 VAULT_REJECTED` with `MerchantNotAllowed` (wait for the vault to exist first). Without keys the adapter answers `503 SOLANA_NOT_CONFIGURED`, which proves nothing about the chain.

"Skip" means calling the rail directly. The Gateway process is still running, and the adapter reads the signed mandate from it. The on-chain rules themselves do not depend on the Gateway.

### E. Other attacks in the Attack Lab

All eight reported STOPPED on 2026-12-06: prompt injection; over-limit; wrong category (agent filter); merchant not on the allow-list (agent filter; Solana probe NOT RUN); replayed approval (`APPROVAL_ALREADY_DECIDED`); expired mandate (`MANDATE_EXPIRED`, bank `CAP_EXPIRED`); revoked mandate (`MANDATE_REVOKED`); tampered audit log (hash mismatch on an edited copy).

## Devnet keys

Private keys are not in the repository. The adapter reads `deployer.json`, `agent.json` and `approver.json` from `~/mandati-keys` (or `MANDATI_KEYS`) and requires them to match `scripts/solana/devnet.json`. On the machine that has them, run `pnpm preflight --require-devnet` and `pnpm verify --require-devnet`. Deploying your own copy: `scripts/solana/setup-devnet.sh` (bash, Linux).

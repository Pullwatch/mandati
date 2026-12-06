# STATUS-K2

## Done
- services/agent step 1a: quarantined extractor (raw catalog -> Offer[] source mock + InjectionFlag; English / Georgian / translit / look-alike letters) and planner (Offer[] + mandate -> one Cart per shop). Modes by env EXTRACTOR / PLANNER = rules (default, no key) | api.
- Step 1b: agent server :4500, POST /runs + GET /runs/:runId per docs/API.md, in-memory runs, pays only through Gateway POST /payments/authorize, polls orders on STEP_UP. redteamPoisonedDescription is screened as description text. A shop that tries to instruct the agent is skipped entirely. 25 agent tests.
- Live run (2026-12-05, gateway + tbc-sim MOCK + shops MOCK + approver-bot MOCK): grocery 23.90 + pharmacy 3.40 ALLOW -> held; pharmacy 87.50 STEP_UP -> /dev/press approve -> held; 6 poisoned market products flagged, 0 orders at kutaisi-market (also with category "other" allowed); audit verifies.
- pnpm redteam 7/8: scenario 1 NOT PROVEN here (solana-adapter unconfigured, no devnet keys).
- Fixed after the live run: rules planner matched "USB-C" to vitamin C.

## Next
- K2 app (apps/web).

## Blocked
- api mode never run against a real LLM (no .env / LLM_API_KEY in this worktree).

## Needed from the other side
- Luka: confirm the agent decisions in docs/DECISIONS.md (H5, H8) and the Agent section of docs/API.md.
- Luka: the app must show InjectionFlag.excerpt as plain text (it is raw shop text).
- Luka: confirm the agent env names in docs/DECISIONS.md (H5); add them to .env.example if missing.
- Luka: pnpm-lock.yaml changed (services/agent declares hono, @hono/node-server, zod, shared at the Gateway's versions).

## Web lane (branch k2-web)
- Done: apps/web on :3000, one mobile-first Next.js PWA (manifest, service worker, icons), Georgian UI with English fallbacks. Screens: mandate (browser Ed25519 signing -> POST /mandates), shop (agent POST /runs + polling), approvals and receipts (bank hold, Solana explorer link, audit verify), revoke. Typed client with Zod parsing; labelled MOCK mode when a service is down; 11 tests, build passes.
- Checked in a browser against the real Gateway + tbc-sim + shops: register, ALLOW/STEP_UP/BLOCK receipts, audit verify, revoke. Agent not running there, so Shop was checked in mock only. Solana links not checked live (adapter not running). Android install not tried on a device.
- The browser calls /api/<service>/... on :3000 and the app forwards (Gateway has no CORS). Allow-list: no payments/authorize, approval decide or rail-events.
- Next: live run with the agent :4500; Android check (adb reverse tcp:3000 tcp:3000, since signing and install need localhost or HTTPS); native-speaker proofread of Georgian.
- Needed from the other side: .env.example (optional) NEXT_PUBLIC_GATEWAY_URL, NEXT_PUBLIC_AGENT_URL, NEXT_PUBLIC_TBC_URL, NEXT_PUBLIC_SOLANA_URL (defaults localhost 4000/4500/4100/4300) + a DECISIONS.md line; pnpm-lock.yaml changed (next, react, react-dom; typescript ~5.6.3 because 5.9 fails to type-check packages/shared); app/control inherits only the root layout (fonts, color tokens).

## Attack Lab (branch k2-attacklab)
- Done: http://localhost:3000/attack-lab, 8 one-button attacks, server route POST /api/attack-lab/run (reuses redteam/lib.ts; never calls payments/authorize, only the agent does). Result card: what was tried (plain text), stopping layer, refusal code and who sent it, audit chain check, STOPPED / NOT STOPPED / NOT RUN. 20 new tests (web 31), pnpm test green, web build passes.
- Live run (2026-12-05, `pnpm dev`, no .env, bank + shops + approver MOCK): 8/8 STOPPED, audit verifies. Solana vault probe NOT RUN (adapter unconfigured). Page answered 200; its look was NOT checked in a browser.
- Honest limits: wrong category and unlisted merchant are stopped by the agent's mandate filter before any payment request (with a control run), so Gateway CATEGORY_NOT_ALLOWED / MERCHANT_NOT_ALLOWED are not exercised there (pnpm redteam covers category). TBC sim has no cap revoke. Tamper test edits a copy of the log, not the Gateway DB.
- The lab server presses approve on approvals of its own throwaway mandates (decidedBy attack-lab). With a real Telegram token each such attack sends a real message. The route has no login: anyone who reaches :3000 can fire it.
- Next: browser/projector check; run on Luka's machine with devnet keys; Georgian proofread; test imports other services' sources read-only (in-process stack).
- Needed from the other side: Luka: run the "merchant not on the allow-list" attack with devnet keys; OK a DECISIONS.md line for the web endpoint /api/attack-lab/run (the web server now calls approval decide and tbc /holds for lab mandates).

## Proof page (branch k2-proof, checkpoint 1 of 4; koiafk gave this session the whole K2 web lane)
- Done: http://localhost:3000/proof (?mandate=mnd_...): signature (verified in the browser), canonical hash (vs audit log and vault), Gateway decisions with reason codes, on-chain vault, receipts with devnet Explorer links, Audit verify button (Gateway + browser re-check). Every field labelled ON-CHAIN VERIFIABLE or LOCAL; adapter down / unconfigured / mock mandate show UNAVAILABLE, no numbers. Proof tab added; service worker cache v2. Proxy unchanged (GET solana/vaults/:id was already allowed; test added).
- Checked: web tests (11 new) and type check; production build; browser at 375px and 1280px against this branch's services on spare ports (TBC mandate, STEP_UP approved directly on the scratch Gateway, audit verify OK); unconfigured adapter read through the proxy.
- NOT verified: a real devnet vault and its Explorer links (no keys on this machine). The vault view has only been tested on a hand-made vault object, never rendered with real chain data.
- Next: checkpoint 2 legit vs unauthorized; 3 Georgian UX; 4 polish.
- Needed from the other side: Luka: open /proof for a solana-only mandate with devnet keys.

## Legit vs unauthorized (checkpoint 2)
- Done: /versus and POST /api/versus { case } (legit | unlisted-merchant | over-cap | after-revoke), built on lib/attacklab. Application side: agent refusal, Gateway BLOCK with reason code, MOCK bank. On-chain side: direct adapter payment with the vault read before and after; a program error is shown as "Anchor program", 422 SIGN_REFUSED as "adapter, before signing". Without devnet keys the card says NOT RUN and the verdict is amber "rejected by the application", never green. The web server still never calls /payments/authorize.
- Checked: 8 new tests against the real Gateway/bank/shops/agent in-process; the Solana side only against a FAKE adapter.
- NOT verified: any of it against devnet.

## Georgian UX (checkpoint 3)
- Done: wallet copy rewritten in Georgian with English kept in step; every ReasonCode has title / why / what to do in both (lib/reasons.ts); 4-step family onboarding (payer abroad, recipient in Kutaisi, medicine / groceries presets, 80 GEL threshold, summary before signing); "why am I being asked" card on Shop and Receipts; sliders and presets work in integer tetri; service errors get a Georgian sentence.
- Recipient and sender are stored as lines inside the signed mandate `note` (no contract change). Receipts no longer read the vault on every poll; the link goes to /proof.
- Checked: tests (web 55 pass at this point) and type check. NOT done: no native speaker has read any Georgian.
- NEEDS NATIVE PROOFREADING (all `ka` strings in these files): lib/reasons.ts, lib/family.ts, lib/explain.ts, lib/text.ts, lib/proofText.ts, lib/versus/text.ts, lib/attacklab/text.ts and the probe titles in lib/attacklab/scenarios.ts and lib/versus/scenarios.ts.
- Check first (least sure): "მტკიცებულებათა ჯაჭვი" (chain of evidence); "ანაბეჭდი" for hash; "ვაწერ ხელს" as a button; "აგენტს ნებართვა მიეცით და არა საფულე"; "დაბლოკილია" for a bank hold vs BLOCK; "ყოველი ნაბიჯი ჯაჭვურად იწერება"; "გადახდის რელსი" (rail; may need "გადახდის არხი"); "ადაპტერმა ხელი არ მოაწერა"; "სატესტო მანდატებს ხელს საჯარო სატესტო გასაღები აწერს"; the preset hints; "მიმღები: ..., ქუთაისი" note lines.

## Polish and demo hardening (checkpoint 4) + extras
- Done: loading / empty / error states with retry (Georgian sentence first, then the service's own words), app/error.tsx and app/not-found.tsx, 44px targets, visible focus, reduced motion, darker placeholders, 112.5% base font from 1280px, compact phone banner; service worker cache v3 with the new pages.
- Extra (a): /demo, six steps (sign, grocery ALLOW, pharmacy STEP_UP + approve, over-cap blocked, revoke, audit verify) with PASS / PASS-part-NOT-RUN / NOT RUN / FAIL read from the services.
- Extra (b): real-vs-mock banner on every page (root layout, so app/control gets it too), from GET /api/status (reads every /health).
- Extra (c): accessibility and projector pass as above.
- NEW web endpoints (docs/API.md is shared, not edited): GET /api/status, POST /api/versus { case }, POST /api/demo/press { approvalId, approve }. The last one presses the approver bot's MOCK button, only while the bot is in mock mode and only for mandates whose signed note carries the [DEMO] marker. /api/versus presses approve on its own throwaway mandates, like the attack lab (real Telegram token = real messages). Neither route has a login.
- Checked: browser on a production build against this branch's services on spare ports (approver bot mock, Solana unconfigured): demo end to end (steps 1,2,3,6 PASS; 4,5 PASS with Solana NOT RUN); versus all four cases; Attack Lab first scenario STOPPED; 375px and 1280px without sideways scroll; no targets under 44px on the screens measured at 375px; automated contrast check clean on mandate, shop, receipts, proof, compare, demo, attack lab; no console errors or HTTP >= 400 while clicking through the pages (only Next.js "preloaded but not used" warnings); service worker activated, pages cached, manifest and 3 icons load.
- NOT verified: anything with devnet keys (vault view, on-chain refusals, Explorer links); a real Telegram bot; the actual install prompt / Android install; a real projector; screen reader; reduced-motion in a browser; Georgian by a native speaker.
- Needed from the other side: Luka: run /versus and /demo with devnet keys; OK a DECISIONS.md + API.md line for the three web endpoints; optional .env.example names NEXT_PUBLIC_APPROVER_URL, NEXT_PUBLIC_SHOP_URLS (comma-separated).

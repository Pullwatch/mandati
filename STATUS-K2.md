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

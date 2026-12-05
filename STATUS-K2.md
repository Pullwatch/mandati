# STATUS-K2

## Done
- services/agent step 1a: quarantined extractor (raw catalog -> Offer[] source mock + InjectionFlag; English / Georgian / translit detector) and planner (Offer[] + mandate -> one Cart per shop). Modes by env EXTRACTOR / PLANNER = rules (default, no key) | api. Tests green, no key needed. api mode is tested with fake models only, never against a real LLM.

## Next
- Step 1b: agent server :4500 with POST /runs and GET /runs/:runId, Gateway client, live run with Gateway, tbc-sim and shops.

## Blocked
- Live run needs the shop servers :5001-5003 (K1 step 2b, not in main yet).

## Needed from the other side
- Luka: confirm the agent env names in docs/DECISIONS.md (H5); add them to .env.example if missing.
- Luka: pnpm-lock.yaml changed (services/agent declares hono, @hono/node-server, zod, shared at the Gateway's versions).

## Web lane (branch k2-web)
- Done: apps/web on :3000, one mobile-first Next.js PWA (manifest, service worker, icons), Georgian UI with English fallbacks. Screens: mandate (browser Ed25519 signing -> POST /mandates), shop (agent POST /runs + polling), approvals and receipts (bank hold, Solana explorer link, audit verify), revoke. Typed client with Zod parsing; labelled MOCK mode when a service is down; 11 tests, build passes.
- Checked in a browser against the real Gateway + tbc-sim + shops: register, ALLOW/STEP_UP/BLOCK receipts, audit verify, revoke. Agent not running there, so Shop was checked in mock only. Solana links not checked live (adapter not running). Android install not tried on a device.
- The browser calls /api/<service>/... on :3000 and the app forwards (Gateway has no CORS). Allow-list: no payments/authorize, approval decide or rail-events.
- Next: live run with the agent :4500; Android check (adb reverse tcp:3000 tcp:3000, since signing and install need localhost or HTTPS); native-speaker proofread of Georgian.
- Needed from the other side: .env.example (optional) NEXT_PUBLIC_GATEWAY_URL, NEXT_PUBLIC_AGENT_URL, NEXT_PUBLIC_TBC_URL, NEXT_PUBLIC_SOLANA_URL (defaults localhost 4000/4500/4100/4300) + a DECISIONS.md line; pnpm-lock.yaml changed (next, react, react-dom; typescript ~5.6.3 because 5.9 fails to type-check packages/shared); app/control inherits only the root layout (fonts, color tokens).

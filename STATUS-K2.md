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

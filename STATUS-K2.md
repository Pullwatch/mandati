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

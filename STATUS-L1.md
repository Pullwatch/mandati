# STATUS-L1

## Done
- packages/shared v0: schemas, money/ids, Ed25519 signing, audit chain, 12 fixtures, 9 contract tests green.
- docs/API.md v0 (Gateway, approver, Solana final; TBC sim, agent, merchants drafted for koiafk).
- services/gateway v0 on :4000 (Hono + node:sqlite, `./data/gateway.db`): every Gateway endpoint in docs/API.md, rules R-MANDATE..R-STEPUP, per-mandate lock (no overspend under concurrency), idempotency, STEP_UP approvals with re-check, rail calls (TBC hold / Solana pay), /rail-events state machine, hash-chained audit + /audit/verify tied to the mandate hash. 23 tests green. Curl smoke test OK.
- services/approver-bot v0 on :4600: Georgian Telegram message with approve/deny buttons, long polling, only TELEGRAM_CHAT_ID may press, outcome shown in chat; mock mode + POST /dev/press without a token. 9 tests incl. in-process e2e with the real Gateway. Live mock run: STEP_UP -> message -> press -> Gateway acted.
- scripts/dev/demo.ts: `node scripts/dev/demo.ts run|health|mandate|pay|press|rail-event|status|audit` drives the whole Gateway story by hand (DEV fixture key; rail-event is a labelled MOCK of K1's relay). Verified live against gateway + bot.

- Gateway revoke now reaches lock #2: POST /mandates/:id/revoke also calls solana-adapter POST /vaults/:id/revoke when the mandate has the solana rail (best effort, logged; repeat revoke retries it). Response shape unchanged ({ mandateId, status: "revoked" }); no API shape change, so nothing for DECISIONS.md. Test extended (23 green).
- GATE 1 (H6) PASSED on main @ e651774 + revoke fix, 2026-12-05 ~11:20 UTC. All up: gateway 4000, tbc-sim 4100 (mock), shops 5001-5003 (mock), solana-adapter 4300 (devnet), approver-bot 4600 (mock). Mandate mnd_2pkw8ppx1dsn3dvqrab4 (250 GEL, step-up 80, tbc+solana; vault 8Bcd3GKZur3JXLa6toSNENF1iW89YXQLdBWw3jaifwdH created at registration). By curl: POST /payments/authorize grocery 59.40 -> ALLOW (live shop quote) -> order held (hold_94e81c7f99cc7ef8e81e) -> tbc-sim capture -> relay -> order captured; budget spent 59.40; /audit/verify ok.
  Same run, rest of the story: pharmacy 94.30 STEP_UP (threshold only, price verified) -> mock press approve -> held; injected 240 to kutaisi-market -> BLOCK (MERCHANT_NOT_ALLOWED + BUDGET_EXCEEDED); price-jump -> STEP_UP PRICE_CHANGED -> deny -> blocked; grocery on solana -> ALLOW -> captured on devnet (3kz7hCsN...); Gateway revoke -> vault revoked on-chain (4Cn1nvrm...). Audit: 18 entries, chain intact.
  Note: on a fresh pull run `pnpm install` (new packages from K1 are not linked otherwise; merchants crashed with ERR_MODULE_NOT_FOUND until then).
- 2026-12-05 on main @ 99517ac with devnet keys: `pnpm redteam` 8/8 PASS (scenario 1: 422 VAULT_REJECTED MerchantNotAllowed). Agent :4500 against the Gateway: run 1 pharmacy 9.60 + grocery 11.90 ALLOW -> held, kutaisi-market 6 flagged / 0 orders; run 2 pharmacy 138.00 STEP_UP -> agent awaiting_approval -> mock /dev/press approve -> agent saw held -> done. Audit 10 entries intact.
- Found: `pnpm dev` crashes with no root .env (`node --watch --env-file-if-exists` tries to watch a missing file, ENOENT). Workaround: create .env. Also .env.example's AGENT_KEYPAIR_PATH=./.keys/agent.json overrides the adapter default ~/mandati-keys/agent.json, so a copy of .env.example makes the adapter "unconfigured". Both matter for H20 (fresh clone).

## Demo hardening (branch l1-demo-hardening, koiafk's session, authorised for the Gateway/scripts lane)

### CP1 fresh-clone audit (2026-12-06, Windows 11, Node 22.23.5, pnpm 12.26.0, no devnet keys)
Clone of origin/main @ b269167 in %TEMP%\mnd-audit. install, test (155 pass, 1 skipped), build: green. The k2-readme demo steps in Windows PowerShell: scenes 1-3 and the agent run as described; `pnpm redteam` 7/8 (scenario 1 needs devnet keys).

Found and fixed:
- Copied .env.example set AGENT_KEYPAIR_PATH=./.keys/agent.json, hiding ~/mandati-keys/agent.json. The adapter now ignores exactly that old line when the file does not exist, and says so.
- A keypair file with broken JSON would crash the adapter with a parser message quoting the file (possible key bytes in the log). Now reported by path only.
- No root .env: STATUS-L1 reported a `pnpm dev` crash on Linux. `pnpm dev` now creates an empty .env first. On Windows it never crashed; Linux NOT re-tested.
- Node floor was ">=22" but .ts services need 22.18: engines updated, `pnpm dev` refuses older Node with a message (older Node not tried).
- demo.ts printed MODULE_TYPELESS_PACKAGE_JSON on every command (root package.json now "type": "module"); `health` showed web down during Next's first compile.

Found, needs a decision (not changed):
- README: main had only a placeholder during the audit; PR #10 (k2-readme) merged right after. K2: update its AGENT_KEYPAIR_PATH / empty-.env advice and its "simulate-before-sign is not implemented" line (it is, on main).
- .env.example: delete the AGENT_KEYPAIR_PATH line. This session cannot read or edit .env.example (local deny rule).
- All services and web listen on 0.0.0.0 (anyone on the network can reach :4000). CP4 adds an opt-in approval token; binding to localhost is a separate choice.
- `pnpm dev` in a very deep folder fails on Windows (pnpm 12 task-state path over 260 chars). Clone to a short path.
- `next dev` rewrites apps/web/next-env.d.ts (clone shows as modified) and writes apps/web/AGENTS.md (`agentRules: false` in next.config turns that off). K2.
- pnpm version is not pinned (no packageManager field); only 12.26.0 tried.
- scripts/solana/setup-devnet.sh is bash/Linux only (allowed there); the demo does not need it.

### CP2 one-command stack (run on Windows without devnet keys)
- `pnpm dev` (scripts/dev/stack.ts): merchants, tbc-sim, solana-adapter, approver-bot -> gateway -> agent -> web, health check per port (a foreign program on a port is refused), coloured table with REAL / MOCK / STUB. No file watching unless `pnpm dev --watch` (change from before). Secrets from .env are redacted from all service output. `pnpm dev:stop` stops it from another terminal and also finds left-overs of this clone by command line.
- Without devnet keys there is no fake Solana service: the real adapter runs as a STUB that answers 503 to everything, so nothing can look like devnet.
- Preflight is `pnpm preflight` (or `pnpm run doctor`): `pnpm doctor` is a pnpm built-in that wins over scripts. `--require-devnet` makes keys and RPC mandatory.
- All services and the web app bind to 127.0.0.1; HOST overrides. gateway and merchants now read the root .env.
- package.json pins pnpm@12.26.0 (pnpm-lock.yaml gained its packageManagerDependencies block). Other pnpm majors fail preflight.
- apps/web/next-env.d.ts is gitignored (needs `git rm --cached` in the commit).
- Long paths: `pnpm dev` ran from a 193-character folder; `pnpm -r` (test, build) failed at 128. Warned at start, FAIL in preflight above 120.
- Checked: start, double start refused, dev:stop, killed runner, left-over service. NOT checked: Linux/macOS, Ctrl+C by hand in a real terminal, `--watch`, `pnpm --filter @mandati/web start`.

### CP3 end-to-end smoke test
- `pnpm demo:smoke` (scripts/dev/smoke.ts + story.ts) uses the running stack or starts and stops its own; one table, exit 1 on any FAIL. Steps: health, register (DEV fixture key), agent groceries ALLOW, agent pharmacy STEP_UP, approve via approver /dev/press, price jump STEP_UP, over-limit BLOCK, poisoned shop 0 orders, direct bank hold 402, revoke + refused payment, audit chains, 4 devnet steps.
- Windows run without keys: 11 PASS, 0 FAIL, 4 NOT RUN (devnet). With a foreign program on :4000: FAIL rows, exit 1.
- NOT checked: the devnet steps (need keys), real Telegram mode (the approve step reports NOT RUN there).

### CP4 opt-in APPROVER_TOKEN
- Set APPROVER_TOKEN in .env: POST /approvals/:id/decide needs header x-approver-token (401 APPROVER_TOKEN_REQUIRED, 403 APPROVER_TOKEN_INVALID, checked before the approval is looked up). Unset: unchanged, Gateway logs a warning at start.
- Consumers checked: approver-bot (sends it; its mock /dev/press now requires it too, else :4600 would approve for anyone); apps/web Attack Lab (calls decide through redteam/lib.ts `call`, which adds the header for decide and dev/press only); redteam scenario 3 (same helper; `pnpm redteam` now reads .env); scripts/dev/demo.ts (both paths); scripts/dev/story.ts (smoke gained "approval without token refused"); web proxy allow-list (decide not exposed, unchanged, client headers are not forwarded); agent (never decides); solana-adapter (only reads approvals).
- Run with a token on Windows: smoke 12 PASS; redteam 7/8 (scenario 1 needs keys); Attack Lab replayed-approval, revoked-mandate, expired-mandate stopped; token absent from the stack log. Tests: gateway +3, approver-bot +3.
- NOT covered: the token protects only deciding. /rail-events, /mandates/:id/revoke, approver-bot /notify and the rails have no authentication (127.0.0.1 binding is what limits them). Not tried with a real Telegram token.

### CP5 revocation consistency (services/gateway/src/revocation.ts)
k1-tbc-compat is on main now (PR #11), so this is built on the sim's real routes behind the `RevocationRails` interface (rails.ts): GET /holds?mandateId= and POST /holds/:id/release, plus the adapter's vault revoke. No release-only stub.
- Revoke waits for an in-flight payment, then releases every held hold the bank lists for the mandate (also lost-answer and direct holds), re-reads, and fixes order states. Retries 1s..60s forever, stored in SQLite (`revocations` table), resumed at Gateway start (also for mandates revoked before this change).
- Both rails must confirm. New GET /mandates/:id/revocation (docs/API.md); packages/shared and the revoke response are unchanged. A pending approval stays pending and is blocked MANDATE_REVOKED if approved (Attack Lab relies on that).
- Late / duplicate bank callbacks are accepted as no-ops; partial capture reports capturedTetri; capture beating the release ends "captured".
- Vault revocation is audited as rail.released with refId = mandateId (no new audit type).
- `pnpm dev` now also starts tbc-adapter :4150 (merged by K1; it binds 127.0.0.1 itself, HOST does not move it). Its reconciler releases the same holds every 15s; both are idempotent.
- Tests: gateway 42 (15 revocation cases + 1 against the real tbc-sim over a socket). Live on Windows: smoke 12 PASS / 5 NOT RUN, Attack Lab revoked / over-limit / expired / injection stopped, redteam 7/8, a half-confirmed revocation resumed after a restart.
- NOT verified: vault revoke on devnet (no keys: such mandates stay "pending" with SOLANA_NOT_CONFIGURED). The sim has no cap revoke (capClosed: false). The adapter can still create a vault for a revoked mandate if asked directly (L2). A request still travelling to the bank when the list is read would be caught only by its callback or the next status read. Partial capture still counts the full order amount against the budget (old open item). The web app does not show the revocation status yet (K2).

### CP6 rehearsal
- `pnpm demo:rehearse` (scripts/dev/rehearse.ts): 9 timed steps, 180s, real HTTP calls, SAY / REAL / MOCK lines per step; `--step` (Enter), `--fast`. Devnet steps run only with keys (vault is created at signing time so it is ready); otherwise it prints that the chain lock is not being shown. "Skip the Gateway" calls the rails directly; the Gateway process is not switched off.
- Run at real speed on Windows: 3:00, all PASS, devnet NOT RUN. NOT checked: `--step`, real Telegram mode, devnet path, a human reading the lines in the time given.

### CP7 pre-submission check
- `pnpm verify` (scripts/dev/verify.ts): preflight, `pnpm typecheck` (new, 10 projects, apps/web's TypeScript 5.6.3, no new dependency), all tests, smoke, redteam; one table; exit 1 on FAIL; `--require-devnet`, `--strict`. Run it with the stack stopped. Redteam scenario 1 without keys shows NOT RUN, never PASS.
- Fresh clone + this tree, PowerShell, .env copied from .env.example: 5 PASS, 0 FAIL, 3 NOT RUN (devnet x2, APPROVER_TOKEN unset); 227 tests passed, 1 skipped (IDL).
- Typecheck found and fixed: findLast needed lib ES2023 (solana-adapter), 3 test-only type errors (shared, agent, tbc-adapter). erasableSyntaxOnly is not checked (TS 5.6 predates it).

### For the other side / shared files
- .env.example (a person must edit it): delete the AGENT_KEYPAIR_PATH line; add HOST (default 127.0.0.1), APPROVER_TOKEN, and K1's TBC_* names.
- K2 README is now stale: AGENT_KEYPAIR_PATH / "pnpm dev crashes without .env" advice, "services listen on all network interfaces", "revoking does not release holds", "simulate-before-sign is not implemented"; add pnpm preflight / demo:smoke / demo:rehearse / verify.
- Luka: package.json, pnpm-lock.yaml (packageManager), docs/API.md, docs/DECISIONS.md (H18), a packages/shared test changed. Run `pnpm verify --require-devnet` with the keys. Pulling this deletes the tracked apps/web/next-env.d.ts (next dev recreates it).

## Audit fixes (branch audit-fixes, 2026-12-06, koiafk's session, authorised across Gateway / adapter / web proxy)

### CP1 cumulative approval (R-CUMULATIVE)
- Done: orders of a mandate in authorized / held / captured (approved ones included, once each) created in the last 24h (STEP_UP_WINDOW_HOURS) count; if that plus the new amount is above stepUpAboveTetri the decision is STEP_UP CUMULATIVE_STEP_UP_THRESHOLD (new ReasonCode in packages/shared; web texts, explain, approver-bot message updated; redteam needs no change). A single amount above the threshold keeps ABOVE_STEP_UP_THRESHOLD.
- Behaviour change: after the total passes the threshold, every further payment in the window asks, also after an approval. Pending, blocked, denied, failed, released, refunded do not count.
- Tests: gateway/test/cumulative.test.ts (8); the concurrency test now expects 1 ALLOW + 2 STEP_UP.
- Not covered: direct calls to the rails bypass the Gateway rule (see services/solana-adapter/AUDIT.md).

### CP2 / CP3 (details in STATUS-L2)
- Adapter asks the Gateway before vault creation and payment, fails closed. Taken vault address: new ReasonCode VAULT_ADDRESS_TAKEN, rule R-VAULT, audit rail.failed, railErrors on POST /mandates, revocation confirms it as no_vault. If the adapter was unreachable at registration the flag is not set; the adapter then still refuses to pay (VAULT_STATE_MISMATCH). The web signing screen does not show railErrors yet (K2); receipts and reason texts do show the BLOCK.

### CP4 demo button with APPROVER_TOKEN
- apps/web /api/demo/press now sends x-approver-token from the server's environment (web.mjs loads the root .env). Fixes PRESS_FAILED 401. Test with the real Gateway and mock bot: without the token still refused, with it approved, token not in the answer. Note: whoever can reach :3000 can press for Demo Mode mandates (same restrictions as before: mock bot, signed demo marker).

### CP5 docs and final run
- services/solana-adapter/AUDIT.md: status table for the three devnet findings and the program follow-up. README not edited (text given to koiafk).
- Windows, no devnet keys: pnpm test 262 pass, 0 fail, 1 skipped; typecheck 10 projects; pnpm demo:smoke 12 PASS, 0 FAIL, 5 NOT RUN (devnet x4, APPROVER_TOKEN unset).
- NOT verified: anything on devnet, redteam, demo:rehearse, the web app in a browser, real Telegram.
- Stale after merging main (PR #16, #17): scripts/solana/devnet-flow.ts expects the old behaviour (Revoked from the program after revoke, existing:true for a squatted vault, split payments ALLOW); README and docs/SECURITY.md list splitting / revoked vault as unfixed.
- .env.example (a person must edit it): add optional STEP_UP_WINDOW_HOURS (default 24).

## Next
- H10 with K2: agent pays through POST /payments/authorize only; shapes unchanged.
- Open question (product): revoking a mandate does not release TBC holds already placed (pharmacy hold stayed "held"). tbc-sim has POST /holds/:id/release; decide whether revoke should release un-captured holds.
- Try the bot with a real Telegram token (Luka: create bot via @BotFather, put TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID in .env).
- apps/web/app/control: control panel (mandate status, orders, audit verify).

## Blocked
- Nothing.

## Needed from the other side
- koiafk: review docs/API.md sections TBC sim, Agent, Merchants and the RailEvent shape; confirm or edit, then log in DECISIONS.md.

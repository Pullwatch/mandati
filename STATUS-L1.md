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

## Next
- H10 with K2: agent pays through POST /payments/authorize only; shapes unchanged.
- Open question (product): revoking a mandate does not release TBC holds already placed (pharmacy hold stayed "held"). tbc-sim has POST /holds/:id/release; decide whether revoke should release un-captured holds.
- Try the bot with a real Telegram token (Luka: create bot via @BotFather, put TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID in .env).
- apps/web/app/control: control panel (mandate status, orders, audit verify).

## Blocked
- Nothing.

## Needed from the other side
- koiafk: review docs/API.md sections TBC sim, Agent, Merchants and the RailEvent shape; confirm or edit, then log in DECISIONS.md.

# STATUS-L1

## Done
- packages/shared v0: schemas, money/ids, Ed25519 signing, audit chain, 12 fixtures, 9 contract tests green.
- docs/API.md v0 (Gateway, approver, Solana final; TBC sim, agent, merchants drafted for koiafk).
- services/gateway v0 on :4000 (Hono + node:sqlite, `./data/gateway.db`): every Gateway endpoint in docs/API.md, rules R-MANDATE..R-STEPUP, per-mandate lock (no overspend under concurrency), idempotency, STEP_UP approvals with re-check, rail calls (TBC hold / Solana pay), /rail-events state machine, hash-chained audit + /audit/verify tied to the mandate hash. 23 tests green. Curl smoke test OK.
- services/approver-bot v0 on :4600: Georgian Telegram message with approve/deny buttons, long polling, only TELEGRAM_CHAT_ID may press, outcome shown in chat; mock mode + POST /dev/press without a token. 9 tests incl. in-process e2e with the real Gateway. Live mock run: STEP_UP -> message -> press -> Gateway acted.
- scripts/dev/demo.ts: `node scripts/dev/demo.ts run|health|mandate|pay|press|rail-event|status|audit` drives the whole Gateway story by hand (DEV fixture key; rail-event is a labelled MOCK of K1's relay). Verified live against gateway + bot.

## Next
- Try the bot with a real Telegram token (Luka: create bot via @BotFather, put TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID in .env).
- apps/web/app/control: control panel (mandate status, orders, audit verify).
- H6 gate together with K1: mandate -> cart -> ALLOW -> hold -> capture by curl.

## Blocked
- H6 needs K1's tbc-sim (/caps, /holds) and shops' POST /quote. Without a shop quote every payment is STEP_UP (PRICE_CHANGED "could not be verified") by design.

## Needed from the other side
- koiafk: review docs/API.md sections TBC sim, Agent, Merchants and the RailEvent shape; confirm or edit, then log in DECISIONS.md.
- K1: shops must answer POST /quote { items: [{ sku, quantity }] } -> { totalTetri, items: [{ sku, unitPriceTetri }] }, and tbc-sim POST /holds must return { holdId }.

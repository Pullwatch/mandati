# STATUS-L1

## Done
- packages/shared v0: schemas, money/ids, Ed25519 signing, audit chain, 12 fixtures, 9 contract tests green (`pnpm test`).
- docs/API.md v0 (Gateway, approver, Solana final; TBC sim, agent, merchants drafted for koiafk).

## Next
- services/gateway: Hono + SQLite, POST /mandates, POST /payments/authorize rules R-MANDATE..R-STEPUP, audit writes.

## Blocked

## Needed from the other side
- koiafk: review docs/API.md sections TBC sim, Agent, Merchants (and RailEvent shape); confirm or edit, then log in DECISIONS.md.

# Mandati: architecture

Prototype. The bank and shops are mocks; the chain is Solana devnet. Contracts: [API.md](API.md). Trust analysis: [SECURITY.md](SECURITY.md).

## Services

| Service | Port | Folder | Role | Real or mock |
|---|---|---|---|---|
| web (Next.js PWA) | 3000 | `apps/web` | UI, and a server-side allow-listed proxy to the services | real |
| Gateway | 4000 | `services/gateway` | rules, orders, approvals, revocation, audit log | real |
| TBC simulator | 4100 | `services/tbc-sim` | caps, holds, refunds, TBC-shaped routes | mock |
| tbc-adapter | 4150 | `services/tbc-adapter` | one bank interface, callback receiver, reconciler | real code; mock bank in `sim`, untested in `tbc` |
| solana-adapter | 4300 | `services/solana-adapter` | builds, checks, simulates, signs devnet transactions | real (devnet); `unconfigured` without keys |
| agent | 4500 | `services/agent` | extractor, planner, runs | real; rules mode by default |
| approver-bot | 4600 | `services/approver-bot` | Telegram approvals | mock without a token |
| pharmacy, grocery, market | 5001-5003 | `services/merchants` | catalogs and quotes; the market is hostile | mock |

Also: `packages/shared` (Zod schemas, money, signing, audit hashing), `programs/mandate_vault` (Anchor), `redteam`, `scripts/dev`.

Stack: TypeScript, pnpm workspaces, Hono, Zod, SQLite (`node:sqlite`), Next.js, Anchor.

## Starting the stack

`pnpm dev` (`scripts/dev/stack.ts`) starts in waves and waits for each health check: merchants, tbc-sim, solana-adapter, approver-bot; then Gateway; then agent and tbc-adapter; then web. Secrets from `.env` are redacted from service output. Services bind to 127.0.0.1 unless `HOST` is set; tbc-adapter always binds 127.0.0.1.

## Flows

### Registration

`web` signs in the browser, `POST /mandates` on the Gateway verifies the signature and writes `mandate.registered` with the mandate hash. The Gateway then asks the rails: `POST /caps` on the bank, `POST /vaults` on the adapter. Both are best effort.

### Purchase

1. `POST /runs` on the agent with a request in Georgian.
2. The agent fetches catalogs. The extractor turns them into typed `Offer` objects and `InjectionFlag` warnings.
3. The planner builds one cart per shop from offers only.
4. `POST /payments/authorize` on the Gateway, which quotes the shop itself and evaluates the rules.
5. `ALLOW`: bank `POST /holds` (order `held`) or adapter `POST /payments` (order `captured`).
6. `STEP_UP`: an approval is created, the Gateway calls approver-bot `POST /notify`, the bot calls `POST /approvals/:id/decide`. BLOCK rules run again.

The agent pays on the bank rail if the mandate allows it, otherwise on Solana (`services/agent/src/runs.ts`).

### Signing a Solana payment

The adapter builds the transaction unsigned, checks its bytes, checks the vault against the signed mandate, simulates it, compares balance changes, and only then signs (`services/solana-adapter/src/guard.ts`). Refusals: `422 VAULT_REJECTED` (the program, in simulation or at send) or `422 SIGN_REFUSED` (the adapter). `GET /vaults/:mandateId` returns the chain state and the newest 5 receipts. Tested against a mock chain; **UNVERIFIED** against real devnet.

### Revocation

`POST /mandates/:id/revoke` stops new payments at once, waits for a payment in flight, releases every held bank hold, and revokes the vault. Retries run from 1 s up to 60 s, progress is stored, and unfinished revocations resume at startup. `GET /mandates/:id/revocation` reports `confirmed` only when every rail of the mandate has confirmed. The reconciler in tbc-adapter also releases holds of revoked mandates; both are idempotent.

### Bank state back to the Gateway

- Direct holds: tbc-sim relay to `POST /rail-events`.
- TBC-shaped payments: `{PaymentId}` callback to tbc-adapter `/callback`, which reads the payment and then reports.
- Missed messages: the reconciler every 15 s.

The Gateway does not create payments through tbc-adapter.

### Audit

Each entry hashes the previous one. `GET /audit/verify` also requires the chain to start with the hash of the stored signed mandate. The `/proof` page and the red team re-verify independently.

## Web routes

The browser talks only to `:3000`. `apps/web/lib/proxy.ts` forwards an allow-list that excludes payment authorization, approval decisions and rail events.

Server routes of the web app (they are not listed in API.md):

| Route | What it does |
|---|---|
| `GET /api/status` | reads every `/health` for the REAL / MOCK / DOWN banner |
| `POST /api/versus { case }` | runs `legit`, `unlisted-merchant`, `over-cap` or `after-revoke` on throwaway mandates |
| `POST /api/attack-lab/run { scenario }` | runs one of eight attacks on throwaway mandates |
| `POST /api/demo/press { approvalId, approve }` | presses the mock button, only in bot mock mode and only for mandates signed with the demo marker |

`/api/versus` and `/api/attack-lab/run` approve their own mandates' approvals and call the bank and adapter directly to test them. They never call `/payments/authorize`; only the agent does. None of these routes has a login.

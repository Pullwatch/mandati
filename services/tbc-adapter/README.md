# tbc-adapter (:4150)

One bank interface (`createPreAuth`, `status`, `complete`, `cancel`, `refund`), two modes. API: `docs/API.md`.

## Real vs mock

| Part | `TBC_MODE=sim` (default) | `TBC_MODE=tbc` |
|---|---|---|
| Bank | **MOCK** (`services/tbc-sim`) | TBC Checkout API, **UNTESTED** against the real API |
| Money | **MOCK**, nothing moves | whatever the supplied TBC account does |
| Customer approval page, test cards, declines | **MOCK** | TBC's own page; never exercised |
| Per-mandate cap (lock #1) | **MOCK bank** enforces it | **does not exist** on TBC |
| Callback and retry timing | **MOCK** (2s, 60s, 300s are ours) | TBC sends it; its retry schedule is not in the docs we read |
| Request and response shapes | written from the public TBC docs | same code, unverified |
| Adapter logic, tetri/GEL conversion, reconciler | real code, tested against the mock | same code |
| Gateway integration | the Gateway still calls tbc-sim `/holds` directly | **not wired** |

## Run

`pnpm dev` starts it with everything else. For `tbc` mode set in `.env` (never commit): `TBC_MODE=tbc`, `TBC_CLIENT_ID`, `TBC_CLIENT_SECRET`, `TBC_API_KEY`, and `TBC_CALLBACK_URL` (public HTTPS, forwarding **only** `/callback`) or the callback set in the TBC merchant dashboard. The base URL is fixed to `https://api.tbcbank.ge`; credentials are never logged.

## Limits

- Listens on 127.0.0.1 with no caller authentication: anyone on this machine can complete, cancel or refund.
- Real TBC cannot list payments, so in `tbc` mode the reconciler only sees payments made through the adapter and mandates added with `POST /watch`.
- Refunds go through `/cancel` with an amount, as the public docs show. The docs limit a same-day partial cancel to one; the simulator does not copy that limit.

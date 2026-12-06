# tbc-sim (:4100)

**SIMULATED bank. Not TBC. No real money.** Routes, test cards and decline triggers: `docs/API.md`.

## Real vs mock

| Part | Status |
|---|---|
| Bank, accounts, money | **MOCK** |
| `/v1/tpay/*` routes | **MOCK** shaped after the public TBC Checkout docs, not verified against TBC |
| `/v1/tpay/payments/:payId/refund` | **MOCK** alias; the public docs refund through `/cancel` |
| Access token and credentials | **MOCK** (fixed public values) |
| Approval page, test cards, decline codes | **MOCK** |
| Callbacks (`{PaymentId}`, retries 2s/60s/300s, loopback only, in memory) | **MOCK** |
| Per-mandate cap, `/caps`, `/holds`, `/refunds` | **MOCK** bank rules; real code, tested. Real TBC has no such cap |

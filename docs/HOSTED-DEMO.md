# Hosted demo (Vercel, web app only)

One public URL; a judge opens it and uses the normal desktop app (icon rail, top bar, mandate form, shop, orders, proof, attack lab). The phone view is one link away. No backend runs.

## Vercel settings

| Setting | Value |
|---|---|
| Framework preset | Next.js |
| Root Directory | `apps/web` |
| Include files outside the Root Directory | **ON** (the app imports `packages/shared` and `redteam/`) |
| Install Command | `cd ../.. && npx -y pnpm@12.26.0 install --frozen-lockfile` |
| Build Command | `cd ../.. && npx -y pnpm@12.26.0 --filter ./apps/web build` |
| Environment variable | `NEXT_PUBLIC_HOSTED_DEMO=1` (set for Production and Preview, before the build) |

`NEXT_PUBLIC_*` values are baked in at build time: change the variable, then redeploy.

## What the visitor sees

The browser answers its own `/api/*` calls from recorded data (`apps/web/lib/hostedDemo.ts`); every page carries a **Demo data** badge.

| Page | Status |
|---|---|
| `/` | Works. The normal mandate form; signing creates a real Ed25519 signature in the browser, and the fake Gateway remembers the mandate. |
| `/shop` | Works. Recorded mock-shop catalogs (`hostedCatalog.ts`); the run is recorded (grocery 59.40 ₾ allowed, pharmacy 94.30 ₾ above the 80 ₾ limit). The poisoned description is the recorded fixture text, shown only as a flagged excerpt. |
| `/orders` | Works. Orders, the hash-chained audit trail (built and verified in the browser), the **Approve (demo)** / **Deny (demo)** buttons, Revoke. |
| `/proof` | Works. Signature, hash, decisions and audit chain are checked in the browser. The on-chain vault section says "vault not found": a mandate signed here has no Solana vault. |
| `/attack-lab`, `/versus` | Work with RECORDED results; a note on the page says nothing ran live. |
| `/control/phone` | Works (own recorded mandate). Linked from the nav as "Phone view". |
| `/demo` | Shows the "needs the local stack" notice (`/local-stack`): it starts real services and presses real Telegram buttons. |

- A mandate you sign on the desktop is separate from the phone view's shipped demo mandate.
- State lives in the browser tab (sessionStorage): reloads and page changes keep it, a new tab starts fresh.
- The service-status chips and the "Switch mandate" panel are hidden.

## What the hosted demo does NOT show

- No real Gateway: decisions are not made by the rules engine. The shop run, orders and approval are recorded demo data (`apps/web/lib/hostedDemo.ts`, built from the shared fixtures).
- No real AI agent, no shops, no extractor/planner calls. The "poisoned description" is the recorded fixture text.
- No Telegram: the approval is decided with demo buttons in the app. The real system uses Telegram.
- No Solana: the vault is a placeholder, not an on-chain account, and has no Explorer links. Nothing is read from devnet.
- No bank simulator (hold/capture).
- Attack lab and Versus show recorded results; nothing is fired. Run `pnpm dev` locally for the real thing (see README).
- The phone view's mandate is the shared fixture with its dates moved to "now" and is not re-signed. A desktop mandate is signed in your browser and not re-verified by the fake Gateway.

Without `NEXT_PUBLIC_HOSTED_DEMO=1` the app behaves exactly as in the local stack.

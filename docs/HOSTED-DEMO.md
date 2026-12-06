# Hosted demo (Vercel, web app only)

One public URL; a judge opens it and clicks through the phone demo. No backend runs.

## Vercel settings

| Setting | Value |
|---|---|
| Framework preset | Next.js |
| Root Directory | `apps/web` |
| Include files outside the Root Directory | **ON** (the app imports `packages/shared` and `redteam/`) |
| Install Command | `pnpm install --frozen-lockfile` |
| Build Command | `pnpm build` |
| Environment variable | `NEXT_PUBLIC_HOSTED_DEMO=1` (set for Production and Preview, before the build) |

`NEXT_PUBLIC_*` values are baked in at build time: change the variable, then redeploy.

## What the visitor sees

- `/` redirects to `/control/phone`.
- Pages that need the local stack (`/shop`, `/orders`, `/proof`, `/attack-lab`, `/demo`, `/versus`) redirect to `/local-stack`: "This page needs the local stack. See the README to run it, or use the phone demo." (Georgian + English).
- The phone demo works end to end on in-browser demo data: Home, Shop (type or pick an example request), the step-up approval (94.30 ₾ is above the 80 ₾ limit; the Approvals tab has **Approve (demo)** / **Deny (demo)**), Payments, Audit (the hash chain is built and verified in the browser), Vault, Attack lab, Revoke.
- Data lives in memory: reloading the page resets the demo.
- The "Demo data" badge stays on the screens that show it.

## What the hosted demo does NOT show

- No real Gateway: decisions are not made by the rules engine. The shop run, orders and approval are recorded demo data (`apps/web/lib/hostedDemo.ts`, built from the shared fixtures).
- No real AI agent, no shops, no extractor/planner calls. The "poisoned description" is the recorded fixture text.
- No Telegram: the approval is decided with demo buttons in the app. The real system uses Telegram.
- No Solana: the vault is a placeholder, not an on-chain account, and has no Explorer links. Nothing is read from devnet.
- No bank simulator (hold/capture).
- Attack lab shows recorded results; nothing is fired. Run `pnpm dev` locally for the real thing (see README).
- The mandate is the shared fixture with its dates moved to "now" and is not re-signed.
- The demo panel (live service status) and "Switch mandate" are hidden.

Without `NEXT_PUBLIC_HOSTED_DEMO=1` the app behaves exactly as in the local stack.

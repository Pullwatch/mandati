# GIT RULE (strict, read first)
Claude never runs git add, git commit, git push, git merge, gh pr or gh repo create. git status, diff, log and pull --rebase are allowed. Never write Co-Authored-By or any Claude attribution. Before a task: git pull --rebase and read the other STATUS files. At every checkpoint (a step works and is verified): update your STATUS file (done, next, blocked, needed from the other side), then stop and print 1. what changed, 2. how the human checks it, 3. the exact commands for the human to run in their own terminal: git add <only this lane's files>; git commit -m "<short message>"; git pull --rebase; git push. Wait until the human says "pushed". Never suggest force-push or history rewrites.

# Mandati — project summary
A person hands shopping to an AI agent without handing over control of their money. They sign one IntentMandate (budget, categories, expiry). The agent plans a basket across Georgian shops. Every payment goes through the Gateway (fixed rules, NO AI): ALLOW / STEP_UP (Telegram approval) / BLOCK. Rails: TBC (simulator: hold -> capture) and Solana (Anchor program mandate_vault, devnet). Two locks: bank hold + chain program enforce the limit even if the agent is hijacked. Hash-chained audit log ties every purchase to the signed mandate. Hackathon: GAIA National AI Hackathon 2026. README must separate real vs mock.
Demo story: Nino abroad, 250 GEL, pharmacy + grocery in Kutaisi, approval above 80 GEL, price jump, poisoned translit description, Gateway-off bypass still refused.

# Stack and conventions
TypeScript, pnpm workspaces, Hono, Zod, SQLite, Next.js (one mobile-first PWA = website + Android app), Anchor. Money = integer tetri. IDs: mnd_ ord_ cart_ apr_. ISO timestamps. English internal schemas; Georgian user-facing text (templates if LLM Georgian is weak).
Cross-platform (Ubuntu + Windows): LF endings; npm scripts only via cross-env, rimraf, concurrently (no rm -rf/export/cp); bash only in scripts/solana; always path.join; relative data paths (./data/gateway.db); import path case must match filenames; no Docker; `pnpm dev` starts everything; `pnpm test` must be green before any merge.

# Lanes (each session = own git worktree + branch; edit ONLY your folders)
| Lane | Owner | Folders |
|---|---|---|
| L1 Gateway core | Luka | packages/shared, services/gateway, services/approver-bot, apps/web/app/control, scripts/dev |
| L2 Solana | Luka | programs/mandate_vault, services/solana-adapter, scripts/solana |
| K1 Bank rail + Merchants | koiafk | services/tbc-sim, services/tbc-adapter, services/merchants, redteam |
| K2 Agent + App | koiafk | services/agent, apps/web (except app/control), apps/web/public, docs, README.md |
Shared (ask the human, who tells the teammate): packages/shared, package.json/lockfile, CLAUDE.md, docs/API.md, docs/DECISIONS.md, .env.example. No new dependencies without asking; dependencies go in each package's own package.json.
K1 callback relay, reconciler and refund planner call the Gateway only through its public API.

# Ports and env
web 3000, gateway 4000, tbc-sim 4100, solana 4300, agent 4500, approver 4600, shops 5001-5003.
Env names (.env only, never committed): see .env.example.

# Tests and checkpoints
Contract tests: every fixture in packages/shared/fixtures validates, signatures verify, money converts. Each rule/step has unit tests. Gates: H6 mandate->cart->ALLOW->hold->capture by curl; H10 real agent buys on simulator + Telegram approval; H14 Solana payment + injection blocked + 3 failures (tier 1 done); H17 freeze; H20 fresh-clone demo.
Quarantine rule: planner never sees raw merchant text; a tool-less extractor returns Zod-typed offers and flags instructions. Never invent data; mark mock vs real.

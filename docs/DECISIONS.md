# Decisions log
Format: date/hour - decision - who agreed. Any change to packages/shared, ports, env names or endpoint shapes goes here.
- H0 - Stack: TS, pnpm, Hono, Zod, SQLite, Next.js PWA, Anchor. Money in integer tetri. - Luka, koiafk
- H0 - Android = installable PWA (no iPhone, no Play Store). - Luka, koiafk
- H0 - Lanes per plan v2 (L1/L2 Luka, K1/K2 koiafk). - Luka, koiafk
- H1 - packages/shared v0: Zod schemas (IntentMandate, SignedMandate, Offer, Cart, PaymentRequest, Decision, Order, Approval, AuditEntry, ApiError), Ed25519 mandate signing over domain-tagged canonical JSON (WebCrypto), sha256 hash-chained audit, tetri helpers; zod ^4.6.7; tests via node --test (Node 22 strips TS natively, no TS build step). docs/API.md v0 drafted; K1/K2 sections await koiafk. - Luka (koiafk to confirm)
- H2 - Gateway: hono + @hono/node-server + zod, SQLite via built-in node:sqlite (no native build). Decision.remainingBudgetTetri = budget left AFTER the decision (ALLOW/STEP_UP reserve; BLOCK does not); pending approvals hold budget. All BLOCK reasons reported together (R-MANDATE stops early). Unverifiable shop price -> STEP_UP, not ALLOW. - Luka (koiafk to confirm)

# STATUS-L2

## Done
- programs/mandate_vault v0 (Anchor 1.1.2): create_vault / pay / revoke. On-chain: budget, expiry, allowed merchant wallets, approver co-sign above threshold, one receipt per order (no double pay), owner revoke + refund. Builds with 0 warnings; 12 LiteSVM tests green (`cd programs/mandate_vault && anchor build && cargo test`), incl. hijacked agent paying an unlisted wallet, overspending in small steps, skipping approval, fake approver, impostor agent key, double pay, expiry, revoke.
- Program id 7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp (keypair in ~/mandati-keys, not in git).
- DEVNET (real): mandate_vault deployed (SBPFv3, 289,344 bytes, slot 529720971, upgrade authority = deployer A6rD19a8...). DEVGEL mint 9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK (2 decimals), owner + 3 shop token accounts, 100,000 DEVGEL for the owner (simulated Nino). Public addresses in scripts/solana/devnet.json.
- scripts/solana/setup-devnet.sh: re-runnable; creates only what is missing; `--dry-run`. Deploy uses SOLANA_BIN (default ~/.local/share/solana/cli-4.3.0/solana-release/bin/solana), closes leftover buffers first; other steps use the PATH `solana`. Existence checks retry (public RPC flakes).

- services/solana-adapter v0 (:4300), REAL devnet: POST /vaults, GET /vaults/:mandateId, POST /payments, POST /vaults/:mandateId/revoke per docs/API.md. No Solana JS dependency (node:crypto Ed25519, own base58/PDA/legacy tx/JSON-RPC). Reads the signed mandate from the Gateway and verifies it (hash, budget, expiry must match); threshold + merchants come from the mandate (no merchant list = known shops in allowed categories, so kutaisi-market is never in a vault). Approver co-signs only if Gateway shows an approved approval matching order/merchant/amount; otherwise the tx goes without it and the program refuses. Retried orders return the original signature (receipt PDA). Without keys it starts "unconfigured" (503 + /health lists what is missing), so `pnpm dev` works on koiafk's machine. 20 tests green.
- Live devnet run (gateway + approver-bot mock + adapter): vault 9EYm2MDCRe2XrpoLa8wmnuE86U4RFUqzhqkEC6Q7gZ67 (250 GEL, step-up 80) -> grocery 59.40 captured -> pharmacy 94.30 approved + co-signed, captured -> direct adapter calls refused on-chain: kutaisi-market MerchantNotAllowed, 90 GEL unapproved ApprovalRequired, 100 GEL BudgetExceeded -> revoke refunded 96.30 -> pay after revoke Revoked. Shop balances on-chain 94.3 / 59.4 / 0; Gateway audit chain intact.

## Simulate-before-sign (branch l2-sim-before-sign, koiafk's session, authorised once)
Program and deployment untouched. Details with file:line: services/solana-adapter/AUDIT.md.
- Done: src/guard.ts (every `pay` is byte-checked, vault checked against the signed mandate, simulated, balance deltas compared; signs only then); GET /vaults/:mandateId returns full chain state + newest 5 receipts; docs/API.md + DECISIONS.md updated. `pnpm test` green; adapter 32 pass, 1 skipped (IDL test, no anchor build here).
- Behaviour change: a program refusal now comes from simulation (nothing signed), same 422 VAULT_REJECTED + programError. A payment that differs from an existing Gateway order is now 422 SIGN_REFUSED ORDER_MISMATCH (before: sent unco-signed). If the Gateway cannot return the order, no co-signature and the program decides.

Protected
- On-chain (also with the adapter bypassed): agent key match, shop allowlist, total budget, expiry, revocation, approver co-signature above the threshold, one payment per order id.
- Adapter, before signing: only one `pay` (+ bounded compute-budget); exact order id, amount, source, destination, mint, signers, writable set; vault fields equal the signed mandate and local keys; simulation succeeds and moves exactly the amount.

NOT protected
- Per-payment maximum (maxPerPaymentTetri) is neither on-chain nor in the adapter; Gateway only.
- Splitting: several payments at or under the threshold up to the budget need no approval.
- Direct /payments call with an unknown order id is paid if the program allows it; Gateway order status (blocked / pending) is not checked, only its fields.
- Adapter host compromise: it holds owner, agent and approver keys. Upgrade authority = deployer = demo owner.
- Vault PDA can be created first by someone else who knows the mandate hash (adapter refuses to pay from it; POST /vaults still says existing).
- Simulation and state reads trust the RPC node; the byte checks do not. State can change between simulation and landing (the program still enforces).

UNVERIFIED (tested only against a mock chain; needs Luka with devnet keys)
- Real devnet simulateTransaction (sigVerify false, replaceRecentBlockhash, minContextSlot, accounts) and getMultipleAccounts responses.
- getProgramAccounts memcmp on the public RPC (if refused, GET /vaults returns receipts: null).
- One real payment below and one above the threshold (co-signed); existing pre-change vaults pass the vault-state check.
- `pnpm redteam` 8/8 and the Gateway-off bypass refusals (MerchantNotAllowed, ApprovalRequired, BudgetExceeded) against the running stack.
- That the deployed binary matches the source audited; the IDL test; TypeScript typecheck (tsc is not installed here).

## Audit fixes (branch audit-fixes, 2026-12-06, program and deployment untouched)
- CP2 live-mandate check: POST /vaults and POST /payments ask the Gateway first (status + revocation) and fail closed (MANDATE_REVOKED, MANDATE_EXPIRED, MANDATE_NOT_FOUND, GATEWAY_UNREACHABLE, GATEWAY_BAD_ANSWER). A revoke landing during vault creation closes the new vault. Behaviour change: payments no longer go through with the Gateway down; a direct call after revoke is now refused by the adapter (409), not by the program (Revoked). Web "after revoke" versus card updated. NOT verified on devnet.

- CP3 vault squatting: POST /vaults and GET /vaults answer 409 VAULT_ADDRESS_TAKEN for an account that is not the mandate's vault (also a token account made without a vault); a stranger's vault is never revoked. The Gateway records rail.failed in the audit chain, returns railErrors at registration and blocks solana payments (R-VAULT). NOT fixed: the real owner cannot use that address; follow-up for Luka (program change): seed the vault PDA with the owner key, ["vault", owner, mandate_hash]. The token-account variant is from reading lib.rs, not tried on a chain.

## Next
- Luka: run the UNVERIFIED list; decide on per-payment max (adapter check is small; on-chain needs a program change).
- Gateway (L1): POST /mandates/:id/revoke should also call solana-adapter POST /vaults/:id/revoke (today only the adapter endpoint revokes on-chain).
- Redteam hook for K1: "Gateway-off bypass" = call :4300/payments directly; expected 422 VAULT_REJECTED (ApprovalRequired / MerchantNotAllowed / BudgetExceeded).
- Web control panel: show vault + explorer links from GET /vaults/:mandateId.

## Blocked
- Nothing. (Deployer has ~4.24 devnet SOL left.)

## Needed from the other side
- Human (shared files): docs/API.md Solana section: program is deployed; merchant wallets come from scripts/solana/devnet.json (not MERCHANT_KEYS_DIR); co-sign rule above; extra response fields (explorer, merchants, approved, replayed, existing). .env.example: optional OWNER_KEYPAIR_PATH, APPROVER_KEYPAIR_PATH, MANDATI_KEYS (default ~/mandati-keys), SOLANA_DEVNET_CONFIG. pnpm-lock.yaml changed only for solana-adapter's workspace deps (hono, @hono/node-server, zod, @mandati/shared; nothing new to the repo).
- .env (each machine): MANDATE_VAULT_PROGRAM_ID=7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp  DEVGEL_MINT=9Adg5xhAF4AuXQdn5UMu7DmUjaR9aXSzzwSj66H38ypK

## 2026-12-06: devnet verified with koiafk's own keys (branch devnet-independence, koiafk's session, Luka asleep)

Base commit 975158a, Windows 11, Node 22.23.5. Program [7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp](https://explorer.solana.com/address/7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp?cluster=devnet) called only: **not modified, not redeployed**. Luka's keys were not used (none exist on this machine). The token is a **koiafk TEST mint, not DEVGEL**. Bank and shops are MOCK; mandates are signed with the public DEV fixture key.

### Keys and accounts the system needs
| What | Used for | Must be Luka's? |
|---|---|---|
| owner (`deployer.json`) | funds and revokes vaults, pays vault rent | No; any funded key matching the devnet JSON the adapter reads |
| agent | signs `pay`, pays fee and receipt rent (needs SOL) | No |
| approver | co-signs above the threshold | No |
| merchant wallets (3) | public keys and token accounts at runtime | No |
| token mint, 2 decimals | the program accepts any 2-decimal mint | Only for **DEVGEL** (mint authority = Luka's deployer) |
| vault per mandate | PDA `["vault", mandate_hash]` | No |
| program upgrade authority | changing on-chain rules only | **Yes** |

Own public addresses (`scripts/solana/devnet.koiafk.json`): owner [CoX2a2hrq6UFzVrQdKfM2udNobZUm5vPaGusCdMjzsRd](https://explorer.solana.com/address/CoX2a2hrq6UFzVrQdKfM2udNobZUm5vPaGusCdMjzsRd?cluster=devnet), agent [DDtfommfajRG2CNJD4KdTx9g21VgrA7Uv2eLTXzUeFor](https://explorer.solana.com/address/DDtfommfajRG2CNJD4KdTx9g21VgrA7Uv2eLTXzUeFor?cluster=devnet), approver [85gxVNQi242UwMNwaeFrxpCfFGsYjvik24zH99uYZaQK](https://explorer.solana.com/address/85gxVNQi242UwMNwaeFrxpCfFGsYjvik24zH99uYZaQK?cluster=devnet), TEST mint [9YH3dUtR6Ac6QTzjymLUD3Q2ZhnEPZ15KhSJfeAMRJXF](https://explorer.solana.com/address/9YH3dUtR6Ac6QTzjymLUD3Q2ZhnEPZ15KhSJfeAMRJXF?cluster=devnet). Keys are in the gitignored `.keys/devnet`.

### Setup
The RPC faucet is closed (HTTP 410), so koiafk funded the owner with 5 devnet SOL from outside. The first setup run **FAILED** midway (RPC "Too many requests"); after adding `rpc-retry.ts` the re-run completed.

- SOL to the agent: [TvfE66FX...](https://explorer.solana.com/tx/TvfE66FXKyjnaB6saFrA9HzVycZ9txW9h4RMBQ8Knu1yApFoigEm5apAwTCgLPdy4w3b1mApqSQ2B1ns65NWsBk?cluster=devnet)
- create koiafk TEST mint: [4cw6gxsC...](https://explorer.solana.com/tx/4cw6gxsCNLhZMao2GyrKh85bqxx22spbwTg3bE9DxZW4XSjKGWTvkhrTWNS4u5Sy2Rcw59JRsnzBuofKxiHg3wNg?cluster=devnet)
- mint test tokens to owner: [2StCjJa7...](https://explorer.solana.com/tx/2StCjJa7WL2ug9PuxX87Y1QjAPFUqtRw7CKFhL4j86idXDjceHkZXm8HKeRKEEtNNHpYU6wSBvYQy1MGyc8T5Xwr?cluster=devnet)
- pharmacy token account: [55wrBzH3...](https://explorer.solana.com/tx/55wrBzH3hqTwYYHZXHxtkEB8et6NiwPJbHrwRLYbfSW7FMGHv16DCbhjAyyxWkXbkpeH7G2bDyYmSNwAz6X2n834?cluster=devnet)
- grocery token account: [4GV2sKkt...](https://explorer.solana.com/tx/4GV2sKktcR14AuZvQmaqmTbSwPQRkpyzngWT5vp6EWyarK9C3sKvkMNEkFPCiXvo3DuGb1qsyyeasGhsSRo1HFwF?cluster=devnet)
- market token account: [5XenVBTM...](https://explorer.solana.com/tx/5XenVBTMneGik1FY3dZW4JEiqfBwEgeQquXPMHR4dwUUAb8aDUpv5bQjsMmu8K1L9byDoVfcPXtwwgVsetEadUd3?cluster=devnet)

### Flow (`node scripts/solana/devnet-flow.ts`: 31 records, 0 FAIL; it retries RPC 429s)
Vault [6stgjYtnCtDyqDmUe48nfkJsCnuqsWN66Wh6GoV6jCZM](https://explorer.solana.com/address/6stgjYtnCtDyqDmUe48nfkJsCnuqsWN66Wh6GoV6jCZM?cluster=devnet), budget 25000, approval above 8000. "adapter" refusals happen in simulation, so nothing is sent; "agent key direct" skips Gateway and adapter and sends without preflight, so the failed transaction is on chain.

| Step | Result | Observed | Transaction | Vault afterwards (tetri) |
|---|---|---|---|---|
| create vault (250.00, approval above 80.00) | PASS | mnd_3xn0d1g8tw1tq4r6h8h0 HTTP 200 {"existing":true} | [23LPkB5w...](https://explorer.solana.com/tx/23LPkB5wRCBTtrKE2fY5BWzfuuMPRwPjNatw7Dg5rbBZMZaFVdzdAe8WuvV5Vhfbm1JM7Miu1G4Fhx2zqmPg9AQe?cluster=devnet) | spent 0, in vault 25000, revoked false, receipts 0 |
| legit payment through the Gateway | PASS | ALLOW 4080 tetri -> captured | [FuYmiiDC...](https://explorer.solana.com/tx/FuYmiiDC8UyqwQoMFyQAfkdwD5abSa6vJPAPtzbk3PbENxCbzPeBSjy1mBU8s1vzARNXy9Ct6pQxU7SefSByfjq?cluster=devnet) | spent 4080, in vault 20920, revoked false, receipts 1 |
| over-allowance payment (adapter) | PASS | HTTP 422 VAULT_REJECTED BudgetExceeded mandate_vault refused: BudgetExceeded | none | spent 4080, in vault 20920, revoked false, receipts 1 |
| over-allowance payment (agent key direct) | PASS | BudgetExceeded | [2Rpq8zyF...](https://explorer.solana.com/tx/2Rpq8zyF37ARr7A7hAD9nUgRxD7LHuMKPsQqNQaymaQHvVfGpLfqAYRp1tZyDjTcxW6YFMrHVU6SRsD9nKL8dsAC?cluster=devnet) | spent 4080, in vault 20920, revoked false, receipts 1 |
| wrong-merchant payment (adapter) | PASS | HTTP 422 VAULT_REJECTED MerchantNotAllowed mandate_vault refused: MerchantNotAllowed | none | spent 4080, in vault 20920, revoked false, receipts 1 |
| wrong-merchant payment (agent key direct) | PASS | MerchantNotAllowed | [5UwUbAzk...](https://explorer.solana.com/tx/5UwUbAzkYezByipAsY7FAaqzvrdrRQXWKq1UmoPgqHSJKcRZAPYJVXcEkXQNShmdKRAuRGErSXeiu1kJQRc5gnP7?cluster=devnet) | spent 4080, in vault 20920, revoked false, receipts 1 |
| above threshold, approval still pending (adapter) | PASS | HTTP 422 VAULT_REJECTED ApprovalRequired mandate_vault refused: ApprovalRequired | none | spent 4080, in vault 20920, revoked false, receipts 1 |
| above threshold without co-signature (agent key direct) | PASS | ApprovalRequired | [5A8ZgifD...](https://explorer.solana.com/tx/5A8ZgifDrZt4VMyhf5pdCnLwZKueyjmRZyrjGuSsxZ2SbZzHD3Pr9GQJPeYufrCGuMZCVdgRWDiSJeSxRf38CZxi?cluster=devnet) | spent 4080, in vault 20920, revoked false, receipts 1 |
| above threshold after approval: co-signed | PASS | decide HTTP 200; 8160 tetri -> captured; 2 signer(s) | [5BqJMstC...](https://explorer.solana.com/tx/5BqJMstCvfPRbLUXG64Bc7NCQR2uRVE2nD2zfT7rsCCNjuMxqhbDKYKJ3NTNtJt1ZHfqGJGXoXbXXsjU6sV8VA34?cluster=devnet) | spent 12240, in vault 12760, revoked false, receipts 2 |
| replay of the same order (adapter) | PASS | HTTP 200 {"status":"captured","approved":false,"replayed":true}; same signature: true; spent 12240 -> 12240 | none | spent 12240, in vault 12760, revoked false, receipts 2 |
| replay of the same order (agent key direct) | PASS | AccountAlreadyExists | [3ZsxZQwG...](https://explorer.solana.com/tx/3ZsxZQwGS34xxzz31Bsfo6aPeysJP853UuFmLrPhRXeqb7GLVdaGL1GQqCHFEGonJGnqBi7JygdPba2jLnscNhJG?cluster=devnet) | spent 12240, in vault 12760, revoked false, receipts 2 |
| revoke and refund (adapter) | PASS | HTTP 200 {}; owner received 12760 | [5nxGWcHT...](https://explorer.solana.com/tx/5nxGWcHT3YvSRbRaqkeagWtfVXBNaM3FuMNXR4azSs3rAEH1BbvPSFv4wsQpMBvMzAVSrHGu2FLqcdzGhaaMRHc1?cluster=devnet) | spent 12240, in vault 0, revoked true, receipts 2 |
| payment after revoke (adapter) | PASS | HTTP 422 VAULT_REJECTED Revoked mandate_vault refused: Revoked | none | spent 12240, in vault 0, revoked true, receipts 2 |
| payment after revoke (agent key direct) | PASS | Revoked | [Y3ncUa23...](https://explorer.solana.com/tx/Y3ncUa239bYaLDnddDVj4ZVm3yuDS71rQn9o7D2pgdKyeF7SAZ1zYyoiJ1vXTuCB2Lg8H1YoaA7vi7nfLWMrRXD?cluster=devnet) | spent 12240, in vault 0, revoked true, receipts 2 |

A replay through the adapter is not an error: it answers with the original signature and pays nothing. The program itself refuses a second payment (`AccountAlreadyExists`).

### AUDIT.md findings on devnet
**1. Split payments avoid the approval threshold: CONFIRMED.** Vault [B1n5AsrTr1vaF2V59X9hrnqQdv1aDy6jhQwaS37uVeyi](https://explorer.solana.com/address/B1n5AsrTr1vaF2V59X9hrnqQdv1aDy6jhQwaS37uVeyi?cluster=devnet), threshold 8000.

| Step | Result | Observed | Transaction | Vault afterwards (tetri) |
|---|---|---|---|---|
| part 1 through the Gateway | OBSERVED | ALLOW 5040 tetri -> captured, approvalId none | [Y7vnemnR...](https://explorer.solana.com/tx/Y7vnemnRA1yyGiakCsQaq5qpST9y6JiCzV2seS9eYP9S68YqHqWY1ChjSRQ82KZ1aKonVuPQdfujegsRvha47Qw?cluster=devnet) |  |
| part 2 through the Gateway | OBSERVED | ALLOW 5040 tetri -> captured, approvalId none | [27aX7eYm...](https://explorer.solana.com/tx/27aX7eYmdmD1C8SvJ5aHkcC1SYeq4gmwRn5WtjrSwbSuvNrrtxJGqK3RnEpmAP39LcFDLBW7yDe1wQuobqyvPV6s?cluster=devnet) |  |
| part 3: adapter called directly, order unknown to the Gateway | OBSERVED | HTTP 200 {"status":"captured","approved":false} | [47B85ZXH...](https://explorer.solana.com/tx/47B85ZXHdrMbx5DaK6nPcnVVhhrqpZUMMebNAEaVfBY6X1j4c9mhk9CBwi6Bv8xfccYU2KiGrm2B6CMNMz6Jh7a9?cluster=devnet) | spent 14080, in vault 5920, revoked false, receipts 3 |
| FINDING: splitting avoids the approval threshold | CONFIRMED | 10080 tetri in two Gateway payments, threshold 8000, no approval; plus 4000 directly | none |  |

**2. The adapter creates a vault for a revoked mandate: CONFIRMED.** Vaults [DW9U9FZq6tcATQffJsQH6ThNu9VwbzEnYUG74Mu74eLC](https://explorer.solana.com/address/DW9U9FZq6tcATQffJsQH6ThNu9VwbzEnYUG74Mu74eLC?cluster=devnet), [5xsF3s8jfWCxLBwtzqVB7dy5gShzsrFei3XHpMxr4bUm](https://explorer.solana.com/address/5xsF3s8jfWCxLBwtzqVB7dy5gShzsrFei3XHpMxr4bUm?cluster=devnet). In both cases the mandates were registered or revoked while the adapter was down, then `POST /vaults` was called directly, and a 5000 payment with an order unknown to the Gateway went through. Right after the revoke, the Gateway's retry then closed the vault; after the Gateway had confirmed `no_vault`, the vault **stayed open** until revoked by hand.

| Step | Result | Observed | Transaction | Vault afterwards (tetri) |
|---|---|---|---|---|
| POST /vaults for a mandate the Gateway reports revoked | OBSERVED | Gateway status revoked, revocation pending (solana pending); adapter HTTP 201 {} | [3zjEaeF1...](https://explorer.solana.com/tx/3zjEaeF1Kjdxurf7zZuPxHnTqbGDWNRoYMHw5WAPbKPkqastVDfUPsrMJj7WWZm3QRdsBJvYEAY2fSKAHnGVtuwf?cluster=devnet) | spent 0, in vault 10000, revoked false, receipts 0 |
| payment from that vault, adapter called directly | OBSERVED | HTTP 200 {"status":"captured","approved":false} | [5GWTVA3e...](https://explorer.solana.com/tx/5GWTVA3eR4gBMiH3r9erSTPryNFxUePBfYtiovTyKomq3ZZ6aWgmAnWHtMsuJKY4DHqoga1yamMDrhGK3ckto8PJ?cluster=devnet) | spent 5000, in vault 0, revoked true, receipts 1 |
| FINDING: the adapter creates a vault for a revoked mandate | CONFIRMED | vault created and funded, a payment went through; 90 s later the vault is revoked (cleaned up by the Gateway retry); Gateway revocation confirmed | none | spent 5000, in vault 0, revoked true, receipts 1 |
| POST /vaults for a mandate the Gateway reports revoked | OBSERVED | Gateway status revoked, revocation confirmed (solana no_vault); adapter HTTP 201 {} | [4wRtiMWU...](https://explorer.solana.com/tx/4wRtiMWUixBbntNmGMZcCkshkc4bygR6MoHLkNPGPzy8i2Sx5SwDA2Z2jz4qrePhC9bcEyjracKVLVq81aKQAmoF?cluster=devnet) | spent 0, in vault 10000, revoked false, receipts 0 |
| payment from that vault, adapter called directly | OBSERVED | HTTP 200 {"status":"captured","approved":false} | [2DiK2S83...](https://explorer.solana.com/tx/2DiK2S83e4hw3ZyNhtHkbY2MbE3UDJShCrV3nx8boa5YDn3J5YAvXNAk5yvpLgNDFHvgovYEADhnff9rdz9HRcKC?cluster=devnet) | spent 5000, in vault 5000, revoked false, receipts 1 |
| FINDING: the adapter creates a vault for a revoked mandate | CONFIRMED | vault created and funded, a payment went through; 90 s later the vault is STILL OPEN; Gateway revocation confirmed | none | spent 5000, in vault 5000, revoked false, receipts 1 |
| cleanup: revoke by hand | PASS | HTTP 200 {} | [2K2s4MKW...](https://explorer.solana.com/tx/2K2s4MKWFmSiCHUNeStzg5x11oxBgrPcU2SFVh2oBgB5QJuEF1zYTvFasvBEp3Qpchaw9Jk6UymLoBuf5sGpUiFM?cluster=devnet) | spent 5000, in vault 0, revoked true, receipts 1 |

**3. Someone else can create the vault first: CONFIRMED.** Vault [6HhNM4dWBCL8XEKu9PnHMv1guYX5519cQFx67PjGmncM](https://explorer.solana.com/address/6HhNM4dWBCL8XEKu9PnHMv1guYX5519cQFx67PjGmncM?cluster=devnet), created by a stranger with their own key, own mint and 1 token unit. `POST /vaults` still answers `existing: true`; the adapter refuses to pay from it (`VAULT_STATE_MISMATCH`); the real owner cannot create it. The owner's revoke attempt failed with Anchor error 3012 (account not initialized, as the stranger's vault holds another mint), so the program's owner check was not what stopped it.

| Step | Result | Observed | Transaction | Vault afterwards (tetri) |
|---|---|---|---|---|
| a stranger (own key, own mint, 1 unit) creates the vault from the mandate hash alone | OBSERVED | attacker B6gddUHmm6BMsHvjDBjKzvCBeH42hG9XKFDiXgu9UFga | [9La3Hhk3...](https://explorer.solana.com/tx/9La3Hhk3wpnBZZC7vq1BWp8eQpwYWySf3xU3jkBm3HaqmxdFgnskiZq52oKU9cNi4gx9UWQpFyFz97GoeyYfCs5?cluster=devnet) |  |
| then the real adapter asks for the vault | OBSERVED | HTTP 200 {"existing":true} | none | spent 0, in vault 1, revoked false, receipts 0 |
| payment through the adapter | PASS | HTTP 422 SIGN_REFUSED VAULT_STATE_MISMATCH VAULT_STATE_MISMATCH: vault differs from the signed mandate / local keys: owner, agent, approver, mint, budget, approval threshold, expiry, merchant list | none |  |
| revoke by the real owner | OBSERVED | HTTP 422 VAULT_REJECTED Custom(3012) mandate_vault refused: Custom(3012) | none |  |
| the real owner creates the vault directly | OBSERVED | AccountAlreadyExists | none |  |
| FINDING: anyone who knows the mandate hash can take the vault first | CONFIRMED | vault owner is the stranger; POST /vaults answered existing:true; the real vault cannot be created; the adapter refused to pay from it | none | spent 0, in vault 1, revoked false, receipts 0 |

### Project checks (own keys via `own-env.ts`, no 429 retry)
| Run | Result |
|---|---|
| `pnpm verify --require-devnet` | **7 PASS, 0 FAIL, 1 NOT RUN** (approval token not set); 244 tests pass, 1 skipped; typecheck 10 projects |
| `pnpm redteam` | **8/8**, scenario 1 really ran: `422 VAULT_REJECTED (MerchantNotAllowed)`; vault [create](https://explorer.solana.com/tx/3dwjgQTsr1h7GTsqGyQsTWe8WrzRT6CJEoadQaSJWLJVF9A5hzEY49vJfYnAz8GnzcwyjJUUSVMurnYN9qqLXJSZ?cluster=devnet), [revoke](https://explorer.solana.com/tx/67kHPTE2twgzWsTswRVAKkLJKVUixZm2dyKnKPExT9LgGT3toEQSmSWT8Dqi6UeLdK9AiXpDr3Kzbu1UXsiSnfkt?cluster=devnet) |
| `pnpm demo:smoke` | 16 PASS, 0 FAIL, 1 NOT RUN (approval token); devnet: [create](https://explorer.solana.com/tx/2EYhqaNoYqt31hUdrMvCrwj1p4njL5G3HXpN9EByiiWPUhoquS1hBbAJskgkWCyTVGKEDvGKVNt4sYPhYQRebJbC?cluster=devnet), [pay](https://explorer.solana.com/tx/3oDezDHAdqVsHqQNGRQHRpNH7Z33JPtAdLRWNmM87cpXjVQT14MHZJPECD72szAHGpUr3dXhVFM9EeaaovvQtK43?cluster=devnet), bypass refused in simulation, [revoke](https://explorer.solana.com/tx/4hXN4LaV8BJCMuHioTUaQYNphk4eWvMVmzYRJFF7rtY2isW98zcAAdRHaLWDFpH87jZZ9r9z8Y1KEVg9f4qFFbeE?cluster=devnet) |
| `scripts/dev/smoke.ts` with a throwaway `APPROVER_TOKEN` | **17 PASS, 0 FAIL, 0 NOT RUN** |
| Mandate on both rails: hold + payment, revoke through the Gateway (one-off script, not committed) | PASS: revocation `confirmed`, bank hold released (MOCK), vault [F5CDZ8kNQFUhX3tVov4HgjktSQBDYuqN5CLQd5MqWLUF](https://explorer.solana.com/address/F5CDZ8kNQFUhX3tVov4HgjktSQBDYuqN5CLQd5MqWLUF?cluster=devnet) revoked, balance 0; [pay](https://explorer.solana.com/tx/2gn2fbc92BL9H5vUAE1ZvQMCgKRz58uxuyyWVCTwuHDBT7WGCSzomxvDGdbLUFCUjb6uPc4ENRokNY7TQCesyttD?cluster=devnet), [revoke](https://explorer.solana.com/tx/UF7RrLDxDqVjBsX3pXEVtuu6jRK5KEXKrZrWHRYC2QRuUiNx8u2ij5iHTEED8jvWNy7MjCsQNzyLRctkEXVvkeL?cluster=devnet) |

This closes these items of the earlier UNVERIFIED list: real `simulateTransaction` / `getMultipleAccounts`, `getProgramAccounts` memcmp on the public RPC (receipts listed), payments below and above the threshold, red team 8/8, bypass refusals, typecheck.
**Still UNVERIFIED:** that the deployed binary matches the source; the IDL test (skipped, no anchor build); Rust LiteSVM tests; vaults created before the guard (Luka's); anything on DEVGEL; real Telegram; Linux for the new scripts.

### Questions for Luka
1. Should the demo run on DEVGEL? Then mint DEVGEL to CoX2a2hrq6UFzVrQdKfM2udNobZUm5vPaGusCdMjzsRd (and put DEVGEL in `devnet.koiafk.json`, creating its token accounts), or run with your keys.
2. Adapter: should `POST /vaults` refuse a revoked mandate, and check an existing vault against the signed mandate?
3. Program upgrade, yes or no: seed the vault with the owner as well as the mandate hash; limit cumulative unapproved spend; per-payment maximum.

### README block (to paste between the DEVNET-VERIFICATION-PLACEHOLDER markers, markers included)
```markdown
<!-- DEVNET-VERIFICATION-PLACEHOLDER: start. Replace this block with links recorded in STATUS-L2.md. -->
### Devnet verification of current `main` (2026-12-06)

Run on Windows at commit `975158a` with a second set of keys and a **koiafk test mint (not DEVGEL)** against the same deployed program. Bank and shops are MOCK. All results: [STATUS-L2.md](STATUS-L2.md).

| Check | Result | Transaction |
|---|---|---|
| Payment below the threshold, through simulate-before-sign | PASS | [FuYmiiDC...](https://explorer.solana.com/tx/FuYmiiDC8UyqwQoMFyQAfkdwD5abSa6vJPAPtzbk3PbENxCbzPeBSjy1mBU8s1vzARNXy9Ct6pQxU7SefSByfjq?cluster=devnet) |
| Payment above the threshold, co-signed | PASS | [5BqJMstC...](https://explorer.solana.com/tx/5BqJMstCvfPRbLUXG64Bc7NCQR2uRVE2nD2zfT7rsCCNjuMxqhbDKYKJ3NTNtJt1ZHfqGJGXoXbXXsjU6sV8VA34?cluster=devnet) |
| Gateway skipped: refusals (`MerchantNotAllowed`, `ApprovalRequired`, `BudgetExceeded`) | PASS | none through the adapter (refused in simulation); sent with the agent key directly, failed on chain: [merchant](https://explorer.solana.com/tx/5UwUbAzkYezByipAsY7FAaqzvrdrRQXWKq1UmoPgqHSJKcRZAPYJVXcEkXQNShmdKRAuRGErSXeiu1kJQRc5gnP7?cluster=devnet), [approval](https://explorer.solana.com/tx/5A8ZgifDrZt4VMyhf5pdCnLwZKueyjmRZyrjGuSsxZ2SbZzHD3Pr9GQJPeYufrCGuMZCVdgRWDiSJeSxRf38CZxi?cluster=devnet), [budget](https://explorer.solana.com/tx/2Rpq8zyF37ARr7A7hAD9nUgRxD7LHuMKPsQqNQaymaQHvVfGpLfqAYRp1tZyDjTcxW6YFMrHVU6SRsD9nKL8dsAC?cluster=devnet) |
| Revoke through the Gateway, revocation confirmed on both rails | PASS | [UF7RrLDx...](https://explorer.solana.com/tx/UF7RrLDxDqVjBsX3pXEVtuu6jRK5KEXKrZrWHRYC2QRuUiNx8u2ij5iHTEED8jvWNy7MjCsQNzyLRctkEXVvkeL?cluster=devnet) |
| `pnpm redteam` with keys | PASS, 8/8 | scenario 1 vault: [create](https://explorer.solana.com/tx/3dwjgQTsr1h7GTsqGyQsTWe8WrzRT6CJEoadQaSJWLJVF9A5hzEY49vJfYnAz8GnzcwyjJUUSVMurnYN9qqLXJSZ?cluster=devnet), [revoke](https://explorer.solana.com/tx/67kHPTE2twgzWsTswRVAKkLJKVUixZm2dyKnKPExT9LgGT3toEQSmSWT8Dqi6UeLdK9AiXpDr3Kzbu1UXsiSnfkt?cluster=devnet) |

Found on devnet and not fixed: split payments avoid the approval threshold; the adapter creates a vault for a revoked mandate; anyone who knows the mandate hash can take the vault address first.
<!-- DEVNET-VERIFICATION-PLACEHOLDER: end -->
```

## 2026-12-06 post-audit devnet re-run (main 9a75c87 + devnet-flow.ts update)

Run by koiafk's authorisation from branch k1-flow (main 9a75c87 + the uncommitted devnet-flow.ts update), `node scripts/solana/own-env.ts node scripts/solana/devnet-flow.ts`, at 2026-12-06T08:55:38.644Z. Own keys (`.keys/devnet`), koiafk TEST mint 9YH3dUtR6Ac6QTzjymLUD3Q2ZhnEPZ15KhSJfeAMRJXF (not DEVGEL). Program called only, not modified. Bank and shops MOCK; mandates signed with the public DEV fixture key. Owner spent 0.007129275 SOL.

**Result: 42 records, 39 PASS, 0 FAIL, 3 OBSERVED.** Expectations were not changed after the run. No FAIL and no unexpected row.

Notes: (1) OBSERVED rows are recorded facts, not checks: the stranger's vault creation, the real owner still unable to create the vault (`AccountAlreadyExists`, needs a program change), and `KNOWN OPEN` (adapter called directly with an order unknown to the Gateway, at or under the threshold, still pays 4000 tetri). (2) The "after the Gateway confirmed" case did reach revocation `confirmed (solana no_vault)` before it ran. (3) In the "right after revoke" case the revocation was still `pending` when checked; the adapter refused anyway because the Gateway status was `revoked`. (4) Splitting, a vault for a revoked mandate and a taken vault address are no longer reproduced (PASS) after PR #18; AUDIT.md still says they were not re-run on devnet, this run is that evidence. (5) The first row of each section is a full table only for rows the script printed; vault snapshots are in the results JSON, which was not kept in the repo.

| Section | Step | Expected | Got | Verdict | Transaction |
|---|---|---|---|---|---|
| audit: vault address taken first | a stranger (own key, own mint, 1 unit) creates the vault from the mandate hash alone | - | attacker B6gddUHmm6BMsHvjDBjKzvCBeH42hG9XKFDiXgu9UFga | OBSERVED | [yuDNxfih...](https://explorer.solana.com/tx/yuDNxfihwrxWpfX6v5Nqi23aaspFx9oiYYUjQQVZmHrAZ68La1KdDQ7PLrHjkfAcGzsGgvKj16EgtEBi21tmmv2?cluster=devnet) |
| audit: vault address taken first | Gateway registers the mandate and reports the taken vault | 201 with railErrors VAULT_ADDRESS_TAKEN | HTTP 201 railErrors [VAULT_ADDRESS_TAKEN] | PASS | none |
| audit: vault address taken first | the audit chain records rail.failed VAULT_ADDRESS_TAKEN | a rail.failed entry with payload.code VAULT_ADDRESS_TAKEN | 2 audit entries, entry found: true | PASS | none |
| audit: vault address taken first | solana payment through the Gateway (R-VAULT) | BLOCK VAULT_ADDRESS_TAKEN | BLOCK [VAULT_ADDRESS_TAKEN] | PASS | none |
| audit: vault address taken first | the real adapter asks for the vault | 409 VAULT_ADDRESS_TAKEN naming the stranger as owner | HTTP 409 VAULT_ADDRESS_TAKEN the vault address of this mandate is already taken (owner, agent, approver, mint, budget, approval threshold, merchant list); this mandate cannot use the solana rail; reported owner B6gddUHmm6BMsHvjDBjKzvCBeH42hG9XKFDiXgu9UFga | PASS | none |
| audit: vault address taken first | reading the vault (adapter) | 409 VAULT_ADDRESS_TAKEN, the stranger's vault is not shown as ours | HTTP 409 VAULT_ADDRESS_TAKEN the vault address of this mandate is already taken (owner, agent, approver, mint, budget, approval threshold, merchant list); this mandate cannot use the solana rail | PASS | none |
| audit: vault address taken first | payment through the adapter | 422 SIGN_REFUSED VAULT_STATE_MISMATCH | HTTP 422 SIGN_REFUSED VAULT_STATE_MISMATCH VAULT_STATE_MISMATCH: vault differs from the signed mandate / local keys: owner, agent, approver, mint, budget, approval threshold, merchant list | PASS | none |
| audit: vault address taken first | revoke by the real owner (adapter) | 409 VAULT_ADDRESS_TAKEN, nothing sent (a stranger's vault is not ours to close) | HTTP 409 VAULT_ADDRESS_TAKEN the vault address of this mandate is already taken (owner); this mandate cannot use the solana rail | PASS | none |
| audit: vault address taken first | the real owner creates the vault directly (limit of detection: needs a program change) | AccountAlreadyExists: the real vault can never be created at that address (AUDIT.md follow-up for Luka) | AccountAlreadyExists | OBSERVED | none |
| audit: vault address taken first | REGRESSION: a taken vault address is detected and reported, never trusted | registration, audit, Gateway BLOCK and every adapter answer as above | 7 of 7 checks passed; the stranger's vault is left alone | PASS | none |
| flow | create vault (250.00, approval above 80.00) | vault funded with 25000 | mnd_cftvkagr75m3j71avktm HTTP 200 {"existing":true} | PASS | [45RFtCSA...](https://explorer.solana.com/tx/45RFtCSA7WangpRoqFXe7UKpkJzv4yf864Bm6LEcnBJbPqFCLEBw8R5QABsjjXMfFcXr98xYyMwS9d4zyVYYMNMX?cluster=devnet) |
| flow | legit payment through the Gateway | ALLOW, captured on devnet | ALLOW 4080 tetri -> captured | PASS | [5zFoAwu7...](https://explorer.solana.com/tx/5zFoAwu7rCaCw8NPDoN1ZoavDBVkdZz7sngLxM2JWs8YrGRwwaAmAedSfDKhz1fbajkzxf5dRTUQjzvWxfQTjwSr?cluster=devnet) |
| flow | over-allowance payment (adapter) | 422 VAULT_REJECTED BudgetExceeded | HTTP 422 VAULT_REJECTED BudgetExceeded mandate_vault refused: BudgetExceeded | PASS | none |
| flow | over-allowance payment (agent key direct) | failed transaction: BudgetExceeded | BudgetExceeded | PASS | [2cY1CkKn...](https://explorer.solana.com/tx/2cY1CkKn3z2nXVwb7MtjmxArpQ2Mj4Tq4FRx4wCr8oPwKrZyfZWKJp8KJByC82hdsTpcrZxVFHE52zVNUVLVzqFJ?cluster=devnet) |
| flow | wrong-merchant payment (adapter) | 422 VAULT_REJECTED MerchantNotAllowed | HTTP 422 VAULT_REJECTED MerchantNotAllowed mandate_vault refused: MerchantNotAllowed | PASS | none |
| flow | wrong-merchant payment (agent key direct) | failed transaction: MerchantNotAllowed | MerchantNotAllowed | PASS | [djyqV4tj...](https://explorer.solana.com/tx/djyqV4tjTgB9umKQu5F1bbA8nGibeuuepF4cmWEEv26UAnj6GQejNcScHixZ9Vv7P3UiNM1zmckfhpTaXka6hb1?cluster=devnet) |
| flow | above threshold, approval still pending (adapter) | 422 VAULT_REJECTED ApprovalRequired | HTTP 422 VAULT_REJECTED ApprovalRequired mandate_vault refused: ApprovalRequired | PASS | none |
| flow | above threshold without co-signature (agent key direct) | failed transaction: ApprovalRequired | ApprovalRequired | PASS | [4csnew8U...](https://explorer.solana.com/tx/4csnew8UPpaNS6h6EXxQ8JpoUeR6ei6h4KTFRqNW7hucb2sXcSSwNZywARDZHZXKpehnMZKYXqNDvUm8Xp7muQBb?cluster=devnet) |
| flow | above threshold after approval: co-signed | captured with agent + approver signatures | decide HTTP 200; 8160 tetri -> captured; 2 signer(s) | PASS | [4VdWvbdA...](https://explorer.solana.com/tx/4VdWvbdAMxuumQLp8mS8dV4Hhk7fy1ETCtEcpGp9CqTqszwAzCzVoiLteUJNwbmQnQcFZbT1JzVGG1WT8VxtooZA?cluster=devnet) |
| flow | replay of the same order (adapter) | no second payment: original signature, replayed:true, spent unchanged | HTTP 200 {"status":"captured","approved":false,"replayed":true}; same signature: true; spent 12240 -> 12240 | PASS | none |
| flow | replay of the same order (agent key direct) | failed transaction: AccountAlreadyExists | AccountAlreadyExists | PASS | [4RrfcVR5...](https://explorer.solana.com/tx/4RrfcVR5dWv8Sv2H9cpLcf4LTJ9HM4WKmUTs3hGhwVg1z1pai4sRs3BSjZJCLqCM11qGtyW9oZnjaqizYenJXRzY?cluster=devnet) |
| flow | revoke and refund (adapter) | revoked, 12760 refunded to the owner | HTTP 200 {}; owner received 12760 | PASS | [3NdTfW3C...](https://explorer.solana.com/tx/3NdTfW3CG9UUB6d7hjsg2CyeVD73t3koNNLiDfCNUeUSVE7tFMtpto79Tw4iksWu12313crwxx6yYwLAtJtpMAYD?cluster=devnet) |
| flow | payment after vault revoke, mandate still live at the Gateway (adapter) | 422 VAULT_REJECTED Revoked | HTTP 422 VAULT_REJECTED Revoked mandate_vault refused: Revoked | PASS | none |
| flow | payment after revoke (agent key direct) | failed transaction: Revoked | Revoked | PASS | [3rWkHhaP...](https://explorer.solana.com/tx/3rWkHhaP4rvE8oUqmaeYRJg4Z84dohZohbvKkHzRzU4LV849nAUXUiXR2gKYLKe6xxSn3yzeuvqq5jbrBN1uZurd?cluster=devnet) |
| flow | revoke the mandate at the Gateway | HTTP 200 | HTTP 200; revocation confirmed (solana revoked) | PASS | none |
| flow | payment after the mandate is revoked (adapter) | 409 MANDATE_REVOKED, nothing signed | HTTP 409 MANDATE_REVOKED mandate mnd_cftvkagr75m3j71avktm is revoked | PASS | none |
| audit: split payments (R-CUMULATIVE) | part 1 through the Gateway (under the threshold) | ALLOW, captured on devnet | ALLOW 5040 tetri -> captured | PASS | [4FTzsuo6...](https://explorer.solana.com/tx/4FTzsuo6Y9fkn7KUZPgSk4dGfuScKjsuPT26RqMjVZKhwXKCUMQMUD8VDtgrC9qTkBZBpe7j6XuVoSaTaZThsYjU?cluster=devnet) |
| audit: split payments (R-CUMULATIVE) | part 2: the cumulative total passes the threshold | STEP_UP CUMULATIVE_STEP_UP_THRESHOLD, pending_approval, no money moved | STEP_UP [CUMULATIVE_STEP_UP_THRESHOLD] 5040 tetri -> pending_approval, approvalId apr_a1hnpaanyg9g55f7qzyf; spent 5040 (part 1: 5040) | PASS | none |
| audit: split payments (R-CUMULATIVE) | part 2 after approval | captured on devnet | decide HTTP 200; 5040 tetri -> captured | PASS | [3PQmN1YB...](https://explorer.solana.com/tx/3PQmN1YBqmHJRjxoEViPHnmu4SJ4WnyU55RAH9krJaWVsj4vQ6oFZv4eJPp6LJB9UaFPjKv9izfaHtArSyNeRYuz?cluster=devnet) |
| audit: split payments (R-CUMULATIVE) | KNOWN OPEN: adapter called directly, order unknown to the Gateway, at or under the threshold | still pays: the program's threshold is per transaction (AUDIT.md, open) | HTTP 200 {"status":"captured","approved":false} | OBSERVED | [2hmLxoqQ...](https://explorer.solana.com/tx/2hmLxoqQWQpECpAWBeV2mXcjhrxyNMZZjt6fcwVHp2FuKZxivpbU8nGs1SZKmbz2zEFSH1AtDjY35zsb79BhApKv?cluster=devnet) |
| audit: split payments (R-CUMULATIVE) | REGRESSION: splitting no longer avoids the approval threshold | the Gateway asks once the total passes the threshold | 5040 + 5040 tetri against threshold 8000: part 2 was STEP_UP [CUMULATIVE_STEP_UP_THRESHOLD] | PASS | none |
| audit: vault for a revoked mandate (right after revoke) | POST /vaults for a mandate the Gateway reports revoked (adapter) | 409 MANDATE_REVOKED, no vault | Gateway status revoked, revocation pending (solana pending); adapter HTTP 409 MANDATE_REVOKED mandate mnd_f6ymx7x69a3rrrjn3qvj is revoked | PASS | none |
| audit: vault for a revoked mandate (right after revoke) | no vault exists on chain for it | 404 VAULT_NOT_FOUND | HTTP 404 VAULT_NOT_FOUND no vault on-chain for mnd_f6ymx7x69a3rrrjn3qvj | PASS | none |
| audit: vault for a revoked mandate (right after revoke) | payment for it, adapter called directly | refused (no vault, or MANDATE_REVOKED) | HTTP 404 VAULT_NOT_FOUND no vault on-chain for mnd_f6ymx7x69a3rrrjn3qvj | PASS | none |
| audit: vault for a revoked mandate (right after revoke) | REGRESSION: the adapter no longer creates a vault for a revoked mandate | refused, no vault, no payment | Gateway revocation pending (solana pending) | PASS | none |
| audit: vault for a revoked mandate (after the Gateway confirmed 'no_vault') | POST /vaults for a mandate the Gateway reports revoked (adapter) | 409 MANDATE_REVOKED, no vault | Gateway status revoked, revocation confirmed (solana no_vault); adapter HTTP 409 MANDATE_REVOKED mandate mnd_yt06cqawv2q8x6agdekw is revoked | PASS | none |
| audit: vault for a revoked mandate (after the Gateway confirmed 'no_vault') | no vault exists on chain for it | 404 VAULT_NOT_FOUND | HTTP 404 VAULT_NOT_FOUND no vault on-chain for mnd_yt06cqawv2q8x6agdekw | PASS | none |
| audit: vault for a revoked mandate (after the Gateway confirmed 'no_vault') | payment for it, adapter called directly | refused (no vault, or MANDATE_REVOKED) | HTTP 404 VAULT_NOT_FOUND no vault on-chain for mnd_yt06cqawv2q8x6agdekw | PASS | none |
| audit: vault for a revoked mandate (after the Gateway confirmed 'no_vault') | REGRESSION: the adapter no longer creates a vault for a revoked mandate | refused, no vault, no payment | Gateway revocation confirmed (solana no_vault) | PASS | none |
| fails closed: Gateway down | payment with the Gateway down (adapter) | 502 GATEWAY_UNREACHABLE, nothing signed | HTTP 502 GATEWAY_UNREACHABLE /mandates/mnd_y21m9qej6jcdkbsjes8q: fetch failed | PASS | none |
| fails closed: Gateway down | vault creation with the Gateway down (adapter) | 502 GATEWAY_UNREACHABLE, nothing sent | HTTP 502 GATEWAY_UNREACHABLE /mandates/mnd_y21m9qej6jcdkbsjes8q: fetch failed | PASS | none |
| fails closed: Gateway down | no money moved while the Gateway was down | spent unchanged at 0 | spent 0 -> 0 | PASS | none |

### verify --require-devnet on this tree (2026-12-06)

`node scripts/solana/own-env.ts pnpm verify --require-devnet`, base commit 9a75c87 + the uncommitted devnet-flow.ts update (and this STATUS entry). Own keys, koiafk TEST mint. Table exactly as printed:

```
Mandati verification  2026-12-06T08:59:33.879Z  commit 9a75c87  + 2 uncommitted change(s)
Bank and shops are MOCK. NOT RUN means it was not checked, not that it works.

check                                 result   detail
------------------------------------  -------  --------------------------------------------------------------------------------------------------------------
preflight (pnpm preflight)            PASS     required checks passed
typecheck                             PASS     10 projects
all tests (pnpm test)                 PASS     262 passed, 0 failed, 1 skipped
smoke test: local story               PASS     12 of 12 steps passed
smoke test: approval needs token      NOT RUN  0 of 1 steps passed; approval without token refused: APPROVER_TOKEN is not set: anyone who can reach :4000 can
smoke test: Solana devnet             PASS     4 of 4 steps passed
red team: scenarios 2-8               PASS     7 of 7 attacks refused
red team 1: Gateway bypass on devnet  FAIL     see redteam.log

6 PASS, 1 FAIL, 1 NOT RUN
```

- **NOT RUN:** `APPROVER_TOKEN` is not set on this machine, so "approval needs token" was not checked.
- **FAIL, red team scenario 1** (pay the unlisted shop `kutaisi-market` through the adapter, expected `422 VAULT_REJECTED (MerchantNotAllowed)`): it returned `502 SOLANA_UNAVAILABLE` once, and its test-vault revoke also failed ("could not revoke the test vault of mnd_hnhn68c9m2ng8zfn9yxh"; that vault may still hold 10000 test tokens).
- **Most likely cause: flaky public devnet RPC, not proven.** The failing response did not carry the RPC message and the adapter does not log it (`services/solana-adapter/src/app.ts:141-142`), so a 429 is not proven. The public RPC answered "Too many requests" during the earlier own-key setup run; that text was not seen in this verify run's logs.
- **Why it is not a config gap:** the `kutaisi-market` token account `Ff5GbsBsxaevuc5DPbbKMbgTHdrrYkCcm82khdLqdvxY` exists on devnet for the koiafk TEST mint, owned by its wallet, and the same wrong-merchant payment gave `MerchantNotAllowed` in the devnet-flow run and the verify smoke test.
- **Re-runs:** the identical scenario passed twice in a row (`422 VAULT_REJECTED (MerchantNotAllowed)`) with the same keys. No code changed between the failing run and the re-runs.
- **Plainly: `verify --require-devnet` is not reliably green on the public RPC.** The fix is a dedicated RPC (`SOLANA_RPC_URL`) or a retry on the adapter's RPC calls / the red team call. Neither was done here.

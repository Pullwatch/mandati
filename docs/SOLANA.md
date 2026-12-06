# Mandati on Solana

The Solana rail is a small Anchor program, `mandate_vault`, deployed on devnet at
[`7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp`](https://explorer.solana.com/address/7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp?cluster=devnet).
It is a hackathon prototype on devnet with a test token that has no value. It has not been audited.

## Why on chain

The Gateway is a rule engine that decides ALLOW, STEP_UP or BLOCK. If it were the only thing between an agent and the money, a bug or a bypass in it would be a bug in the money. On Solana the mandate's budget is locked in an account, and the program enforces the limits that were set when that account was created, even when the Gateway is skipped. The adapter checks off chain that those limits match the signed mandate. The agent's key can only call `pay` on a vault, and the program decides.

## What the program enforces itself

| Rule | Where | Error when broken |
|---|---|---|
| Budget: total paid can never exceed what was locked | `pay` | `BudgetExceeded` |
| Expiry: no payment after `expires_at` | `pay` | `Expired` |
| Merchant allow-list: 1 to 8 token owners fixed at creation | `pay` | `MerchantNotAllowed` |
| Approval line: above `step_up_above` the vault's approver must co-sign | `pay` | `ApprovalRequired`, `WrongApprover` |
| One receipt per order id, so an order cannot be paid twice | `pay` | `AccountAlreadyExists` |
| Revoke: the owner stops the vault and the unspent balance returns to the owner | `revoke` | later payments fail with `Revoked` |
| Locked funds: the budget moves into the vault when it is created, with the mandate hash as the account seed | `create_vault` | none |
| Any token mint must have 2 decimals, so 1 unit is 1 tetri (classic SPL Token program) | `create_vault` | `WrongDecimals` |

## Proof on devnet

Each line below is a real devnet transaction from `STATUS-L2.md` (vault created with our own keys and test mint, program not modified). The refused payments were sent straight with the agent key, with no Gateway and no adapter in the way, so the failed transaction is on chain.

| What happened | Transaction |
|---|---|
| Vault for this mandate holding 250.00 test tokens (25,000 tetri) | [23LPkB5w...](https://explorer.solana.com/tx/23LPkB5wRCBTtrKE2fY5BWzfuuMPRwPjNatw7Dg5rbBZMZaFVdzdAe8WuvV5Vhfbm1JM7Miu1G4Fhx2zqmPg9AQe?cluster=devnet) |
| Payment inside the mandate: allowed, tokens move to the shop | [FuYmiiDC...](https://explorer.solana.com/tx/FuYmiiDC8UyqwQoMFyQAfkdwD5abSa6vJPAPtzbk3PbENxCbzPeBSjy1mBU8s1vzARNXy9Ct6pQxU7SefSByfjq?cluster=devnet) |
| Agent key sends more than what is left of the budget, skipping our Gateway: the program refuses (`BudgetExceeded`) | [2Rpq8zyF...](https://explorer.solana.com/tx/2Rpq8zyF37ARr7A7hAD9nUgRxD7LHuMKPsQqNQaymaQHvVfGpLfqAYRp1tZyDjTcxW6YFMrHVU6SRsD9nKL8dsAC?cluster=devnet) |
| Agent key pays a shop that is not in the mandate: refused (`MerchantNotAllowed`) | [5UwUbAzk...](https://explorer.solana.com/tx/5UwUbAzkYezByipAsY7FAaqzvrdrRQXWKq1UmoPgqHSJKcRZAPYJVXcEkXQNShmdKRAuRGErSXeiu1kJQRc5gnP7?cluster=devnet) |
| Payment above the approval line without the approver's signature: refused (`ApprovalRequired`) | [5A8ZgifD...](https://explorer.solana.com/tx/5A8ZgifDrZt4VMyhf5pdCnLwZKueyjmRZyrjGuSsxZ2SbZzHD3Pr9GQJPeYufrCGuMZCVdgRWDiSJeSxRf38CZxi?cluster=devnet) |
| Same kind of payment with the approver co-signing: accepted, 2 signers | [5BqJMstC...](https://explorer.solana.com/tx/5BqJMstCvfPRbLUXG64Bc7NCQR2uRVE2nD2zfT7rsCCNjuMxqhbDKYKJ3NTNtJt1ZHfqGJGXoXbXXsjU6sV8VA34?cluster=devnet) |
| Same order paid twice: refused (`AccountAlreadyExists`, one receipt per order) | [3ZsxZQwG...](https://explorer.solana.com/tx/3ZsxZQwGS34xxzz31Bsfo6aPeysJP853UuFmLrPhRXeqb7GLVdaGL1GQqCHFEGonJGnqBi7JygdPba2jLnscNhJG?cluster=devnet) |
| Owner revokes: the unspent balance returns to the owner in the same transaction | [5nxGWcHT...](https://explorer.solana.com/tx/5nxGWcHT3YvSRbRaqkeagWtfVXBNaM3FuMNXR4azSs3rAEH1BbvPSFv4wsQpMBvMzAVSrHGu2FLqcdzGhaaMRHc1?cluster=devnet) |
| Payment after revoke: refused (`Revoked`) | [Y3ncUa23...](https://explorer.solana.com/tx/Y3ncUa239bYaLDnddDVj4ZVm3yuDS71rQn9o7D2pgdKyeF7SAZ1zYyoiJ1vXTuCB2Lg8H1YoaA7vi7nfLWMrRXD?cluster=devnet) |

To reproduce on your machine with your own devnet keys, run `node scripts/solana/own-env.ts node scripts/solana/devnet-flow.ts` for the full flow, and `node scripts/solana/own-env.ts pnpm verify --require-devnet` for the checks and the smoke test. The nine transactions above come from the 31-record run in [`STATUS-L2.md`](../STATUS-L2.md); a later post-audit re-run has 42 records.

## What is on chain and what is not

| On chain (the program) | Off chain (Gateway and adapters) |
|---|---|
| budget, expiry, merchant list, approval line, revoke, one receipt per order | reading the shop's offer, flagging injected text, price-change checks |
| who may approve (the approver key) | a running total over 24 hours that makes split payments ask for approval |
| the funds themselves | the hash-chained audit log, Telegram approvals, the bank rail |

## Known limits

- There is no per-payment maximum in the program. A payment at or under the approval line needs no co-signature, and only the total budget is capped on chain. The Gateway's 24-hour cumulative rule covers split payments; the program does not.
- A vault address that someone else created first cannot be used by the real owner. The adapter detects this (`VAULT_ADDRESS_TAKEN`); fixing it needs a program change.
- The adapter refuses any payment the Gateway did not authorize (`ORDER_UNKNOWN`, fail closed). The agent key used directly on chain can still pay at or under the approval line, within budget and to listed merchants (see the first limit). A hijacked Gateway that wrongly says ALLOW can still get the adapter to pay within the on-chain limits.
- The public devnet RPC is probably rate-limiting: one verification run failed once with `SOLANA_UNAVAILABLE` and passed on re-run; the cause is not proven.
- Anyone can pre-create the vault's token account, and `create_vault` creates it with `init`, so the real owner's creation would fail. This is untested.
- Agent and approver can be the same key: `create_vault` does not check it, and one signature would then satisfy the approval check.
- `revoke` returns only the unspent balance. Money already paid is not refunded on chain, and accounts are not closed, so rent is not reclaimed.
- The program is upgradeable by the deployer key, and we have not verified that the deployed binary matches the source.
- Everything runs on devnet with a test mint. No real money, no mainnet, no audit.

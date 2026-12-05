// Response shapes from docs/API.md that are not in packages/shared yet. Everything else comes from shared.
import { z } from "zod";
import { AuditEntry, Cart, InjectionFlag, MandateId, Order, SignedMandate, Tetri } from "@mandati/shared";

export const AuditLog = z.array(AuditEntry);

export const Health = z.object({ ok: z.boolean(), service: z.string(), mode: z.string() });
export type Health = z.infer<typeof Health>;

export const Registered = z.object({ mandateId: MandateId, mandateHash: z.string(), status: z.literal("active") });
export type Registered = z.infer<typeof Registered>;

export const MandateView = z.object({
  signed: SignedMandate,
  status: z.enum(["active", "revoked", "expired"]),
  spentTetri: Tetri,
  heldTetri: Tetri,
  remainingBudgetTetri: Tetri,
});
export type MandateView = z.infer<typeof MandateView>;

export const Revoked = z.object({ mandateId: MandateId, status: z.literal("revoked") });

export const RunCreated = z.object({ runId: z.string().min(1), status: z.string() });
export type RunCreated = z.infer<typeof RunCreated>;

export const RunStatus = z.object({
  runId: z.string().min(1),
  mandateId: MandateId,
  status: z.enum(["planning", "awaiting_approval", "done", "failed"]),
  carts: z.array(Cart),
  orders: z.array(Order),
  flags: z.array(InjectionFlag),
  log: z.array(z.string()),
});
export type RunStatus = z.infer<typeof RunStatus>;

export const Orders = z.array(Order);

export const AuditResult = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), seq: z.number().int(), reason: z.string() }),
]);
export type AuditResult = z.infer<typeof AuditResult>;

export const Hold = z.object({
  holdId: z.string(),
  orderId: z.string(),
  mandateId: MandateId,
  amountTetri: Tetri,
  status: z.string(),
});
export type Hold = z.infer<typeof Hold>;

export const Vault = z.object({
  vault: z.string(),
  budgetTetri: Tetri,
  spentTetri: Tetri,
  expiresAt: z.string(),
  revoked: z.boolean(),
  explorer: z.url().startsWith("https://explorer.solana.com/").optional(),
});
export type Vault = z.infer<typeof Vault>;

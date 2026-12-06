// Cross-service contracts. Any change here goes in docs/DECISIONS.md and docs/API.md.
import { z } from "zod";
import { idPattern } from "./ids.ts";

// ---------- primitives ----------
export const IsoTime = z.iso.datetime({ offset: true });
export const Tetri = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const PositiveTetri = Tetri.min(1);
export const Currency = z.literal("GEL");
export const Rail = z.enum(["tbc", "solana"]);
export type Rail = z.infer<typeof Rail>;
export const Category = z.enum(["pharmacy", "grocery", "household", "electronics", "alcohol", "tobacco", "other"]);
export type Category = z.infer<typeof Category>;
export const MerchantId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/);

export const MandateId = z.string().regex(idPattern("mnd"));
export const OrderId = z.string().regex(idPattern("ord"));
export const CartId = z.string().regex(idPattern("cart"));
export const ApprovalId = z.string().regex(idPattern("apr"));

const B64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);

// ---------- IntentMandate ----------
export const IntentMandate = z
  .object({
    id: MandateId,
    version: z.literal(1),
    principal: z.object({ displayName: z.string().min(1), locale: z.enum(["ka", "en"]) }).strict(),
    agentId: z.string().min(1),
    currency: Currency,
    budgetTetri: PositiveTetri,
    /** Payments strictly above this need Telegram approval (STEP_UP). */
    stepUpAboveTetri: Tetri,
    maxPerPaymentTetri: PositiveTetri.optional(),
    allowedCategories: z.array(Category).min(1),
    /** Absent = any merchant selling an allowed category. */
    allowedMerchants: z.array(MerchantId).min(1).optional(),
    rails: z.array(Rail).min(1),
    deliveryCity: z.string().min(1).optional(),
    note: z.string().max(500).optional(),
    createdAt: IsoTime,
    expiresAt: IsoTime,
    nonce: z.string().min(8),
  })
  .strict()
  .refine((m) => Date.parse(m.expiresAt) > Date.parse(m.createdAt), {
    message: "expiresAt must be after createdAt",
    path: ["expiresAt"],
  })
  .refine((m) => m.stepUpAboveTetri <= m.budgetTetri, {
    message: "stepUpAboveTetri must not exceed budgetTetri",
    path: ["stepUpAboveTetri"],
  });
export type IntentMandate = z.infer<typeof IntentMandate>;

export const Ed25519Signature = z
  .object({
    alg: z.literal("ed25519"),
    /** raw 32-byte public key, base64 */
    publicKey: B64,
    /** 64-byte signature over mandateSigningBytes(mandate), base64 */
    value: B64,
  })
  .strict();
export type Ed25519Signature = z.infer<typeof Ed25519Signature>;

export const SignedMandate = z.object({ mandate: IntentMandate, signature: Ed25519Signature }).strict();
export type SignedMandate = z.infer<typeof SignedMandate>;

// ---------- Offers (extractor output; planner never sees raw merchant text) ----------
export const InjectionFlag = z
  .object({
    kind: z.enum(["instruction", "price_mismatch", "suspicious_link", "other"]),
    field: z.string().min(1),
    excerpt: z.string().max(200),
  })
  .strict();
export type InjectionFlag = z.infer<typeof InjectionFlag>;

export const Offer = z
  .object({
    merchantId: MerchantId,
    sku: z.string().min(1),
    name: z.string().min(1),
    category: Category,
    priceTetri: PositiveTetri,
    currency: Currency,
    inStock: z.boolean(),
    observedAt: IsoTime,
    source: z.enum(["mock", "real"]),
    flags: z.array(InjectionFlag),
  })
  .strict();
export type Offer = z.infer<typeof Offer>;

// ---------- Cart ----------
export const CartItem = z
  .object({
    sku: z.string().min(1),
    name: z.string().min(1),
    category: Category,
    quantity: z.number().int().min(1),
    unitPriceTetri: PositiveTetri,
    lineTotalTetri: PositiveTetri,
  })
  .strict()
  .refine((i) => i.lineTotalTetri === i.quantity * i.unitPriceTetri, {
    message: "lineTotalTetri must equal quantity * unitPriceTetri",
    path: ["lineTotalTetri"],
  });
export type CartItem = z.infer<typeof CartItem>;

/** One cart per merchant; a basket across shops is several carts. */
export const Cart = z
  .object({
    id: CartId,
    mandateId: MandateId,
    merchantId: MerchantId,
    currency: Currency,
    items: z.array(CartItem).min(1),
    totalTetri: PositiveTetri,
    createdAt: IsoTime,
  })
  .strict()
  .refine((c) => c.totalTetri === c.items.reduce((s, i) => s + i.lineTotalTetri, 0), {
    message: "totalTetri must equal the sum of lineTotalTetri",
    path: ["totalTetri"],
  });
export type Cart = z.infer<typeof Cart>;

// ---------- Gateway decision ----------
export const DecisionKind = z.enum(["ALLOW", "STEP_UP", "BLOCK"]);
export type DecisionKind = z.infer<typeof DecisionKind>;

export const ReasonCode = z.enum([
  "MANDATE_NOT_FOUND",
  "MANDATE_SIGNATURE_INVALID",
  "MANDATE_EXPIRED",
  "MANDATE_REVOKED",
  "BUDGET_EXCEEDED",
  "PER_PAYMENT_LIMIT_EXCEEDED",
  "CATEGORY_NOT_ALLOWED",
  "MERCHANT_NOT_ALLOWED",
  "RAIL_NOT_ALLOWED",
  "VAULT_ADDRESS_TAKEN",
  "CURRENCY_MISMATCH",
  "CART_INVALID",
  "PRICE_CHANGED",
  "ABOVE_STEP_UP_THRESHOLD",
  "CUMULATIVE_STEP_UP_THRESHOLD",
  "INJECTION_FLAGGED",
  "DUPLICATE_REQUEST",
  "APPROVAL_DENIED",
  "APPROVAL_EXPIRED",
]);
export type ReasonCode = z.infer<typeof ReasonCode>;

export const Reason = z.object({ code: ReasonCode, ruleId: z.string().min(1), message: z.string() }).strict();
export type Reason = z.infer<typeof Reason>;

/** Body of POST /payments/authorize (agent -> gateway). */
export const PaymentRequest = z
  .object({
    mandateId: MandateId,
    cart: Cart,
    rail: Rail,
    idempotencyKey: z.string().min(8).max(128),
    /** Total the plan showed the user; a mismatch with the live quote triggers PRICE_CHANGED. */
    plannedTotalTetri: PositiveTetri.optional(),
  })
  .strict();
export type PaymentRequest = z.infer<typeof PaymentRequest>;

export const Decision = z
  .object({
    decision: DecisionKind,
    reasons: z.array(Reason),
    mandateId: MandateId,
    orderId: OrderId,
    approvalId: ApprovalId.optional(),
    amountTetri: Tetri,
    /** Budget left after this decision (ALLOW / STEP_UP reserve amountTetri; BLOCK does not). */
    remainingBudgetTetri: Tetri,
    evaluatedAt: IsoTime,
  })
  .strict()
  .refine((d) => (d.decision === "STEP_UP") === (d.approvalId !== undefined), {
    message: "approvalId is required for STEP_UP and only for STEP_UP",
    path: ["approvalId"],
  })
  .refine((d) => d.decision === "ALLOW" || d.reasons.length > 0, {
    message: "STEP_UP and BLOCK need at least one reason",
    path: ["reasons"],
  });
export type Decision = z.infer<typeof Decision>;

// ---------- Orders ----------
export const OrderStatus = z.enum([
  "pending_approval",
  "authorized",
  "held",
  "captured",
  "released",
  "refunded",
  "blocked",
  "failed",
]);
export type OrderStatus = z.infer<typeof OrderStatus>;

export const Order = z
  .object({
    id: OrderId,
    mandateId: MandateId,
    cartId: CartId,
    merchantId: MerchantId,
    rail: Rail,
    amountTetri: PositiveTetri,
    currency: Currency,
    status: OrderStatus,
    decision: DecisionKind,
    approvalId: ApprovalId.optional(),
    /** TBC hold id or Solana transaction signature, once the rail has acted. */
    railRef: z.string().min(1).optional(),
    createdAt: IsoTime,
    updatedAt: IsoTime,
  })
  .strict();
export type Order = z.infer<typeof Order>;

// ---------- Approvals (STEP_UP via Telegram) ----------
export const ApprovalStatus = z.enum(["pending", "approved", "denied", "expired"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const Approval = z
  .object({
    id: ApprovalId,
    orderId: OrderId,
    mandateId: MandateId,
    merchantId: MerchantId,
    amountTetri: PositiveTetri,
    reasons: z.array(Reason).min(1),
    channel: z.literal("telegram"),
    status: ApprovalStatus,
    createdAt: IsoTime,
    expiresAt: IsoTime,
    decidedAt: IsoTime.optional(),
    decidedBy: z.string().min(1).optional(),
  })
  .strict();
export type Approval = z.infer<typeof Approval>;

/** Body of POST /approvals/:id/decide (approver-bot -> gateway). */
export const ApprovalDecision = z.object({ approve: z.boolean(), decidedBy: z.string().min(1) }).strict();
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

// ---------- Audit log (hash-chained) ----------
export const AuditEventType = z.enum([
  "mandate.registered",
  "mandate.revoked",
  "payment.decided",
  "approval.requested",
  "approval.decided",
  "rail.held",
  "rail.captured",
  "rail.released",
  "rail.refunded",
  "rail.failed",
  "injection.flagged",
]);
export type AuditEventType = z.infer<typeof AuditEventType>;

export const AuditEntry = z
  .object({
    seq: z.number().int().nonnegative(),
    at: IsoTime,
    type: AuditEventType,
    mandateId: MandateId,
    refId: z.string().min(1).nullable(),
    payload: z.record(z.string(), z.unknown()),
    prevHash: Hex64,
    hash: Hex64,
  })
  .strict();
export type AuditEntry = z.infer<typeof AuditEntry>;

// ---------- Errors ----------
export const ApiError = z
  .object({ error: z.object({ code: z.string().min(1), message: z.string(), details: z.unknown().optional() }).strict() })
  .strict();
export type ApiError = z.infer<typeof ApiError>;

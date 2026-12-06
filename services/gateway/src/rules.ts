// Fixed payment rules. Pure function: no I/O, no AI. Async facts (signature, quote) are computed by the caller.
import { formatGel } from "@mandati/shared";
import type { Cart, DecisionKind, IntentMandate, Rail, Reason, ReasonCode } from "@mandati/shared";
import type { MerchantInfo, Quote } from "./merchants.ts";

export type RuleInput = {
  now: Date;
  mandate: { data: IntentMandate; status: "active" | "revoked"; signatureValid: boolean } | null;
  cart: Cart;
  mandateId: string;
  rail: Rail;
  merchant: MerchantInfo | undefined;
  /** Budget already held by other orders of this mandate. */
  reservedTetri: number;
  /** The adapter reported that a stranger holds this mandate's vault address. */
  vaultAddressTaken?: boolean;
  /** Money this mandate was already allowed to move inside the rolling approval window. undefined = skip R-CUMULATIVE. */
  recentAllowedTetri?: number;
  plannedTotalTetri?: number;
  /** undefined = skip the price rule (used when re-checking after approval). null = shop unreachable. */
  quote?: Quote | null;
};

export type RuleResult = { decision: DecisionKind; reasons: Reason[]; remainingBudgetTetri: number };

const r = (code: ReasonCode, ruleId: string, message: string): Reason => ({ code, ruleId, message });

export function evaluate(input: RuleInput): RuleResult {
  const { mandate, cart, now } = input;
  const amount = cart.totalTetri;

  // R-MANDATE: nothing else is meaningful without a valid, live mandate.
  if (!mandate) return block(0, r("MANDATE_NOT_FOUND", "R-MANDATE", `unknown mandate ${input.mandateId}`));
  const m = mandate.data;
  const remaining = Math.max(0, m.budgetTetri - input.reservedTetri);
  if (!mandate.signatureValid) return block(remaining, r("MANDATE_SIGNATURE_INVALID", "R-MANDATE", "stored mandate signature does not verify"));
  if (mandate.status === "revoked") return block(remaining, r("MANDATE_REVOKED", "R-MANDATE", "mandate was revoked"));
  if (now.getTime() >= Date.parse(m.expiresAt)) return block(remaining, r("MANDATE_EXPIRED", "R-MANDATE", `mandate expired at ${m.expiresAt}`));

  // Every remaining BLOCK rule is checked, so the user sees all problems at once.
  const blocks: Reason[] = [];
  if (cart.mandateId !== m.id) blocks.push(r("CART_INVALID", "R-CART", "cart belongs to a different mandate"));
  if (!m.rails.includes(input.rail)) blocks.push(r("RAIL_NOT_ALLOWED", "R-RAIL", `rail ${input.rail} not in mandate`));
  if (input.rail === "solana" && input.vaultAddressTaken) {
    blocks.push(r("VAULT_ADDRESS_TAKEN", "R-VAULT", "someone else created an account at this mandate's vault address; it cannot pay on solana"));
  }
  const badCats = [...new Set(cart.items.map((i) => i.category).filter((c) => !m.allowedCategories.includes(c)))];
  if (badCats.length) blocks.push(r("CATEGORY_NOT_ALLOWED", "R-CATEGORY", `categories not allowed: ${badCats.join(", ")}`));
  if (!input.merchant) {
    blocks.push(r("MERCHANT_NOT_ALLOWED", "R-MERCHANT", `unknown shop ${cart.merchantId}`));
  } else if (m.allowedMerchants ? !m.allowedMerchants.includes(input.merchant.id) : !m.allowedCategories.includes(input.merchant.category)) {
    blocks.push(r("MERCHANT_NOT_ALLOWED", "R-MERCHANT", `${input.merchant.id} is not allowed by the mandate`));
  }
  if (m.maxPerPaymentTetri !== undefined && amount > m.maxPerPaymentTetri) {
    blocks.push(r("PER_PAYMENT_LIMIT_EXCEEDED", "R-PER-PAYMENT", `${formatGel(amount)} > ${formatGel(m.maxPerPaymentTetri)} per payment`));
  }
  if (amount > remaining) blocks.push(r("BUDGET_EXCEEDED", "R-BUDGET", `${formatGel(amount)} > ${formatGel(remaining)} remaining`));
  if (blocks.length) return { decision: "BLOCK", reasons: blocks, remainingBudgetTetri: remaining };

  const stepUps: Reason[] = [];
  if (input.quote !== undefined) {
    const priceIssue = checkPrice(cart, input.quote, input.plannedTotalTetri);
    if (priceIssue) stepUps.push(r("PRICE_CHANGED", "R-PRICE", priceIssue));
  }
  if (amount > m.stepUpAboveTetri) {
    stepUps.push(r("ABOVE_STEP_UP_THRESHOLD", "R-STEPUP", `${formatGel(amount)} > ${formatGel(m.stepUpAboveTetri)} approval threshold`));
  } else if (input.recentAllowedTetri !== undefined && input.recentAllowedTetri + amount > m.stepUpAboveTetri) {
    // Splitting a purchase into small payments does not get around the person's approval.
    stepUps.push(r("CUMULATIVE_STEP_UP_THRESHOLD", "R-CUMULATIVE",
      `${formatGel(input.recentAllowedTetri)} recently allowed + ${formatGel(amount)} > ${formatGel(m.stepUpAboveTetri)} approval threshold`));
  }
  return { decision: stepUps.length ? "STEP_UP" : "ALLOW", reasons: stepUps, remainingBudgetTetri: remaining };
}

function block(remaining: number, reason: Reason): RuleResult {
  return { decision: "BLOCK", reasons: [reason], remainingBudgetTetri: remaining };
}

function checkPrice(cart: Cart, quote: Quote | null, planned: number | undefined): string | null {
  if (planned !== undefined && planned !== cart.totalTetri) {
    return `cart ${formatGel(cart.totalTetri)} differs from planned ${formatGel(planned)}`;
  }
  // Fail towards a human: an unverifiable price needs approval rather than passing silently.
  if (quote === null) return "shop price could not be verified";
  if (quote.totalTetri !== cart.totalTetri) {
    return `shop now quotes ${formatGel(quote.totalTetri)}, cart says ${formatGel(cart.totalTetri)}`;
  }
  for (const item of cart.items) {
    const live = quote.items.find((q) => q.sku === item.sku);
    if (!live || live.unitPriceTetri !== item.unitPriceTetri) return `price of ${item.sku} changed`;
  }
  return null;
}

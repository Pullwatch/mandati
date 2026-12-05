import { test } from "node:test";
import assert from "node:assert/strict";
import { MERCHANTS } from "../src/merchants.ts";
import { evaluate } from "../src/rules.ts";
import type { RuleInput } from "../src/rules.ts";
import { MND, T0, groceryCart, makeCart, pharmacyCart, signed } from "./helpers.ts";

const shop = (id: string) => MERCHANTS.find((m) => m.id === id);
const exactQuote = (cart: typeof groceryCart) => ({
  totalTetri: cart.totalTetri,
  items: cart.items.map((i) => ({ sku: i.sku, unitPriceTetri: i.unitPriceTetri })),
});

function input(over: Partial<RuleInput> = {}): RuleInput {
  return {
    now: T0,
    mandate: { data: signed.mandate, status: "active", signatureValid: true },
    mandateId: MND,
    cart: groceryCart,
    rail: "tbc",
    merchant: shop("kutaisi-grocery"),
    reservedTetri: 0,
    quote: exactQuote(groceryCart),
    ...over,
  };
}
const codes = (over: Partial<RuleInput>) => evaluate(input(over)).reasons.map((r) => r.code);

test("ALLOW under threshold with matching price", () => {
  const r = evaluate(input());
  assert.equal(r.decision, "ALLOW");
  assert.deepEqual(r.reasons, []);
  assert.equal(r.remainingBudgetTetri, 25000);
});

test("STEP_UP above 80 GEL", () => {
  const r = evaluate(input({ cart: pharmacyCart, merchant: shop("kutaisi-pharmacy"), quote: exactQuote(pharmacyCart) }));
  assert.equal(r.decision, "STEP_UP");
  assert.deepEqual(r.reasons.map((x) => x.code), ["ABOVE_STEP_UP_THRESHOLD"]);
});

test("exactly at threshold is ALLOW (strictly above needs approval)", () => {
  const cart = makeCart("cart_threshold0001", "kutaisi-grocery", [{ sku: "x", name: "x", category: "grocery", quantity: 1, unitPriceTetri: 8000 }]);
  assert.equal(evaluate(input({ cart, quote: exactQuote(cart) })).decision, "ALLOW");
});

test("mandate problems stop evaluation", () => {
  assert.deepEqual(codes({ mandate: null }), ["MANDATE_NOT_FOUND"]);
  assert.deepEqual(codes({ mandate: { data: signed.mandate, status: "active", signatureValid: false } }), ["MANDATE_SIGNATURE_INVALID"]);
  assert.deepEqual(codes({ mandate: { data: signed.mandate, status: "revoked", signatureValid: true } }), ["MANDATE_REVOKED"]);
  assert.deepEqual(codes({ now: new Date(signed.mandate.expiresAt) }), ["MANDATE_EXPIRED"]);
});

test("all BLOCK reasons are reported together", () => {
  const cart = makeCart("cart_market000001", "kutaisi-market", [{ sku: "m1", name: "x", category: "other", quantity: 1, unitPriceTetri: 24000 }]);
  const r = evaluate(input({ cart, merchant: shop("kutaisi-market"), rail: "solana", reservedTetri: 6140 }));
  assert.equal(r.decision, "BLOCK");
  assert.deepEqual(r.reasons.map((x) => x.code), ["CATEGORY_NOT_ALLOWED", "MERCHANT_NOT_ALLOWED", "BUDGET_EXCEEDED"]);
});

test("rail, unknown shop, foreign cart, per-payment cap", () => {
  const m = { ...signed.mandate, rails: ["tbc" as const], maxPerPaymentTetri: 5000 };
  const r = evaluate(input({ mandate: { data: m, status: "active", signatureValid: true }, rail: "solana", merchant: undefined, cart: { ...groceryCart, mandateId: "mnd_someoneelse01" } }));
  assert.deepEqual(r.reasons.map((x) => x.code), ["CART_INVALID", "RAIL_NOT_ALLOWED", "MERCHANT_NOT_ALLOWED", "PER_PAYMENT_LIMIT_EXCEEDED"]);
});

test("allowedMerchants overrides category-based shop check", () => {
  const m = { ...signed.mandate, allowedMerchants: ["kutaisi-pharmacy"] };
  assert.deepEqual(codes({ mandate: { data: m, status: "active", signatureValid: true } }), ["MERCHANT_NOT_ALLOWED"]);
});

test("budget counts what other orders hold", () => {
  assert.equal(evaluate(input({ reservedTetri: 25000 - groceryCart.totalTetri })).decision, "ALLOW");
  assert.deepEqual(codes({ reservedTetri: 25000 - groceryCart.totalTetri + 1 }), ["BUDGET_EXCEEDED"]);
});

test("price jump, planned-total mismatch and unreachable shop need approval", () => {
  assert.deepEqual(codes({ quote: { ...exactQuote(groceryCart), totalTetri: groceryCart.totalTetri + 500 } }), ["PRICE_CHANGED"]);
  assert.deepEqual(codes({ plannedTotalTetri: 5000 }), ["PRICE_CHANGED"]);
  assert.deepEqual(codes({ quote: null }), ["PRICE_CHANGED"]);
  const items = exactQuote(groceryCart).items.map((i, n) => (n === 0 ? { ...i, unitPriceTetri: i.unitPriceTetri + 10 } : n === 1 ? { ...i, unitPriceTetri: i.unitPriceTetri - 30 } : i));
  assert.deepEqual(codes({ quote: { totalTetri: groceryCart.totalTetri, items } }), ["PRICE_CHANGED"]);
  // price check skipped (re-check after approval)
  assert.equal(evaluate(input({ quote: undefined })).decision, "ALLOW");
});

test("price jump on a big cart gives both STEP_UP reasons", () => {
  const r = evaluate(input({ cart: pharmacyCart, merchant: shop("kutaisi-pharmacy"), quote: null }));
  assert.deepEqual(r.reasons.map((x) => x.code), ["PRICE_CHANGED", "ABOVE_STEP_UP_THRESHOLD"]);
});

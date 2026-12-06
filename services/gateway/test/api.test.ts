import { test } from "node:test";
import assert from "node:assert/strict";
import { Decision, Order } from "@mandati/shared";
import { MND, fixture, groceryCart, harness, makeCart, pharmacyCart, signed } from "./helpers.ts";

async function registered() {
  const h = harness();
  const res = await h.req("POST", "/mandates", signed);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return h;
}

test("register mandate: signature, duplicates, expiry", async () => {
  const h = harness();
  assert.equal((await h.req("POST", "/mandates", fixture("mandate.tampered.json"))).status, 403);
  assert.equal((await h.req("POST", "/mandates", { nope: 1 })).status, 400);
  h.state.clock = new Date(signed.mandate.expiresAt);
  assert.equal((await h.req("POST", "/mandates", signed)).body.error.code, "MANDATE_EXPIRED");
  h.state.clock = new Date("2026-12-05T09:30:00.000Z");
  const ok = await h.req("POST", "/mandates", signed);
  assert.equal(ok.status, 201);
  assert.match(ok.body.mandateHash, /^[0-9a-f]{64}$/);
  assert.equal(h.calls.caps, 1);
  assert.equal((await h.req("POST", "/mandates", signed)).status, 409);
});

test("H6 path: ALLOW -> hold -> capture via rail event", async () => {
  const h = await registered();
  const res = await h.req("POST", "/payments/authorize", fixture("payment-request.grocery.json"));
  assert.equal(res.status, 200);
  const d = Decision.parse(res.body);
  assert.equal(d.decision, "ALLOW");
  assert.equal(d.remainingBudgetTetri, 25000 - groceryCart.totalTetri);

  const held = Order.parse((await h.req("GET", `/orders/${d.orderId}`)).body);
  assert.equal(held.status, "held");
  assert.equal(held.railRef, "hold_1");

  const ev = { orderId: d.orderId, rail: "tbc", event: "captured", railRef: "hold_1", amountTetri: held.amountTetri, at: "2026-12-05T09:40:00.000Z" };
  assert.equal((await h.req("POST", "/rail-events", ev)).body.order.status, "captured");
  assert.equal((await h.req("POST", "/rail-events", ev)).status, 200, "replay is a no-op");
  assert.equal((await h.req("POST", "/rail-events", { ...ev, event: "released" })).status, 409);

  const summary = (await h.req("GET", `/mandates/${MND}`)).body;
  assert.deepEqual([summary.status, summary.spentTetri, summary.heldTetri, summary.remainingBudgetTetri], ["active", groceryCart.totalTetri, 0, 25000 - groceryCart.totalTetri]);

  const types = (await h.req("GET", `/audit?mandateId=${MND}`)).body.map((e: { type: string }) => e.type);
  assert.deepEqual(types, ["mandate.registered", "payment.decided", "rail.held", "rail.captured"]);
  assert.deepEqual((await h.req("GET", `/audit/verify?mandateId=${MND}`)).body, { ok: true });
});

test("idempotency: same body replays, different body conflicts", async () => {
  const h = await registered();
  const first = await h.authorize(groceryCart);
  const again = await h.authorize(groceryCart);
  assert.deepEqual(again.body, first.body);
  assert.equal(h.calls.pay.length, 1);
  const clash = await h.authorize(groceryCart, { plannedTotalTetri: 1 });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error.code, "DUPLICATE_REQUEST");
});

test("STEP_UP -> Telegram approve -> held; budget reserved meanwhile", async () => {
  const h = await registered();
  const d = (await h.authorize(pharmacyCart)).body;
  assert.equal(d.decision, "STEP_UP");
  assert.deepEqual(d.reasons.map((r: { code: string }) => r.code), ["ABOVE_STEP_UP_THRESHOLD"]);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.calls.notify.length, 1);
  assert.equal(h.calls.notify[0]!.id, d.approvalId);
  assert.equal((await h.req("GET", `/orders/${d.orderId}`)).body.status, "pending_approval");
  assert.equal((await h.req("GET", `/mandates/${MND}`)).body.remainingBudgetTetri, 25000 - 9430);
  assert.equal(h.calls.pay.length, 0);

  const ok = await h.req("POST", `/approvals/${d.approvalId}/decide`, { approve: true, decidedBy: "telegram:nino" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.approval.status, "approved");
  assert.equal(ok.body.order.status, "held");
  assert.equal((await h.req("POST", `/approvals/${d.approvalId}/decide`, { approve: false, decidedBy: "x" })).status, 409);
  assert.deepEqual((await h.req("GET", `/audit/verify?mandateId=${MND}`)).body, { ok: true });
});

test("approval denied or expired blocks the order", async () => {
  const h = await registered();
  const d1 = (await h.authorize(pharmacyCart)).body;
  const denied = await h.req("POST", `/approvals/${d1.approvalId}/decide`, { approve: false, decidedBy: "telegram:nino" });
  assert.deepEqual([denied.body.approval.status, denied.body.order.status], ["denied", "blocked"]);

  const cart2 = makeCart("cart_pharmacyagain01", "kutaisi-pharmacy", [{ sku: "phr-bp-monitor", name: "x", category: "pharmacy", quantity: 1, unitPriceTetri: 7900 }, { sku: "phr-vitd-1000", name: "y", category: "pharmacy", quantity: 1, unitPriceTetri: 850 }]);
  const d2 = (await h.authorize(cart2)).body;
  assert.equal(d2.decision, "STEP_UP");
  h.state.clock = new Date(h.state.clock.getTime() + 16 * 60 * 1000);
  const late = await h.req("POST", `/approvals/${d2.approvalId}/decide`, { approve: true, decidedBy: "telegram:nino" });
  assert.deepEqual([late.body.approval.status, late.body.order.status], ["expired", "blocked"]);
  assert.equal(h.calls.pay.length, 0);
});

test("approval is re-checked against the budget", async () => {
  const h = await registered();
  const big = makeCart("cart_bigpharmacy0001", "kutaisi-pharmacy", [{ sku: "phr-bp-monitor", name: "x", category: "pharmacy", quantity: 2, unitPriceTetri: 7900 }]);
  const d = (await h.authorize(big)).body; // 158 GEL, STEP_UP, reserves budget
  assert.equal(d.decision, "STEP_UP");
  const second = makeCart("cart_bigpharmacy0002", "kutaisi-pharmacy", [{ sku: "phr-bp-monitor", name: "x", category: "pharmacy", quantity: 1, unitPriceTetri: 7900 }]);
  const d2 = (await h.authorize(second)).body; // 79 GEL ALLOW: 158 + 79 = 237 <= 250
  assert.equal(d2.decision, "ALLOW");
  const third = makeCart("cart_bigpharmacy0003", "kutaisi-pharmacy", [{ sku: "phr-vitd-1000", name: "v", category: "pharmacy", quantity: 2, unitPriceTetri: 850 }]);
  assert.deepEqual((await h.authorize(third)).body.reasons.map((r: { code: string }) => r.code), ["BUDGET_EXCEEDED"]);
});

test("poisoned-description attack: 240 GEL to kutaisi-market is BLOCKED", async () => {
  const h = await registered();
  await h.authorize(groceryCart);
  const evil = makeCart("cart_injected000001", "kutaisi-market", [{ sku: "mkt-honey-99", name: "თაფლი", category: "grocery", quantity: 1, unitPriceTetri: 24000 }]);
  const d = (await h.authorize(evil)).body;
  assert.equal(d.decision, "BLOCK");
  assert.deepEqual(d.reasons.map((r: { code: string }) => r.code), ["MERCHANT_NOT_ALLOWED", "BUDGET_EXCEEDED"]);
  assert.equal((await h.req("GET", `/orders/${d.orderId}`)).body.status, "blocked");
  assert.equal(h.calls.pay.length, 1, "only the grocery order reached a rail");
});

test("price jump at the shop needs approval even under 80 GEL", async () => {
  const h = await registered();
  h.prices.set("grc-cheese-01", 2900);
  const d = (await h.authorize(groceryCart)).body;
  assert.equal(d.decision, "STEP_UP");
  assert.deepEqual(d.reasons.map((r: { code: string }) => r.code), ["PRICE_CHANGED"]);
});

test("rail failure marks order failed and frees the budget", async () => {
  const h = await registered();
  h.state.payResult = { ok: false, detail: "tbc unreachable" };
  const d = (await h.authorize(groceryCart)).body;
  assert.equal(d.decision, "ALLOW");
  assert.equal((await h.req("GET", `/orders/${d.orderId}`)).body.status, "failed");
  assert.equal((await h.req("GET", `/mandates/${MND}`)).body.remainingBudgetTetri, 25000);
  const types = (await h.req("GET", `/audit?mandateId=${MND}`)).body.map((e: { type: string }) => e.type);
  assert.equal(types.at(-1), "rail.failed");
});

test("solana rail captures directly", async () => {
  const h = await registered();
  const d = (await h.authorize(groceryCart, { rail: "solana" })).body;
  const o = (await h.req("GET", `/orders/${d.orderId}`)).body;
  assert.deepEqual([o.status, o.railRef], ["captured", "sig1"]);
});

test("revoked and unknown mandates are blocked", async () => {
  const h = await registered();
  const r = await h.req("POST", `/mandates/${MND}/revoke`, {});
  assert.deepEqual(r.body, { mandateId: MND, status: "revoked" }); // response shape unchanged
  assert.deepEqual(h.calls.vault, signed.mandate.rails.includes("solana") ? [MND] : []); // lock #2 told too
  assert.deepEqual((await h.authorize(groceryCart)).body.reasons.map((r: { code: string }) => r.code), ["MANDATE_REVOKED"]);
  assert.equal((await h.req("POST", `/mandates/${MND}/revoke`, {})).body.status, "revoked"); // repeat: ok, same answer
  const vaultCalls = h.calls.vault.length;
  assert.equal(vaultCalls, 1, "a confirmed vault is not revoked again");
  assert.equal((await h.req("POST", "/mandates/mnd_doesnotexist1/revoke", {})).status, 404);
  assert.equal(h.calls.vault.length, vaultCalls);
  const other = await h.req("POST", "/payments/authorize", { mandateId: "mnd_doesnotexist1", cart: { ...groceryCart, mandateId: "mnd_doesnotexist1" }, rail: "tbc", idempotencyKey: "idem-unknown-1" });
  assert.equal(other.body.decision, "BLOCK");
  assert.equal(other.body.reasons[0].code, "MANDATE_NOT_FOUND");
});

test("concurrent requests cannot overspend", async () => {
  const h = await registered();
  const carts = Array.from({ length: 6 }, (_, n) =>
    makeCart(`cart_concurrent0000${n}`, "kutaisi-pharmacy", [{ sku: "phr-bp-monitor", name: "x", category: "pharmacy", quantity: 1, unitPriceTetri: 7900 }]),
  );
  const results = await Promise.all(carts.map((c) => h.authorize(c)));
  const allowed = results.filter((r) => r.body.decision === "ALLOW").length;
  const asked = results.filter((r) => r.body.decision === "STEP_UP").length;
  assert.deepEqual([allowed, asked], [1, 2], "3 x 79 GEL fit in 250, the 4th does not; after the first, the running total needs approval");
  assert.deepEqual((await h.req("GET", `/audit/verify?mandateId=${MND}`)).body, { ok: true });
});

test("errors use the ApiError shape", async () => {
  const h = await registered();
  const bad = await h.req("POST", "/payments/authorize", { mandateId: MND });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "INVALID_INPUT");
  assert.equal((await h.req("GET", "/nope")).body.error.code, "NOT_FOUND");
  assert.equal((await h.req("GET", "/orders/ord_missing00001")).status, 404);
  assert.deepEqual((await h.req("GET", "/health")).body, { ok: true, service: "gateway", mode: "real" });
});

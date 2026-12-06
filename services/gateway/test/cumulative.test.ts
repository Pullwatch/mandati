// R-CUMULATIVE: splitting a purchase into small payments must not get around the person's approval.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MND, T0, harness, makeCart, signed } from "./helpers.ts";

/** One grocery cart of `tetri`, with the fake shop quoting exactly that. */
function setup() {
  const h = harness();
  let n = 0;
  const cart = (tetri: number) => {
    const sku = `split-${++n}`;
    h.prices.set(sku, tetri);
    return makeCart(`cart_split${String(n).padStart(7, "0")}`, "kutaisi-grocery", [{ sku, name: sku, category: "grocery", quantity: 1, unitPriceTetri: tetri }]);
  };
  const pay = async (tetri: number) => (await h.authorize(cart(tetri))).body;
  const codes = (d: any): string[] => d.reasons.map((r: any) => r.code);
  const decide = (approvalId: string, approve: boolean) => h.req("POST", `/approvals/${approvalId}/decide`, { approve, decidedBy: "test" });
  return { ...h, cart, pay, codes, decide, register: () => h.req("POST", "/mandates", signed) };
}

test("3 x 30 GEL against an 80 GEL threshold: the order that crosses it asks", async () => {
  const t = setup();
  await t.register();
  assert.equal((await t.pay(3000)).decision, "ALLOW");
  assert.equal((await t.pay(3000)).decision, "ALLOW");
  const third = await t.pay(3000);
  assert.equal(third.decision, "STEP_UP");
  assert.deepEqual(t.codes(third), ["CUMULATIVE_STEP_UP_THRESHOLD"]);
  assert.equal(third.reasons[0].ruleId, "R-CUMULATIVE");
  assert.equal(t.calls.pay.length, 2, "no money moved for the third");
});

test("a total exactly at the threshold is allowed", async () => {
  const t = setup();
  await t.register();
  assert.equal((await t.pay(5000)).decision, "ALLOW");
  assert.equal((await t.pay(3000)).decision, "ALLOW");
  assert.equal((await t.pay(1)).decision, "STEP_UP");
});

test("idempotent replays do not count twice", async () => {
  const t = setup();
  await t.register();
  const cart = t.cart(3000);
  for (let i = 0; i < 4; i++) assert.equal((await t.authorize(cart)).body.decision, "ALLOW");
  assert.equal((await t.pay(5000)).decision, "ALLOW", "30 + 50 = 80");
});

test("pending, denied, released, failed and blocked orders do not count", async () => {
  const t = setup();
  await t.register();
  assert.equal((await t.pay(3000)).decision, "ALLOW");
  const pending = await t.pay(6000);
  assert.equal(pending.decision, "STEP_UP");
  assert.equal((await t.pay(5000)).decision, "ALLOW", "a pending order is not allowed money");
  await t.decide(pending.approvalId, false);

  const u = setup();
  await u.register();
  const held = await u.pay(6000);
  const order = (await u.req("GET", `/orders/${held.orderId}`)).body;
  const released = await u.req("POST", "/rail-events", { orderId: order.id, rail: "tbc", event: "released", railRef: order.railRef, amountTetri: 6000, at: T0.toISOString() });
  assert.equal(released.status, 200);
  u.state.payResult = { ok: false, detail: "bank said no" };
  assert.equal((await u.pay(6000)).decision, "ALLOW", "released does not count");
  u.state.payResult = null;
  assert.equal((await u.pay(30000)).decision, "BLOCK");
  assert.equal((await u.pay(8000)).decision, "ALLOW", "failed and blocked do not count");
});

test("an approved order counts once", async () => {
  const t = setup();
  await t.register();
  assert.equal((await t.pay(5000)).decision, "ALLOW");
  const asked = await t.pay(4000);
  assert.deepEqual(t.codes(asked), ["CUMULATIVE_STEP_UP_THRESHOLD"]);
  const yes = await t.decide(asked.approvalId, true);
  assert.equal(yes.body.order.status, "held", JSON.stringify(yes.body));
  assert.equal(t.store.allowedTetriSince(MND, 0), 9000);
  assert.deepEqual(t.codes(await t.pay(100)), ["CUMULATIVE_STEP_UP_THRESHOLD"]);
});

test("payments older than the window no longer count", async () => {
  const t = setup();
  await t.register();
  assert.equal((await t.pay(6000)).decision, "ALLOW");
  t.state.clock = new Date(T0.getTime() + 24 * 3600_000 - 1);
  assert.equal((await t.pay(3000)).decision, "STEP_UP");
  t.state.clock = new Date(T0.getTime() + 24 * 3600_000);
  assert.equal((await t.pay(3000)).decision, "ALLOW");
});

test("a single large payment keeps its own reason; hard limits still block", async () => {
  const t = setup();
  await t.register();
  await t.pay(5000);
  assert.deepEqual(t.codes(await t.pay(9000)), ["ABOVE_STEP_UP_THRESHOLD"]);
  const over = await t.pay(20000);
  assert.equal(over.decision, "BLOCK");
  assert.deepEqual(t.codes(over), ["BUDGET_EXCEEDED"]);
});

test("concurrent small payments cannot slip under the total together", async () => {
  const t = setup();
  await t.register();
  const results = await Promise.all([3000, 3000, 3000, 3000].map((x) => t.pay(x)));
  assert.equal(results.filter((d) => d.decision === "ALLOW").length, 2);
});

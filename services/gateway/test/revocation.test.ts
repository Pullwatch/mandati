import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { RETRY_DELAYS_MS } from "../src/revocation.ts";
import { openStore } from "../src/store.ts";
import { MND, groceryCart, harness, makeCart, pharmacyCart, signed } from "./helpers.ts";
import type { Bank } from "./helpers.ts";

type H = ReturnType<typeof harness>;

async function registered(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options);
  assert.equal((await h.req("POST", "/mandates", signed)).status, 201);
  return h;
}
const revoke = (h: H) => h.req("POST", `/mandates/${MND}/revoke`, {});
const status = async (h: H) => (await h.req("GET", `/mandates/${MND}/revocation`)).body;
const order = async (h: H, id: string) => (await h.req("GET", `/orders/${id}`)).body;
const audit = async (h: H) => (await h.req("GET", `/audit?mandateId=${MND}`)).body as { type: string; refId: string; payload: Record<string, unknown> }[];
const verified = async (h: H) => assert.deepEqual((await h.req("GET", `/audit/verify?mandateId=${MND}`)).body, { ok: true });
const releases = async (h: H) => (await audit(h)).filter((e) => e.type === "rail.released" && e.payload.rail === "tbc");
const bread = (n: number) => makeCart(`cart_bread000000000${n}`, "kutaisi-grocery", [{ sku: "grc-bread-01", name: "bread", category: "grocery", quantity: n, unitPriceTetri: groceryCart.items.find((i) => i.sku === "grc-bread-01")!.unitPriceTetri }]);
/** Runs the retry the Gateway scheduled and waits for that pass. */
async function retry(h: H) {
  const job = h.state.scheduled.shift();
  assert.ok(job, "a retry was scheduled");
  job.fn();
  await h.app.revoker.idle(MND);
}
const railEvent = (h: H, orderId: string, event: string, railRef: string, amountTetri = 100) =>
  h.req("POST", "/rail-events", { orderId, rail: "tbc", event, railRef, amountTetri, at: "2026-12-05T09:40:00.000Z" });

test("revoke releases every held hold, frees the budget and confirms both rails", async () => {
  const h = await registered();
  const a = (await h.authorize(groceryCart)).body;
  const b = (await h.authorize(bread(1))).body;
  const waiting = (await h.authorize(pharmacyCart)).body;
  assert.equal(waiting.decision, "STEP_UP");
  assert.equal((await status(h)).status, "not_revoked");

  assert.deepEqual((await revoke(h)).body, { mandateId: MND, status: "revoked" });
  assert.deepEqual([(await order(h, a.orderId)).status, (await order(h, b.orderId)).status], ["released", "released"]);
  const s = await status(h);
  assert.equal(s.status, "confirmed");
  assert.ok(s.confirmedAt);
  assert.deepEqual(s.rails.tbc.holds.map((x: { state: string }) => x.state), ["released", "released"]);
  assert.equal(s.rails.tbc.capClosed, false, "the cap is not claimed as closed");
  assert.deepEqual([s.rails.solana.state, s.rails.solana.signature], ["revoked", "sig-revoke"]);
  assert.equal(s.pendingApprovals, 1);
  assert.equal(h.state.scheduled.length, 0);
  assert.equal((await releases(h)).length, 2);
  // Only the pending approval still reserves budget, and a late "yes" is blocked.
  assert.equal((await h.req("GET", `/mandates/${MND}`)).body.heldTetri, pharmacyCart.totalTetri);
  const late = await h.req("POST", `/approvals/${waiting.approvalId}/decide`, { approve: true, decidedBy: "telegram:nino" });
  assert.equal(late.body.order.status, "blocked");
  assert.equal((await status(h)).pendingApprovals, 0);
  assert.equal(h.bank.holds.length, 2, "nothing new at the bank");
  await verified(h);
});

test("idempotent: revoking again releases nothing twice and adds no audit entries", async () => {
  const h = await registered();
  await h.authorize(groceryCart);
  await revoke(h);
  const entries = (await audit(h)).length;
  await Promise.all([revoke(h), revoke(h), h.app.revoker.run(MND), h.app.revoker.reconcileAll()]);
  assert.deepEqual(h.calls.released, ["hold_1"]);
  assert.equal(h.calls.vault.length, 1);
  assert.equal((await audit(h)).length, entries);
  await verified(h);
});

test("retried with backoff while the bank is down; not reported confirmed until it answers", async () => {
  const h = await registered();
  const d = (await h.authorize(groceryCart)).body;
  h.bank.down = true;
  await revoke(h);
  let s = await status(h);
  assert.deepEqual([s.status, s.rails.tbc.confirmed, s.rails.solana.confirmed], ["pending", false, true]);
  assert.match(s.rails.tbc.lastError, /unreachable/);
  assert.equal((await order(h, d.orderId)).status, "held");
  const delays = [h.state.scheduled[0]!.ms];
  await retry(h);
  delays.push(h.state.scheduled[0]!.ms);
  assert.deepEqual(delays, RETRY_DELAYS_MS.slice(0, 2));
  for (let i = 0; i < 10; i++) await retry(h);
  assert.equal(h.state.scheduled[0]!.ms, RETRY_DELAYS_MS.at(-1), "the delay stops growing, the retries do not stop");
  assert.equal(h.state.scheduled.length, 1);

  h.bank.down = false;
  await retry(h);
  s = await status(h);
  assert.equal(s.status, "confirmed");
  assert.equal(s.nextAttemptAt, null);
  assert.equal((await order(h, d.orderId)).status, "released");
  assert.equal(h.state.scheduled.length, 0);
});

test("survives a restart: unconfirmed revocations resume at startup, including ones with no record", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mandati-rev-"));
  const file = path.join(dir, "gateway.db");
  const bank: Bank = { holds: [], down: false };
  try {
    const first = openStore(file);
    const h = await registered({ store: first, bank });
    const d = (await h.authorize(groceryCart)).body;
    bank.down = true;
    await revoke(h);
    h.app.revoker.stop();
    first.close();

    bank.down = false;
    const second = openStore(file);
    const again = harness({ store: second, bank });
    assert.equal((await status(again)).status, "pending");
    await again.app.revoker.reconcileAll();
    assert.equal((await status(again)).status, "confirmed");
    assert.equal((await order(again, d.orderId)).status, "released");
    assert.equal(bank.holds[0]!.status, "released");
    await verified(again);
    again.app.revoker.stop();
    second.close();

    // A mandate revoked by an older Gateway has a status but no revocation record.
    const store = openStore(":memory:");
    const old = await registered({ store });
    store.setMandateStatus(MND, "revoked");
    await old.app.revoker.reconcileAll();
    assert.equal((await status(old)).status, "confirmed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("revoke while a payment is in flight: waits for it, then releases its hold", async () => {
  const h = await registered();
  const pay = h.outbound.pay;
  let letThrough!: () => void;
  const gate = new Promise<void>((r) => (letThrough = r));
  h.outbound.pay = async (o) => (await gate, pay(o));
  const paying = h.authorize(groceryCart);
  while (!h.store.listOrders(MND).length) await sleep(1);
  const revoking = revoke(h);
  await sleep(5);
  assert.equal(h.bank.holds.length, 0);
  letThrough();
  const [d] = await Promise.all([paying, revoking]);
  assert.equal(d.body.decision, "ALLOW");
  assert.equal((await order(h, d.body.orderId)).status, "released");
  assert.equal(h.bank.holds[0]!.status, "released");
  assert.equal((await status(h)).status, "confirmed");
  await verified(h);
});

test("unknown outcome: a hold the Gateway never heard back about is found at the bank and released", async () => {
  const h = await registered();
  h.state.payResult = { ok: false, detail: "tbc unreachable: timeout" };
  const d = (await h.authorize(groceryCart)).body;
  assert.equal((await order(h, d.orderId)).status, "failed");
  h.bank.holds.push({ holdId: "hold_lost", orderId: d.orderId, mandateId: MND, amountTetri: groceryCart.totalTetri, capturedTetri: 0, status: "held" });
  await revoke(h);
  assert.equal(h.bank.holds[0]!.status, "released");
  assert.equal((await status(h)).status, "confirmed");
  const [entry] = await releases(h);
  assert.deepEqual([entry!.refId, entry!.payload.unmatched], [d.orderId, true]);
  // The bank's callback for that release is not an error.
  assert.equal((await railEvent(h, d.orderId, "released", "hold_lost")).status, 200);
  await verified(h);
});

test("an order left authorized by a crash: released if the bank has a hold, failed if it has none", async () => {
  const h = await registered();
  const a = (await h.authorize(groceryCart)).body;
  const b = (await h.authorize(bread(1))).body;
  for (const id of [a.orderId, b.orderId]) {
    const { railRef: _gone, ...o } = h.store.getOrder(id)!.order;
    h.store.updateOrder({ ...o, status: "authorized" });
  }
  h.bank.holds.splice(1, 1); // the second request never reached the bank
  await revoke(h);
  assert.deepEqual([(await order(h, a.orderId)).status, (await order(h, b.orderId)).status], ["released", "failed"]);
  assert.equal((await status(h)).status, "confirmed");
  await verified(h);
});

test("duplicate and late callbacks change nothing and are logged once", async () => {
  const h = await registered();
  const d = (await h.authorize(groceryCart)).body;
  await revoke(h);
  const entries = (await audit(h)).length;
  for (const event of ["released", "released", "held"]) {
    const res = await railEvent(h, d.orderId, event, "hold_1");
    assert.equal(res.status, 200, event);
    assert.equal(res.body.order.status, "released");
  }
  assert.equal((await audit(h)).length, entries);
  assert.equal((await railEvent(h, d.orderId, "captured", "hold_1")).status, 409, "a released hold cannot be captured");
});

test("the bank's callback arriving before the pass finishes does not double-log the release", async () => {
  const h = await registered();
  const d = (await h.authorize(groceryCart)).body;
  const release = h.outbound.releaseHold;
  h.outbound.releaseHold = async (id) => {
    await release(id);
    assert.equal((await railEvent(h, d.orderId, "released", id)).status, 200);
  };
  await revoke(h);
  assert.equal((await releases(h)).length, 1);
  assert.equal((await status(h)).status, "confirmed");
  await verified(h);
});

test("a hold that shows up after confirmation re-opens the revocation and is released", async () => {
  const h = await registered();
  await revoke(h);
  assert.equal((await status(h)).status, "confirmed");
  h.bank.holds.push({ holdId: "hold_bypass", orderId: "ord_bypass00000001", mandateId: MND, amountTetri: 500, capturedTetri: 0, status: "held" });
  const s = await status(h); // reading the status checks the bank again
  assert.equal(h.bank.holds[0]!.status, "released");
  assert.equal(s.status, "confirmed");
  assert.deepEqual((await releases(h)).map((e) => e.refId), ["hold_bypass"]);
  await verified(h);
});

test("partial capture: nothing left to release; captured amount is reported", async () => {
  const h = await registered();
  const d = (await h.authorize(groceryCart)).body;
  Object.assign(h.bank.holds[0]!, { status: "captured", capturedTetri: 1000 });
  await revoke(h); // the capture callback has not arrived yet
  assert.deepEqual(h.calls.released, []);
  assert.equal((await order(h, d.orderId)).status, "captured");
  const s = await status(h);
  assert.equal(s.status, "confirmed");
  assert.deepEqual([s.rails.tbc.holds[0].state, s.rails.tbc.holds[0].capturedTetri], ["captured", 1000]);
  assert.equal((await railEvent(h, d.orderId, "captured", "hold_1", 1000)).status, 200, "late capture callback is a replay");
  await verified(h);
});

test("capture wins the race against the release: the order ends captured, not released", async () => {
  const h = await registered();
  const d = (await h.authorize(groceryCart)).body;
  const release = h.outbound.releaseHold;
  h.outbound.releaseHold = async (id) => {
    Object.assign(h.bank.holds[0]!, { status: "captured", capturedTetri: groceryCart.totalTetri });
    await release(id); // throws: the hold is captured
  };
  await revoke(h);
  assert.equal((await order(h, d.orderId)).status, "captured");
  assert.equal((await status(h)).status, "confirmed");
  await verified(h);
});

test("Solana not answering keeps the revocation pending although the bank is done", async () => {
  const h = await registered();
  await h.authorize(groceryCart);
  h.state.vault = new Error("solana revoke answered 503 SOLANA_NOT_CONFIGURED");
  await revoke(h);
  let s = await status(h);
  assert.deepEqual([s.status, s.rails.tbc.confirmed, s.rails.solana.confirmed, s.confirmedAt], ["pending", true, false, null]);
  assert.match(s.rails.solana.lastError, /SOLANA_NOT_CONFIGURED/);
  h.state.vault = { state: "revoked", signature: "sig-later" };
  await retry(h);
  s = await status(h);
  assert.deepEqual([s.status, s.rails.solana.signature], ["confirmed", "sig-later"]);
  assert.equal((await audit(h)).filter((e) => e.payload.vaultRevoked === true).length, 1);
});

test("no vault on chain counts only after a creation in flight can no longer land", async () => {
  const h = await registered({ noVaultGraceMs: 60_000 });
  h.state.vault = { state: "no_vault" };
  await revoke(h);
  assert.deepEqual([(await status(h)).status, (await status(h)).rails.solana.state], ["pending", "no_vault"]);
  h.state.clock = new Date(h.state.clock.getTime() + 61_000);
  await retry(h);
  assert.equal((await status(h)).status, "confirmed");
});

test("status endpoint: unknown mandate 404", async () => {
  const h = harness();
  assert.equal((await h.req("GET", "/mandates/mnd_doesnotexist1/revocation")).status, 404);
});

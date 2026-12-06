import { test } from "node:test";
import assert from "node:assert/strict";
import { openBank } from "../src/bank.ts";
import type { BankEvent } from "../src/bank.ts";
import { createApp } from "../src/app.ts";
import { SIM_CREDENTIALS } from "../src/tpay-routes.ts";
import { PAYMENT_STATUSES, RESULT_CODES, resultFor } from "../src/tpay.ts";

const MND = "mnd_0123456789abcdef";
const CB = "http://localhost:4150/callback";
const DAY = 86_400_000;

async function harness(answers: number[] = []) {
  const state = { clock: new Date("2026-12-05T10:00:00.000Z") };
  const now = () => state.clock;
  const bank = openBank(":memory:", now);
  const relayed: BankEvent[] = [];
  const calls: { url: string; body: unknown }[] = [];
  const waits: number[] = [];
  const app = createApp({
    bank,
    now,
    relay: { send: (e) => void relayed.push(e) },
    callbacks: {
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(null, { status: answers.shift() ?? 200 });
      }) as unknown as typeof fetch,
      sleep: async (ms) => void waits.push(ms),
    },
  });

  const send = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(path, init);
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  const tokenRequest = (secret = SIM_CREDENTIALS.clientSecret, apikey = SIM_CREDENTIALS.apiKey) =>
    send("/v1/tpay/access-token", {
      method: "POST",
      headers: { apikey, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: SIM_CREDENTIALS.clientId, client_secret: secret }).toString(),
    });
  const token: string = (await tokenRequest()).body.access_token;
  const auth = { apikey: SIM_CREDENTIALS.apiKey, authorization: `Bearer ${token}`, "content-type": "application/json" };
  const post = (path: string, body: unknown = {}) => send(path, { method: "POST", headers: auth, body: JSON.stringify(body) });
  const get = (payId: string) => send(`/v1/tpay/payments/${payId}`, { headers: auth });

  let n = 0;
  const create = (total: number, extra: Record<string, unknown> = {}) =>
    post("/v1/tpay/payments", {
      amount: { currency: "GEL", total, subTotal: total, tax: 0, shipping: 0 },
      preAuth: true,
      returnurl: "http://localhost:3000/back",
      callbackUrl: CB,
      methods: [5],
      extra: MND,
      extra2: "kutaisi-grocery",
      merchantPaymentId: `ord_${String(++n).padStart(8, "0")}`,
      ...extra,
    });
  const approve = (payId: string, body: unknown = {}) => post(`/sim/payments/${payId}/approve`, body);
  const held = async (total: number) => {
    const payId: string = (await create(total)).body.payId;
    await approve(payId);
    return payId;
  };
  await send("/caps", { method: "POST", body: JSON.stringify({ mandateId: MND, capTetri: 25_000, expiresAt: "2027-06-01T00:00:00.000Z" }) });
  return { state, bank, app, relayed, calls, waits, send, tokenRequest, token, auth, post, get, create, approve, held };
}

test("access token: bearer for 1 day; wrong secret 400, wrong apikey 401", async () => {
  const h = await harness();
  const ok = await h.tokenRequest();
  assert.equal(ok.status, 200);
  assert.equal(ok.body.token_type, "Bearer");
  assert.equal(ok.body.expires_in, 86_400);
  assert.equal(ok.body.sim.mock, true);
  assert.equal((await h.tokenRequest("nope")).status, 400);
  assert.equal((await h.tokenRequest(SIM_CREDENTIALS.clientSecret, "nope")).status, 401);

  const created = await h.create(10);
  h.state.clock = new Date(h.state.clock.getTime() + DAY);
  assert.equal((await h.get(created.body.payId)).status, 401, "token expired after 1 day");
});

test("every tpay route needs apikey and bearer token", async () => {
  const h = await harness();
  const partial: Record<string, string>[] = [{ apikey: SIM_CREDENTIALS.apiKey }, { authorization: `Bearer ${h.token}` }];
  for (const headers of partial) {
    for (const [method, path] of [["POST", ""], ["GET", "/x"], ["POST", "/x/completion"], ["POST", "/x/cancel"], ["POST", "/x/refund"]] as const) {
      const res = await h.send(`/v1/tpay/payments${path}`, { method, headers });
      assert.equal(res.status, 401, `${method} ${path}`);
    }
  }
});

test("create: Created with approval_url, no money held until approval; mock marked", async () => {
  const h = await harness();
  const res = await h.create(59.4);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "Created");
  assert.equal(res.body.amount, 59.4);
  assert.equal(res.body.links[0].rel, "approval_url");
  assert.ok(res.body.links[0].uri.endsWith(`/sim/payments/${res.body.payId}/approve`));
  assert.equal(res.body.sim.mock, true);
  assert.match(res.headers.get("x-mandati-mode")!, /mock/);
  assert.equal(h.bank.usedTetri(MND), 0);
});

test("create: rejects 3 decimals, preAuth false, other currency, remote callbackUrl", async () => {
  const h = await harness();
  assert.equal((await h.create(1.234)).status, 400);
  assert.equal((await h.create(10, { preAuth: false })).status, 400);
  assert.equal((await h.create(10, { amount: { currency: "USD", total: 10 } })).status, 400);
  assert.equal((await h.create(10, { callbackUrl: "http://example.com/x" })).status, 400);
});

test("approve -> WaitingConfirm holds under the cap; callback carries only PaymentId, relay stays quiet", async () => {
  const h = await harness();
  const payId = await h.held(59.4);
  const got = await h.get(payId);
  assert.equal(got.body.status, "WaitingConfirm");
  assert.equal(got.body.resultCode, "approved");
  assert.equal(h.bank.usedTetri(MND), 5_940);
  await h.app.callbacksIdle();
  assert.deepEqual(h.calls, [{ url: CB, body: { PaymentId: payId } }]);
  assert.equal(h.relayed.length, 0);
});

test("completion: partial releases the remainder; replay ok; second amount and over-capture refused", async () => {
  const h = await harness();
  const payId = await h.held(100);
  assert.equal((await h.post(`/v1/tpay/payments/${payId}/completion`, { amount: 100.01 })).status, 409);
  const done = await h.post(`/v1/tpay/payments/${payId}/completion`, { amount: 60.5 });
  assert.equal(done.body.status, "Succeeded");
  assert.equal(done.body.confirmedAmount, 60.5);
  assert.equal(h.bank.usedTetri(MND), 6_050);
  assert.equal((await h.post(`/v1/tpay/payments/${payId}/completion`, { amount: 60.5 })).status, 200);
  assert.equal((await h.post(`/v1/tpay/payments/${payId}/completion`, { amount: 10 })).status, 409);
});

test("completion after 30 days is refused and the hold is released", async () => {
  const h = await harness();
  const payId = await h.held(20);
  h.state.clock = new Date(h.state.clock.getTime() + 30 * DAY + 1);
  const token = (await h.tokenRequest()).body.access_token;
  const headers = { ...h.auth, authorization: `Bearer ${token}` };
  const late = await h.send(`/v1/tpay/payments/${payId}/completion`, { method: "POST", headers, body: "{}" });
  assert.equal(late.body.error.code, "PREAUTH_EXPIRED");
  assert.equal((await h.send(`/v1/tpay/payments/${payId}`, { headers })).body.status, "Expired");
  assert.equal(h.bank.usedTetri(MND), 0);
});

test("an unapproved payment expires", async () => {
  const h = await harness();
  const payId = (await h.create(20, { expirationMinutes: 5 })).body.payId;
  h.state.clock = new Date(h.state.clock.getTime() + 5 * 60_000);
  assert.equal((await h.get(payId)).body.status, "Expired");
  assert.equal((await h.approve(payId)).status, 409);
});

test("cancel: no partial cancel of an uncompleted preAuth; full cancel releases", async () => {
  const h = await harness();
  const payId = await h.held(30);
  const part = await h.post(`/v1/tpay/payments/${payId}/cancel`, { amount: 10 });
  assert.equal(part.body.error.code, "PARTIAL_CANCEL_NOT_ALLOWED");
  const full = await h.post(`/v1/tpay/payments/${payId}/cancel`);
  assert.equal(full.body.status, "Returned");
  assert.equal(full.body.returnedAmount, 30);
  assert.equal(h.bank.usedTetri(MND), 0);
});

test("refund: partial then rest; over-refund and refund before completion refused; /cancel refunds too", async () => {
  const h = await harness();
  const payId = await h.held(50);
  const refund = (amount: number) => h.post(`/v1/tpay/payments/${payId}/refund`, { amount });
  assert.equal((await refund(10)).status, 409);
  await h.post(`/v1/tpay/payments/${payId}/completion`);
  assert.equal((await refund(10)).body.status, "PartialReturned");
  assert.equal((await refund(40.01)).status, 409);
  const rest = await h.post(`/v1/tpay/payments/${payId}/cancel`, { amount: 40 });
  assert.equal(rest.body.status, "Returned");
  assert.equal(rest.body.returnedAmount, 50);
  assert.equal(h.bank.usedTetri(MND), 0);
});

test("every decline code is reachable by test card and by amount suffix", async () => {
  const h = await harness();
  for (let i = 1; i < RESULT_CODES.length; i++) {
    const byAmount = (await h.create(Number(`1.9${i}`))).body.payId;
    const a = await h.approve(byAmount);
    assert.equal(a.body.status, "Failed");
    assert.equal(a.body.resultCode, RESULT_CODES[i]);
    const byCard = (await h.create(2)).body.payId;
    assert.equal((await h.approve(byCard, { cardNumber: `400000000000000${i}` })).body.resultCode, RESULT_CODES[i]);
  }
  assert.equal(h.bank.usedTetri(MND), 0);
  const override = (await h.create(1.96)).body.payId;
  assert.equal((await h.approve(override, { cardNumber: "4000000000000000" })).body.status, "WaitingConfirm");
  assert.equal(resultFor(9430), "approved");
  assert.equal(PAYMENT_STATUSES.length, 10);
});

test("lock #1 holds on tpay: over cap, or no mandate cap, is declined", async () => {
  const h = await harness();
  const over = (await h.create(250.01)).body.payId;
  assert.equal((await h.approve(over)).body.resultCode, "decline_not_sufficient_funds");
  const loose = (await h.create(1, { extra: "no mandate" })).body.payId;
  assert.equal((await h.approve(loose)).body.resultCode, "decline_general");
  assert.equal(h.bank.usedTetri(MND), 0);
});

test("callback retries on non-200 after 2s, 60s, 300s, then gives up", async () => {
  const h = await harness([500, 201, 404, 500]);
  await h.held(5);
  await h.app.callbacksIdle();
  assert.equal(h.calls.length, 4);
  assert.deepEqual(h.waits, [2_000, 60_000, 300_000]);
});

test("callback stops retrying once it gets 200", async () => {
  const h = await harness([503]);
  await h.held(5);
  await h.app.callbacksIdle();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.waits, [2_000]);
});

test("GET /holds lists holds with payId; a legacy capture of a tpay hold calls back, not the relay", async () => {
  const h = await harness();
  const payId = await h.held(8);
  const list = await h.send("/holds");
  assert.equal(list.body.holds[0].payId, payId);
  await h.send(`/holds/${list.body.holds[0].holdId}/capture`, { method: "POST", body: JSON.stringify({ amountTetri: 800 }) });
  await h.app.callbacksIdle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.relayed.length, 0);
});

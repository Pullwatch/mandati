// Adapter against the real simulator app and the real Gateway app, all in process (no sockets, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IntentMandate, generateSigner, signMandate } from "@mandati/shared";
import { createApp as createGateway } from "../../gateway/src/app.ts";
import { openStore } from "../../gateway/src/store.ts";
import type { Outbound } from "../../gateway/src/rails.ts";
import { createApp as createSim } from "../../tbc-sim/src/app.ts";
import { openBank } from "../../tbc-sim/src/bank.ts";
import { createApp } from "../src/app.ts";
import { createGatewayClient } from "../src/gateway.ts";
import { createReconciler, eventsFor, stateOfPayment } from "../src/reconciler.ts";
import { openRegistry } from "../src/registry.ts";
import { createSimRail } from "../src/sim.ts";
import { TBC_BASE_URL, createRealRail } from "../src/tbc.ts";
import { TbcError } from "../src/types.ts";

const NOW = new Date("2026-12-05T09:30:00.000Z");
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../packages/shared/fixtures/${name}`, import.meta.url), "utf8"));
const grocery = fixture("cart.grocery.json");

type Handler = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
const fetchTo = (app: () => Handler) =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    return app().request(String(url), init);
  }) as unknown as typeof fetch;

/** The bank's events never reach the Gateway on their own here: that is what the reconciler must repair. */
async function world(opts: { payThroughTpay?: boolean } = {}) {
  const now = () => NOW;
  const bank = openBank(":memory:", now);
  let adapter: ReturnType<typeof createApp>;
  const sim = createSim({ bank, now, relay: { send: () => {} }, callbacks: { fetch: fetchTo(() => adapter), delaysMs: [], sleep: async () => {} } });
  const simFetch = fetchTo(() => sim);

  // The Gateway places holds with POST /holds on the simulator, as services/gateway/src/rails.ts does.
  const post = async (path: string, body: unknown) => {
    const res = await sim.request(path, { method: "POST", body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const outbound: Outbound = {
    registerCaps: async (a) => void (await post("/caps", { mandateId: a.mandateId, capTetri: a.budgetTetri, expiresAt: a.expiresAt })),
    // These tests are about the adapter reconciler releasing holds, so the Gateway own release cannot reach the bank here.
    listHolds: async () => {
      throw new Error("not under test");
    },
    releaseHold: async () => {},
    revokeVault: async () => ({ state: "revoked" as const, signature: null }),
    pay: async (o) => {
      if (opts.payThroughTpay) {
        const p = await rail.createPreAuth({ orderId: o.id, mandateId: o.mandateId, merchantId: o.merchantId, amountTetri: o.amountTetri, returnUrl: "http://localhost:3000", callbackUrl: "http://localhost:4150/callback" });
        registry.add({ orderId: o.id, payId: p.payId, mandateId: o.mandateId, merchantId: o.merchantId, amountTetri: o.amountTetri });
        await rail.simulateApproval(p.payId);
        return { ok: true, status: "held", railRef: p.payId };
      }
      const r = await post("/holds", { orderId: o.id, mandateId: o.mandateId, merchantId: o.merchantId, amountTetri: o.amountTetri, idempotencyKey: o.id });
      return r.status < 300 ? { ok: true, status: "held", railRef: r.json.holdId } : { ok: false, detail: String(r.status) };
    },
    notifyApprover: async () => {},
  };
  const gateway = createGateway({
    store: openStore(":memory:"),
    outbound,
    now,
    quote: async () => ({ totalTetri: grocery.totalTetri, items: grocery.items }),
  });

  const rail = createSimRail({ baseUrl: "http://localhost:4100", fetch: simFetch, now });
  const registry = openRegistry(":memory:");
  const client = createGatewayClient({ baseUrl: "http://localhost:4000", fetch: fetchTo(() => gateway) });
  const reconciler = createReconciler({ rail, registry, gateway: client, now });
  adapter = createApp({ rail, registry, reconciler, returnUrl: "http://localhost:3000", callbackUrl: "http://localhost:4150/callback" });

  const read = async (res: Response) => ({ status: res.status, body: (await res.json()) as any });
  const gw = async (method: string, path: string, body?: unknown) =>
    read(await gateway.request(path, method === "GET" ? {} : { method, body: JSON.stringify(body ?? {}) }));
  const api = async (method: string, path: string, body?: unknown) =>
    read(
      await adapter.request(
        `http://localhost:4150${path}`,
        method === "GET" ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) },
      ),
    );

  const signed = fixture("mandate.signed.json");
  const mandateId: string = signed.mandate.id;
  assert.equal((await gw("POST", "/mandates", signed)).status, 201);
  /** A real Gateway payment: ALLOW -> order held with a hold_ railRef. */
  const buy = async () => {
    const res = await gw("POST", "/payments/authorize", fixture("payment-request.grocery.json"));
    assert.equal(res.body.decision, "ALLOW");
    return (await gw("GET", `/orders/${res.body.orderId}`)).body;
  };
  const orderStatus = async (id: string) => (await gw("GET", `/orders/${id}`)).body.status;

  return { bank, sim, simFetch, rail, registry, reconciler, adapter, api, gw, post, buy, orderStatus, mandateId };
}

const input = (mandateId: string, amountTetri = 5940, orderId = "ord_adapter000001") => ({ orderId, mandateId, merchantId: "kutaisi-grocery", amountTetri });

test("sim rail: createPreAuth -> approve -> partial complete -> refund, money in tetri", async () => {
  const w = await world();
  const created = await w.rail.createPreAuth({ ...input(w.mandateId), returnUrl: "http://localhost:3000" });
  assert.equal(created.status, "Created");
  assert.equal(created.amountTetri, 5940);
  assert.match(created.approvalUrl!, /approve$/);
  assert.equal((await w.rail.simulateApproval(created.payId)).status, "WaitingConfirm");
  await assert.rejects(w.rail.refund(created.payId, 100), { code: "INVALID_STATE" });
  const done = await w.rail.complete(created.payId, 4010);
  assert.deepEqual([done.status, done.confirmedTetri], ["Succeeded", 4010]);
  assert.equal(w.bank.usedTetri(w.mandateId), 4010);
  await assert.rejects(w.rail.cancel(created.payId), { code: "INVALID_STATE" }, "cancel never refunds by accident");
  const part = await w.rail.refund(created.payId, 10);
  assert.deepEqual([part.status, part.returnedTetri], ["PartialReturned", 10]);
  assert.equal((await w.rail.refund(created.payId, 4000)).status, "Returned");
});

test("sim rail: cancel releases a preAuth; a decline carries the bank's resultCode", async () => {
  const w = await world();
  const a = await w.rail.createPreAuth({ ...input(w.mandateId), returnUrl: "http://localhost:3000" });
  await w.rail.simulateApproval(a.payId);
  assert.equal((await w.rail.cancel(a.payId)).status, "Returned");
  assert.equal(w.bank.usedTetri(w.mandateId), 0);
  const b = await w.rail.createPreAuth({ ...input(w.mandateId, 1096, "ord_adapter000002"), returnUrl: "http://localhost:3000" });
  const declined = await w.rail.simulateApproval(b.payId);
  assert.deepEqual([declined.status, declined.resultCode], ["Failed", "decline_not_sufficient_funds"]);
});

test("adapter API: idempotent per order, complete and refund endpoints, provenance on every answer", async () => {
  const w = await world();
  const first = await w.api("POST", "/payments", input(w.mandateId));
  assert.equal(first.status, 201);
  assert.equal(first.body.provenance.bank, "mock");
  assert.equal((await w.api("POST", "/payments", input(w.mandateId))).body.payId, first.body.payId);
  assert.equal((await w.api("POST", "/payments", input(w.mandateId, 1))).body.error.code, "DUPLICATE_REQUEST");
  const id = first.body.payId;
  assert.equal((await w.api("POST", `/payments/${id}/sim-approve`)).body.status, "WaitingConfirm");
  assert.equal((await w.api("POST", `/payments/${id}/complete`, { amountTetri: 5000 })).body.confirmedTetri, 5000);
  assert.equal((await w.api("POST", `/payments/${id}/refund`, { amountTetri: 5000 })).body.status, "Returned");
  assert.equal((await w.api("GET", `/payments/${id}`)).body.orderId, "ord_adapter000001");
  const missing = await w.api("GET", "/payments/simnope");
  assert.deepEqual([missing.status, missing.body.provenance.mode], [404, "sim"]);
  assert.equal((await w.api("GET", "/health")).body.mode, "mock");
});

test("adapter API: refuses non-JSON posts and non-local hosts, except the callback", async () => {
  const w = await world();
  const form = await w.adapter.request("http://localhost:4150/reconcile", { method: "POST", body: "x" });
  assert.equal(form.status, 415);
  const remote = await w.adapter.request("http://tunnel.example/reconcile", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(remote.status, 403);
  const callback = await w.adapter.request("http://tunnel.example/callback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ PaymentId: "unknown1" }) });
  assert.equal(callback.status, 200);
});

test("callback relay: the sim's {PaymentId} callback makes the adapter GET the payment and update the Gateway", async () => {
  const w = await world({ payThroughTpay: true });
  const order = await w.buy();
  assert.equal(order.status, "held");
  await w.sim.callbacksIdle();
  await w.rail.complete(order.railRef, order.amountTetri);
  await w.sim.callbacksIdle();
  assert.equal(await w.orderStatus(order.id), "captured");
  await w.rail.refund(order.railRef, order.amountTetri);
  await w.sim.callbacksIdle();
  assert.equal(await w.orderStatus(order.id), "refunded");
});

test("callback: answers non-200 when the bank cannot be asked, so it is retried", async () => {
  const w = await world();
  w.registry.add({ ...input(w.mandateId), payId: "simgone" });
  const res = await w.api("POST", "/callback", { PaymentId: "simgone" });
  assert.equal(res.status, 404);
});

test("reconciler: a lost capture is replayed to the Gateway, then nothing more to do", async () => {
  const w = await world();
  const order = await w.buy();
  assert.equal(order.status, "held");
  await w.post(`/holds/${order.railRef}/capture`, { amountTetri: order.amountTetri });
  assert.equal(await w.orderStatus(order.id), "held", "the Gateway was not told");
  const report = (await w.api("POST", "/reconcile")).body;
  assert.deepEqual(report.fixed, [{ orderId: order.id, event: "captured", railRef: order.railRef }]);
  assert.equal(await w.orderStatus(order.id), "captured");
  assert.deepEqual((await w.reconciler.run()).fixed, []);
  await w.post("/refunds", { holdId: order.railRef, amountTetri: order.amountTetri, reason: "returned" });
  await w.reconciler.run();
  assert.equal(await w.orderStatus(order.id), "refunded");
  assert.deepEqual((await w.gw("GET", `/audit/verify?mandateId=${w.mandateId}`)).body, { ok: true });
});

test("reconciler: a hold released at the bank is released in the Gateway", async () => {
  const w = await world();
  const order = await w.buy();
  await w.post(`/holds/${order.railRef}/release`, {});
  await w.reconciler.run();
  assert.equal(await w.orderStatus(order.id), "released");
});

test("reconciler: holds of a revoked mandate are released at the bank and in the Gateway", async () => {
  const w = await world();
  const order = await w.buy();
  const extra = await w.rail.createPreAuth({ ...input(w.mandateId, 1000), returnUrl: "http://localhost:3000" });
  w.registry.add({ ...input(w.mandateId, 1000), payId: extra.payId });
  await w.rail.simulateApproval(extra.payId);
  assert.deepEqual((await w.reconciler.run()).released, [], "active mandate: holds stay");
  await w.gw("POST", `/mandates/${w.mandateId}/revoke`);
  const report = await w.reconciler.run();
  assert.deepEqual(report.released.map((r) => r.ref).sort(), [order.railRef, extra.payId].sort());
  assert.equal(w.bank.usedTetri(w.mandateId), 0);
  assert.equal(await w.orderStatus(order.id), "released");
  assert.deepEqual(report.errors, []);
});

test("reconciler: orphan holds are reported, not touched; an unreachable bank changes nothing", async () => {
  const w = await world();
  await w.post("/holds", { orderId: "ord_orphan000001", mandateId: w.mandateId, merchantId: "kutaisi-grocery", amountTetri: 100, idempotencyKey: "orphan-000001" });
  const report = await w.reconciler.run();
  assert.equal(report.mismatches[0]!.detail, "open at the bank, no gateway order");
  assert.equal(w.bank.usedTetri(w.mandateId), 100);

  const order = await w.buy();
  const down = createSimRail({ baseUrl: "http://localhost:4100", fetch: (async () => { throw new Error("down"); }) as unknown as typeof fetch });
  const blind = createReconciler({ rail: down, registry: w.registry, gateway: createGatewayClient({ baseUrl: "http://localhost:4000", fetch: w.simFetch }) });
  const result = await blind.run();
  assert.equal(result.errors.length, 1);
  assert.deepEqual(result.fixed, []);
  assert.equal(await w.orderStatus(order.id), "held");
});

test("state mapping: only transitions the Gateway allows", () => {
  const p = { payId: "x", amountTetri: 100, confirmedTetri: 0, returnedTetri: 0 };
  assert.equal(stateOfPayment({ ...p, status: "Returned" }).state, "released");
  assert.equal(stateOfPayment({ ...p, status: "Returned", confirmedTetri: 100 }).state, "refunded");
  assert.equal(stateOfPayment({ ...p, status: "Processing" }).state, "pending");
  assert.deepEqual(eventsFor("held", "refunded"), ["captured", "refunded"]);
  assert.deepEqual(eventsFor("authorized", "released"), ["held", "released"]);
  assert.deepEqual(eventsFor("captured", "released"), []);
  assert.deepEqual(eventsFor("held", "pending"), []);
});

const REAL_ENV = { TBC_CLIENT_ID: "cid-SECRET1", TBC_CLIENT_SECRET: "sec-SECRET2", TBC_API_KEY: "key-SECRET3" };

test("tbc rail (fake fetch only; UNTESTED against TBC): shapes, GEL at the boundary, no secrets in errors", async () => {
  assert.throws(() => createRealRail({}), /TBC_CLIENT_ID, TBC_CLIENT_SECRET, TBC_API_KEY/);
  const seen: { url: string; init: RequestInit }[] = [];
  let refuse = false;
  const rail = createRealRail(REAL_ENV, {
    fetch: (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      if (url.endsWith("/access-token")) return Response.json({ access_token: "tok-SECRET4", expires_in: "86400" });
      if (refuse) return Response.json({ code: `bad key ${REAL_ENV.TBC_API_KEY}`, resultCode: "decline_general" }, { status: 400 });
      if (init.method === "POST") return Response.json({ payId: "abc123" });
      return Response.json({ payId: "abc123", status: "Created", amount: 59.4, links: [{ uri: "https://pay.example/x", method: "REDIRECT", rel: "approval_url" }] });
    }) as unknown as typeof fetch,
  });
  const p = await rail.createPreAuth({ ...input("mnd_0123456789abcdef"), returnUrl: "https://shop.example/back" });
  assert.deepEqual([p.amountTetri, p.status, p.approvalUrl], [5940, "Created", "https://pay.example/x"]);
  assert.ok(seen.every((s) => s.url.startsWith(`${TBC_BASE_URL}/v1/tpay/`) && s.init.redirect === "error"));
  assert.equal(String(seen[0]!.init.body), "client_id=cid-SECRET1&client_secret=sec-SECRET2");
  const create = seen[1]!;
  assert.equal((create.init.headers as Record<string, string>).apikey, REAL_ENV.TBC_API_KEY);
  const sent = JSON.parse(String(create.init.body));
  assert.deepEqual([sent.amount, sent.preAuth, sent.extra], [{ currency: "GEL", total: 59.4 }, true, "mnd_0123456789abcdef"]);
  assert.equal(seen.filter((s) => s.url.endsWith("/access-token")).length, 1, "token is cached");

  refuse = true;
  const error = await rail.status("abc123").then(() => null, (e: TbcError) => e);
  assert.ok(error instanceof TbcError);
  assert.equal(error.resultCode, "decline_general");
  assert.doesNotMatch(`${error.message} ${error.code} ${error.stack} ${JSON.stringify(error)}`, /SECRET/);
});

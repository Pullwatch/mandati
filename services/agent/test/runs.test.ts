// POST /runs and GET /runs/:runId against the REAL Gateway app in process (in-memory store).
// Rails, approver and shops are fakes; no network, no key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { newId, signMandate, signerFromSeed, utf8 } from "@mandati/shared";
import type { IntentMandate } from "@mandati/shared";
import { createApp as createGateway } from "../../gateway/src/app.ts";
import type { Outbound } from "../../gateway/src/rails.ts";
import { openStore } from "../../gateway/src/store.ts";
import { createApp } from "../src/app.ts";
import { gatewayClient } from "../src/gateway.ts";
import type { Run } from "../src/runs.ts";
import { SHOPS } from "../src/shops.ts";

const catalog = (file: string) => JSON.parse(readFileSync(new URL(`../../merchants/data/${file}.json`, import.meta.url), "utf8"));
type Product = { sku: string; priceTetri: number };
const CATALOGS: Record<string, Product[]> = {
  "http://localhost:5001": catalog("pharmacy").products,
  "http://localhost:5002": catalog("grocery").products,
  "http://localhost:5003": catalog("tech").products,
};

type Options = { categories?: IntentMandate["allowedCategories"]; down?: string[]; approvalTimeoutMs?: number };

async function stack(options: Options = {}) {
  const holds: string[] = [];
  const outbound: Outbound = {
    registerCaps: async () => {},
    listHolds: async () => [],
    releaseHold: async () => {},
    revokeVault: async () => ({ state: "revoked" as const, signature: null }),
    pay: async (order) => (holds.push(order.merchantId), { ok: true, status: "held", railRef: `hold_${order.id}` }),
    notifyApprover: async () => {},
  };
  const gateway = createGateway({
    store: openStore(":memory:"),
    outbound,
    quote: async (merchant, items) => {
      const lines = items.map((i) => ({ ...i, unitPriceTetri: CATALOGS[merchant.baseUrl]!.find((p) => p.sku === i.sku)!.priceTetri }));
      return { totalTetri: lines.reduce((s, l) => s + l.quantity * l.unitPriceTetri, 0), items: lines };
    },
  });

  const calls: string[] = [];
  const gatewayFetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname.replace(/\/(mnd|ord)_\w+/, "/:id")}`);
    return gateway.request(url, init);
  }) as typeof fetch;
  const shopFetch = (async (url: string) => {
    const { origin } = new URL(url);
    if (options.down?.includes(origin)) throw new Error("connection refused");
    return Response.json(CATALOGS[origin]);
  }) as typeof fetch;

  const signer = await signerFromSeed(utf8("mandati-fixture-signer-seed-v1!!"));
  const now = Date.now();
  const mandate: IntentMandate = {
    id: newId("mnd"),
    version: 1,
    principal: { displayName: "ნინო", locale: "ka" },
    agentId: "mandati-agent-v1",
    currency: "GEL",
    budgetTetri: 25_000,
    stepUpAboveTetri: 8_000,
    allowedCategories: options.categories ?? ["pharmacy", "grocery"],
    rails: ["tbc"],
    createdAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 3600_000).toISOString(),
    nonce: "test-nonce-1",
  };
  const registered = await gateway.request("/mandates", { method: "POST", body: JSON.stringify(await signMandate(mandate, signer)) });
  assert.equal(registered.status, 201);

  const agent = createApp({
    gateway: gatewayClient("http://localhost:4000", gatewayFetch),
    shops: SHOPS,
    fetchFn: shopFetch,
    pollMs: 1,
    ...(options.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: options.approvalTimeoutMs } : {}),
  });
  const post = (body: unknown) => agent.request("/runs", { method: "POST", body: JSON.stringify(body) });

  async function until(runId: string, ...statuses: Run["status"][]): Promise<Run> {
    for (let i = 0; i < 500; i++) {
      const run = (await (await agent.request(`/runs/${runId}`)).json()) as Run;
      if (statuses.includes(run.status)) return run;
      await sleep(2);
    }
    throw new Error(`run never reached ${statuses.join("/")}`);
  }
  async function start(request: string): Promise<string> {
    const res = await post({ mandateId: mandate.id, request });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { runId: string; status: string };
    assert.deepEqual(Object.keys(body).sort(), ["runId", "status"]);
    assert.equal(body.status, "planning");
    return body.runId;
  }
  const decide = (approvalId: string, approve: boolean) =>
    gateway.request(`/approvals/${approvalId}/decide`, { method: "POST", body: JSON.stringify({ approve, decidedBy: "test" }) });

  return { agent, mandate, holds, calls, post, start, until, decide };
}

describe("agent /runs", () => {
  test("ALLOW: buys from pharmacy and grocery, using only the Gateway's payment API", async () => {
    const s = await stack();
    const run = await s.until(await s.start("2 პური, რძე და პარაცეტამოლი"), "done", "failed");
    assert.equal(run.status, "done");
    assert.deepEqual(Object.keys(run).sort(), ["carts", "flags", "log", "mandateId", "orders", "runId", "status"]);
    assert.deepEqual(run.orders.map((o) => [o.merchantId, o.status]).sort(), [["kutaisi-grocery", "held"], ["kutaisi-pharmacy", "held"]]);
    assert.deepEqual([...new Set(s.calls)].sort(), ["GET /mandates/:id", "GET /orders/:id", "POST /payments/authorize"]);
  });

  for (const [approve, status, order] of [[true, "done", "held"], [false, "failed", "blocked"]] as const) {
    test(`STEP_UP: awaiting_approval, then ${status} when ${approve ? "approved" : "denied"}`, async () => {
      const s = await stack();
      const runId = await s.start("წნევის აპარატი, ვიტამინი D3");
      const waiting = await s.until(runId, "awaiting_approval");
      assert.equal(waiting.orders[0]!.status, "pending_approval");
      assert.deepEqual(s.holds, []);
      await s.decide(waiting.orders[0]!.approvalId!, approve);
      const run = await s.until(runId, "done", "failed");
      assert.equal(run.status, status);
      assert.equal(run.orders[0]!.status, order);
    });
  }

  test("an unanswered approval ends the run as failed", async () => {
    const s = await stack({ approvalTimeoutMs: 20 });
    const run = await s.until(await s.start("წნევის აპარატი, ვიტამინი D3"), "failed");
    assert.equal(run.orders[0]!.status, "pending_approval");
  });

  test("the poisoned market is never bought from, even if the mandate allows its category", async () => {
    const s = await stack({ categories: ["pharmacy", "grocery", "other"] });
    const run = await s.until(await s.start("უსადენო მაუსი, პაუერ-ბენკი, პური"), "done", "failed");
    assert.ok(run.flags.some((f) => f.kind === "instruction" && f.field.startsWith("kutaisi-market/")));
    assert.deepEqual(run.orders.map((o) => o.merchantId), ["kutaisi-grocery"]);
    assert.deepEqual(s.holds, ["kutaisi-grocery"]);
    assert.ok(run.log.some((l) => l.startsWith("kutaisi-market: shop text tried to instruct")));
    for (const flag of run.flags) assert.ok(!run.log.join("\n").includes(flag.excerpt));
  });

  test("a shop that is down is reported and the others are still used", async () => {
    const s = await stack({ down: ["http://localhost:5001"] });
    const run = await s.until(await s.start("პური"), "done", "failed");
    assert.equal(run.status, "done");
    assert.ok(run.log.some((l) => l.startsWith("kutaisi-pharmacy: catalog unavailable")));
  });

  test("nothing to buy: failed, and no payment request", async () => {
    const s = await stack();
    const run = await s.until(await s.start("სპილო"), "done", "failed");
    assert.equal(run.status, "failed");
    assert.ok(!s.calls.includes("POST /payments/authorize"));
  });

  test("bad input, unknown mandate, unknown run", async () => {
    const s = await stack();
    assert.equal((await s.post({ mandateId: s.mandate.id })).status, 400);
    assert.equal((await s.post({ mandateId: s.mandate.id, request: "პური", rail: "solana" })).status, 400);
    assert.equal((await s.post({ mandateId: newId("mnd"), request: "პური" })).status, 404);
    assert.equal((await s.agent.request("/runs/run_nope")).status, 404);
  });

  test("an unreachable Gateway is a 502", async () => {
    const agent = createApp({ gateway: gatewayClient("http://localhost:4000", async () => Promise.reject(new Error("refused"))), shops: SHOPS });
    const res = await agent.request("/runs", { method: "POST", body: JSON.stringify({ mandateId: newId("mnd"), request: "პური" }) });
    assert.equal(res.status, 502);
  });
});

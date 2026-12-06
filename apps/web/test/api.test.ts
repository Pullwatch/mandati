// Tests for the web API client, proxy allow-list, mandate draft/signing and mock mode.
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifySignedMandate } from "@mandati/shared";
import { ServiceError, createClient } from "../lib/api.ts";
import type { FailureKind } from "../lib/api.ts";
import { isAllowed } from "../lib/proxy.ts";
import { DEFAULT_DRAFT, draftProblems, signDraft } from "../lib/mandate.ts";
import { MOCK_PLANNING_MS, createMockRun, mockRunStatus, mockVerifyAudit } from "../lib/mock.ts";

const T0 = new Date("2026-12-05T09:00:00.000Z");

type Captured = { url: string; init?: RequestInit };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Captured[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function expectServiceError(
  promise: Promise<unknown>,
  expected: { kind: FailureKind; code: string; status: number; service?: string },
): Promise<void> {
  return assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof ServiceError, "expected a ServiceError");
    assert.equal(err.kind, expected.kind);
    assert.equal(err.code, expected.code);
    assert.equal(err.status, expected.status);
    if (expected.service !== undefined) assert.equal(err.service, expected.service);
    return true;
  }) as Promise<void>;
}

test("createClient parses a good response and calls the proxy path", async () => {
  const { fn, calls } = fakeFetch(() => jsonResponse({ ok: true, service: "gateway", mode: "live" }));
  const client = createClient({ fetch: fn });

  const health = await client.health("gateway");

  assert.deepEqual(health, { ok: true, service: "gateway", mode: "live" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "/api/gateway/health");
  assert.equal(calls[0]!.init?.method, undefined, "GET sends no method");
  assert.equal(calls[0]!.init?.cache, "no-store");
});

test("createClient maps a thrown fetch to a down ServiceError", async () => {
  const { fn } = fakeFetch(() => {
    throw new TypeError("connect ECONNREFUSED");
  });
  const client = createClient({ fetch: fn });

  await expectServiceError(client.health("gateway"), {
    kind: "down",
    code: "SERVICE_DOWN",
    status: 0,
    service: "gateway",
  });
});

test("createClient maps a 502 SERVICE_DOWN body to a down ServiceError", async () => {
  const { fn } = fakeFetch(() => jsonResponse({ error: { code: "SERVICE_DOWN", message: "x" } }, 502));
  const client = createClient({ fetch: fn });

  await assert.rejects(client.health("agent"), (err: unknown) => {
    assert.ok(err instanceof ServiceError);
    assert.equal(err.kind, "down");
    assert.equal(err.code, "SERVICE_DOWN");
    assert.equal(err.message, "x");
    assert.equal(err.status, 502);
    assert.equal(err.service, "agent");
    return true;
  });
});

test("createClient maps a 403 ApiError to an api ServiceError with its code", async () => {
  const { fn } = fakeFetch(() =>
    jsonResponse({ error: { code: "MANDATE_SIGNATURE_INVALID", message: "bad signature" } }, 403),
  );
  const client = createClient({ fetch: fn });

  await expectServiceError(client.health("gateway"), {
    kind: "api",
    code: "MANDATE_SIGNATURE_INVALID",
    status: 403,
  });
});

test("createClient maps an unexpected body to a shape ServiceError", async () => {
  const { fn } = fakeFetch(() => jsonResponse({ nope: true }));
  const client = createClient({ fetch: fn });

  await expectServiceError(client.health("gateway"), {
    kind: "shape",
    code: "BAD_RESPONSE",
    status: 200,
  });
});

test("createClient POSTs JSON with the content-type header", async () => {
  const signed = await signDraft(DEFAULT_DRAFT, T0);
  const { fn, calls } = fakeFetch(() =>
    jsonResponse({ mandateId: signed.mandate.id, mandateHash: "a".repeat(64), status: "active" }, 201),
  );
  const client = createClient({ fetch: fn });

  const registered = await client.registerMandate(signed);

  assert.equal(registered.mandateId, signed.mandate.id);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call!.url, "/api/gateway/mandates");
  assert.equal(call!.init?.method, "POST");
  assert.equal(new Headers(call!.init?.headers).get("content-type"), "application/json");
  assert.equal(call!.init?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(call!.init?.body)), JSON.parse(JSON.stringify(signed)));
});

test("isAllowed refuses payments, approvals/decide, rail events and traversal", () => {
  assert.equal(isAllowed("gateway", "GET", "health"), true);
  assert.equal(isAllowed("gateway", "POST", "mandates"), true);
  assert.equal(isAllowed("gateway", "GET", "orders/ord_12345678"), true);

  assert.equal(isAllowed("gateway", "POST", "payments/authorize"), false);
  assert.equal(isAllowed("gateway", "POST", "approvals/x/decide"), false);
  assert.equal(isAllowed("gateway", "POST", "rail-events"), false);
  assert.equal(isAllowed("gateway", "GET", "../x"), false);
  assert.equal(isAllowed("gateway", "GET", "orders/../x"), false);
});

test("signDraft produces a verifiable mandate with tetri amounts", async () => {
  const signed = await signDraft(DEFAULT_DRAFT, T0);

  assert.equal(await verifySignedMandate(signed), true);
  assert.equal(signed.mandate.budgetTetri, 25000);
  assert.equal(signed.mandate.stepUpAboveTetri, 8000);
  assert.ok(Number.isSafeInteger(signed.mandate.budgetTetri));
  assert.ok(Number.isSafeInteger(signed.mandate.stepUpAboveTetri));

  const fractional = await signDraft({ ...DEFAULT_DRAFT, budgetGel: "12.5", stepUpGel: "3.40" }, T0);
  assert.equal(await verifySignedMandate(fractional), true);
  assert.equal(fractional.mandate.budgetTetri, 1250);
  assert.equal(fractional.mandate.stepUpAboveTetri, 340);
});

test("draftProblems flags stepUpOverBudget", () => {
  assert.deepEqual(draftProblems(DEFAULT_DRAFT), []);

  const problems = draftProblems({ ...DEFAULT_DRAFT, budgetGel: "50", stepUpGel: "80" });
  assert.ok(problems.includes("stepUpOverBudget"), `got ${problems.join(", ")}`);
});

test("mock run goes planning -> awaiting_approval -> done after approval", async () => {
  const signed = await signDraft(DEFAULT_DRAFT, T0);
  const run = createMockRun(signed, T0);

  const planning = mockRunStatus(signed, run, null, T0);
  assert.equal(planning.status, "planning");
  assert.deepEqual(planning.carts, []);

  const later = new Date(T0.getTime() + MOCK_PLANNING_MS);
  const waiting = mockRunStatus(signed, run, null, later);
  assert.equal(waiting.status, "awaiting_approval");
  assert.ok(waiting.orders.some((o) => o.status === "pending_approval"));

  run.approval = "approved";
  const done = mockRunStatus(signed, run, null, later);
  assert.equal(done.status, "done");
  assert.ok(done.orders.every((o) => o.status !== "pending_approval"));
});

test("mockVerifyAudit returns ok", async () => {
  const signed = await signDraft(DEFAULT_DRAFT, T0);
  const run = createMockRun(signed, T0);

  assert.deepEqual(await mockVerifyAudit(signed, [run], null), { ok: true });
  assert.deepEqual(await mockVerifyAudit(signed, [], null), { ok: true });
});

test("shops expose only their read-only catalog; no shop quote, no write, no other path", () => {
  for (const shop of ["shop-pharmacy", "shop-grocery", "shop-market"]) {
    assert.equal(isAllowed(shop, "GET", "catalog"), true);
    assert.equal(isAllowed(shop, "POST", "catalog"), false);
    assert.equal(isAllowed(shop, "POST", "quote"), false);
    assert.equal(isAllowed(shop, "GET", "products/phr-bp-monitor"), false);
    assert.equal(isAllowed(shop, "GET", "../health"), false);
  }
  assert.equal(isAllowed("shop-other", "GET", "catalog"), false);
  assert.equal(isAllowed("gateway", "GET", "catalog"), false);
});

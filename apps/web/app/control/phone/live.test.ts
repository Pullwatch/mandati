// Gateway data for the phone, with mocked HTTP responses (no services needed).
// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "../../../lib/api.ts";
import { loadPayments, loadWallet, maskId, merchantName, toPaymentRows } from "./live.ts";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "packages", "shared", "fixtures");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(fixtures, name), "utf8"));
const signed = fixture("mandate.signed.json");
const heldOrder = fixture("order.held.json");
const MND = signed.mandate.id as string;

const mandateView = { signed, status: "active", spentTetri: 5_940, heldTetri: 9_430, remainingBudgetTetri: 9_630 };

type Reply = { status?: number; body?: unknown; throws?: boolean };
function mockClient(routes: Record<string, Reply>) {
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (!r || r.throws) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { client: createClient({ fetch, base: "/api" }), calls };
}

test("wallet: GET /mandates/:id through the proxy, mapped for the card", async () => {
  const { client, calls } = mockClient({ [`/api/gateway/mandates/${MND}`]: { body: mandateView } });
  const load = await loadWallet(client, MND);
  assert.deepEqual(calls, [`/api/gateway/mandates/${MND}`]);
  assert.equal(load.state, "ok");
  if (load.state !== "ok") return;
  assert.equal(load.data.owner, signed.mandate.principal.displayName);
  assert.equal(load.data.budgetTetri, 25_000);
  assert.equal(load.data.remainingTetri, 9_630);
  assert.equal(load.data.heldTetri, 9_430);
  assert.equal(load.data.stepUpTetri, 8_000);
  assert.equal(load.data.statusLabel, "Active");
  assert.deepEqual(load.data.rails, ["tbc", "solana"]);
});

test("wallet: unknown mandate (404) -> readable error", async () => {
  const { client } = mockClient({ [`/api/gateway/mandates/${MND}`]: { status: 404, body: { error: { code: "MANDATE_NOT_FOUND", message: "no" } } } });
  assert.deepEqual(await loadWallet(client, MND), { state: "error", message: "This mandate is not known to the Gateway.", notFound: true });
});

test("wallet: Gateway down (proxy 502 or no answer) -> not reachable", async () => {
  const proxy502 = mockClient({ [`/api/gateway/mandates/${MND}`]: { status: 502, body: { error: { code: "SERVICE_DOWN", message: "gateway is not reachable" } } } });
  assert.deepEqual(await loadWallet(proxy502.client, MND), { state: "error", message: "The Gateway is not reachable." });
  const noAnswer = mockClient({});
  assert.deepEqual(await loadWallet(noAnswer.client, MND), { state: "error", message: "The Gateway is not reachable." });
});

test("wallet: wrong shape is refused, not shown", async () => {
  const { client } = mockClient({ [`/api/gateway/mandates/${MND}`]: { body: { ...mandateView, remainingBudgetTetri: 96.3 } } });
  assert.deepEqual(await loadWallet(client, MND), { state: "error", message: "The Gateway sent an unexpected response." });
});

test("payments: GET /orders?mandateId= -> rows newest first with merchant, amount, state, rail chip", async () => {
  const later = { ...heldOrder, id: "ord_solanademo0002", rail: "solana", status: "captured", amountTetri: 1_190, createdAt: "2026-12-05T10:00:00.000Z" };
  const blocked = { ...heldOrder, id: "ord_blockeddemo003", merchantId: "kutaisi-market", status: "blocked", decision: "BLOCK", amountTetri: 24_000, createdAt: "2026-12-05T09:00:00.000Z" };
  const { client, calls } = mockClient({ [`/api/gateway/orders?mandateId=${MND}`]: { body: [blocked, heldOrder, later] } });
  const load = await loadPayments(client, MND);
  assert.deepEqual(calls, [`/api/gateway/orders?mandateId=${MND}`]);
  assert.equal(load.state, "ok");
  if (load.state !== "ok") return;
  assert.deepEqual(
    load.data.map((r) => [r.merchant, r.amount, r.statusLabel, r.railLabel]),
    [
      ["Kutaisi grocery", "11.90 ₾", "Paid", "Solana"],
      ["Kutaisi grocery", "59.40 ₾", "On hold", "Bank"],
      ["Kutaisi market", "240.00 ₾", "Blocked", "Bank"],
    ],
  );
  assert.equal(load.data[2].tone, "bad");
  assert.equal(load.data[0].label, "Kutaisi grocery, 11.90 ₾, Paid, Solana");
});

test("payments: empty list is ok, errors are readable", async () => {
  const empty = mockClient({ [`/api/gateway/orders?mandateId=${MND}`]: { body: [] } });
  assert.deepEqual(await loadPayments(empty.client, MND), { state: "ok", data: [] });
  const refused = mockClient({ [`/api/gateway/orders?mandateId=${MND}`]: { status: 400, body: { error: { code: "INVALID_INPUT", message: "x" } } } });
  assert.deepEqual(await loadPayments(refused.client, MND), { state: "error", message: "The Gateway refused the request (INVALID_INPUT)." });
  const bad = mockClient({ [`/api/gateway/orders?mandateId=${MND}`]: { body: [{ ...heldOrder, amountTetri: -5 }] } });
  assert.deepEqual(await loadPayments(bad.client, MND), { state: "error", message: "The Gateway sent an unexpected response." });
});

test("every order status has a label", () => {
  for (const status of ["pending_approval", "authorized", "held", "captured", "released", "refunded", "blocked", "failed"] as const) {
    const [row] = toPaymentRows([{ ...heldOrder, status }]);
    assert.ok(row.statusLabel.length > 0, status);
  }
});

test("formatting helpers", () => {
  assert.equal(merchantName("kutaisi-pharmacy"), "Kutaisi pharmacy");
  assert.equal(maskId("mnd_eq9mags4kh9bf9gsghdn"), "•••• ghdn");
});

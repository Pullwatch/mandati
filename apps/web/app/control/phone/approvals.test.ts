// Approvals (read-only) with mocked Gateway responses, and the swipe rule.
// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "../../../lib/api.ts";
import { isAllowed } from "../../../lib/proxy.ts";
import { loadApprovals, newlyDecided, resultText, sortApprovals, toApprovalItem } from "./approvals.ts";
import type { ApprovalItem } from "./approvals.ts";
import { axisOf, swipeOutcome } from "./swipe.ts";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "packages", "shared", "fixtures");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(fixtures, name), "utf8"));
const approval = fixture("approval.pending.json");
const heldOrder = fixture("order.held.json");
const MND = approval.mandateId as string;

const pendingOrder = { ...heldOrder, id: approval.orderId, merchantId: "kutaisi-pharmacy", amountTetri: 9_430, status: "pending_approval", decision: "STEP_UP", approvalId: approval.id };
delete (pendingOrder as Record<string, unknown>).railRef;

function mockClient(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; method: string }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    const r = routes[url];
    if (!r) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { client: createClient({ fetch }), calls };
}

test("deciding stays out of the web app: the proxy refuses decide, the phone only reads", async () => {
  assert.equal(isAllowed("gateway", "POST", `approvals/${approval.id}/decide`), false);
  assert.equal(isAllowed("gateway", "GET", `approvals/${approval.id}`), true);
  const { client, calls } = mockClient({
    [`/api/gateway/orders?mandateId=${MND}`]: { body: [heldOrder, pendingOrder] },
    [`/api/gateway/approvals/${approval.id}`]: { body: approval },
  });
  await loadApprovals(client, MND);
  assert.ok(calls.every((c) => c.method === "GET"), JSON.stringify(calls));
});

test("pending approvals come from orders with an approvalId, then GET /approvals/:id", async () => {
  const { client, calls } = mockClient({
    [`/api/gateway/orders?mandateId=${MND}`]: { body: [heldOrder, pendingOrder] },
    [`/api/gateway/approvals/${approval.id}`]: { body: approval },
  });
  const load = await loadApprovals(client, MND);
  assert.deepEqual(calls.map((c) => c.url), [`/api/gateway/orders?mandateId=${MND}`, `/api/gateway/approvals/${approval.id}`]);
  assert.equal(load.state, "ok");
  if (load.state !== "ok") return;
  assert.equal(load.data.length, 1);
  const [item] = load.data;
  assert.equal(item.merchant, "Kutaisi pharmacy");
  assert.equal(item.amount, "94.30 ₾");
  assert.deepEqual(item.reasons, ["Above your approval limit"]);
  assert.equal(item.status, "pending");
  assert.equal(item.result, null);
  assert.equal(item.label, "Kutaisi pharmacy, 94.30 ₾, waiting for your approval");
});

test("no orders needing approval -> empty list, no approval calls", async () => {
  const { client, calls } = mockClient({ [`/api/gateway/orders?mandateId=${MND}`]: { body: [heldOrder] } });
  assert.deepEqual(await loadApprovals(client, MND), { state: "ok", data: [] });
  assert.equal(calls.length, 1);
});

test("errors: unknown approval (404), Gateway down, bad shape", async () => {
  const notFound = mockClient({
    [`/api/gateway/orders?mandateId=${MND}`]: { body: [pendingOrder] },
    [`/api/gateway/approvals/${approval.id}`]: { status: 404, body: { error: { code: "APPROVAL_NOT_FOUND", message: "unknown approval" } } },
  });
  assert.deepEqual(await loadApprovals(notFound.client, MND), { state: "error", message: "An approval was not found on the Gateway." });
  const down = mockClient({});
  assert.deepEqual(await loadApprovals(down.client, MND), { state: "error", message: "The Gateway is not reachable." });
  const bad = mockClient({
    [`/api/gateway/orders?mandateId=${MND}`]: { body: [pendingOrder] },
    [`/api/gateway/approvals/${approval.id}`]: { body: { ...approval, channel: "sms" } },
  });
  assert.deepEqual(await loadApprovals(bad.client, MND), { state: "error", message: "The Gateway sent an unexpected response." });
});

test("result after the decision, from approval + order", () => {
  const at = "2026-12-05T09:25:00.000Z";
  const approved = { ...approval, status: "approved", decidedAt: at, decidedBy: "telegram:1" };
  assert.equal(resultText(approval, pendingOrder), null);
  assert.equal(resultText(approved, { ...pendingOrder, status: "held" }), "Approved · payment on hold");
  assert.equal(resultText(approved, { ...pendingOrder, status: "captured" }), "Approved · paid");
  assert.equal(resultText(approved, { ...pendingOrder, status: "blocked" }), "Approved, but the rules blocked it");
  assert.equal(resultText({ ...approval, status: "denied", decidedAt: at }, { ...pendingOrder, status: "blocked" }), "Denied · payment blocked");
  assert.equal(resultText({ ...approval, status: "expired" }, { ...pendingOrder, status: "blocked" }), "Expired · payment blocked");
});

test("unknown reason codes fall back to the Gateway's message", () => {
  const item = toApprovalItem({ ...approval, reasons: [{ code: "CART_INVALID", ruleId: "R-CART", message: "cart total mismatch" }] }, undefined);
  assert.deepEqual(item.reasons, ["cart total mismatch"]);
});

const item = (id: string, status: ApprovalItem["status"], createdAt: string, decidedAt: string | null = null): ApprovalItem => ({
  id, orderId: "ord_x", merchant: "M", amount: "1.00 ₾", reasons: [], status, createdAt, expiresAt: createdAt, decidedAt, result: status === "pending" ? null : "r", label: id,
});

test("order: pending oldest first, then decided newest first", () => {
  const sorted = sortApprovals([
    item("apr_d1", "approved", "2026-12-05T09:00:00Z", "2026-12-05T09:05:00Z"),
    item("apr_p2", "pending", "2026-12-05T09:10:00Z"),
    item("apr_d2", "denied", "2026-12-05T09:01:00Z", "2026-12-05T09:20:00Z"),
    item("apr_p1", "pending", "2026-12-05T09:02:00Z"),
  ]);
  assert.deepEqual(sorted.map((i) => i.id), ["apr_p1", "apr_p2", "apr_d2", "apr_d1"]);
});

test("result banner: only approvals that were pending and are now decided", () => {
  const before = [item("apr_a", "pending", "2026-12-05T09:00:00Z"), item("apr_b", "pending", "2026-12-05T09:00:00Z"), item("apr_c", "denied", "2026-12-05T09:00:00Z")];
  const after = [item("apr_a", "approved", "2026-12-05T09:00:00Z"), item("apr_b", "pending", "2026-12-05T09:00:00Z"), item("apr_c", "denied", "2026-12-05T09:00:00Z"), item("apr_new", "approved", "2026-12-05T09:00:00Z")];
  assert.deepEqual(newlyDecided(before, after).map((i) => i.id), ["apr_a"]);
  assert.deepEqual(newlyDecided([], after), []);
});

test("swipe: far or fast dismisses, short or slow snaps back; vertical drags scroll", () => {
  assert.equal(swipeOutcome({ dx: -130, dy: 0, ms: 600, width: 340 }), "dismiss");
  assert.equal(swipeOutcome({ dx: 130, dy: 0, ms: 600, width: 340 }), "dismiss");
  assert.equal(swipeOutcome({ dx: -60, dy: 0, ms: 600, width: 340 }), "snap");
  assert.equal(swipeOutcome({ dx: -60, dy: 0, ms: 80, width: 340 }), "dismiss");
  assert.equal(swipeOutcome({ dx: -20, dy: 0, ms: 10, width: 340 }), "snap");
  assert.equal(swipeOutcome({ dx: -300, dy: 0, ms: 100, width: 0 }), "snap");
  assert.equal(axisOf(4, 3), null);
  assert.equal(axisOf(30, 5), "x");
  assert.equal(axisOf(5, 30), "scroll");
});

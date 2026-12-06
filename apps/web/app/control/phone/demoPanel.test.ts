// Demo panel: live service status through the proxy; everything else stays Under development.
// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../../../lib/api.ts";
import { isAllowed } from "../../../lib/proxy.ts";
import { HEALTH_SERVICES, UNDER_DEVELOPMENT, loadHealth } from "./demoPanel.ts";

function mocks(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (!r) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { client: createClient({ fetch }), calls };
}

test("health: each service via GET /api/<service>/health; down ones say not reachable", async () => {
  const { client, calls } = mocks({
    "/api/gateway/health": { body: { ok: true, service: "gateway", mode: "real" } },
    "/api/agent/health": { status: 502, body: { error: { code: "SERVICE_DOWN", message: "agent is not reachable" } } },
    "/api/tbc/health": { body: { ok: true, service: "tbc-sim", mode: "mock" } },
    "/api/solana/health": { body: { ok: true, service: "solana-adapter", mode: "unconfigured" } },
  });
  const load = await loadHealth(client);
  assert.deepEqual(calls.sort(), ["/api/agent/health", "/api/gateway/health", "/api/solana/health", "/api/tbc/health"]);
  assert.equal(load.state, "ok");
  if (load.state !== "ok") return;
  assert.deepEqual(load.data.map((r) => r.label), [
    "Gateway: up, Real",
    "Shopping agent: not reachable",
    "Bank simulator: up, Mock",
    "Solana adapter: up, Not configured",
  ]);
});

test("everything down still renders a list, never throws", async () => {
  const load = await loadHealth(mocks({}).client);
  assert.equal(load.state === "ok" && load.data.every((r) => !r.up), true);
});

test("only health is wired; the demo actions have no endpoint the web app may call", () => {
  for (const { id } of HEALTH_SERVICES) assert.equal(isAllowed(id, "GET", "health"), true, id);
  // The bypass demo would need these; the proxy refuses them on purpose.
  assert.equal(isAllowed("tbc", "POST", "holds"), false);
  assert.equal(isAllowed("solana", "POST", "payments"), false);
  assert.deepEqual(UNDER_DEVELOPMENT.map((s) => s.id), ["gateway", "shops", "faults", "bypass"]);
  for (const s of UNDER_DEVELOPMENT) for (const it of s.items) assert.ok(it.title && it.note, it.id);
});

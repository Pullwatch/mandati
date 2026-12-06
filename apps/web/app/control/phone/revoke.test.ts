// Revoke with mocked Gateway and solana-adapter responses.
// Run: node --test "app/control/phone/*.test.ts" (from apps/web).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "../../../lib/api.ts";
import { isAllowed } from "../../../lib/proxy.ts";
import { revokeMandate, vaultLine } from "./revoke.ts";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "packages", "shared", "fixtures");
const heldOrder = JSON.parse(readFileSync(path.join(fixtures, "order.held.json"), "utf8"));
const MND = heldOrder.mandateId as string;
const pending = { ...heldOrder, id: "ord_pendingdemo0002", status: "pending_approval", decision: "STEP_UP", approvalId: "apr_pendingdemo0002" };
delete (pending as Record<string, unknown>).railRef;
const solana = { ...heldOrder, id: "ord_solanademo0003", rail: "solana", status: "captured" };
const vault = (revoked: boolean) => ({ vault: "66tNpWGDCEkEHondhtknbWF7UKhHfx9oQA8z9zbYYnXa", budgetTetri: 25_000, spentTetri: 5_940, expiresAt: "2026-12-12T09:00:00.000Z", revoked });

type Reply = { status?: number; body: unknown };
function mocks(routes: Record<string, Reply>) {
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}${init?.body ? ` ${init.body}` : ""}`);
    const r = routes[`${init?.method ?? "GET"} ${url}`];
    if (!r) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { client: createClient({ fetch }), fetch, calls };
}

const ok = (over: Record<string, Reply> = {}) => ({
  [`POST /api/gateway/mandates/${MND}/revoke`]: { body: { mandateId: MND, status: "revoked" } },
  [`GET /api/gateway/orders?mandateId=${MND}`]: { body: [heldOrder, pending, solana] },
  [`GET /api/solana/vaults/${MND}`]: { body: vault(true) },
  ...over,
});

test("the proxy allows exactly this write: POST /mandates/:id/revoke", () => {
  assert.equal(isAllowed("gateway", "POST", `mandates/${MND}/revoke`), true);
  assert.equal(isAllowed("solana", "POST", `vaults/${MND}/revoke`), false, "the vault is revoked by the Gateway, not the web app");
});

test("revoke: POST with {} body, then reads back the vault and the orders", async () => {
  const m = mocks(ok());
  const r = await revokeMandate(m.client, MND, { fetch: m.fetch, rails: ["tbc", "solana"] });
  assert.equal(m.calls[0], `POST /api/gateway/mandates/${MND}/revoke {}`);
  assert.deepEqual(r, { state: "done", mandateId: MND, vault: "revoked", heldOnBank: 1, pendingApprovals: 1 });
  assert.equal(vaultLine("revoked"), "Solana vault: revoked on-chain.");
});

test("vault not revoked yet, no vault (404), adapter down -> told apart", async () => {
  const cases: [Reply | null, string][] = [
    [{ body: vault(false) }, "not_revoked"],
    [{ status: 404, body: { error: { code: "VAULT_NOT_FOUND", message: "x" } } }, "no_vault"],
    [null, "unchecked"],
  ];
  for (const [reply, expected] of cases) {
    const routes = ok(reply ? { [`GET /api/solana/vaults/${MND}`]: reply } : {});
    if (!reply) delete routes[`GET /api/solana/vaults/${MND}`];
    const m = mocks(routes);
    const r = await revokeMandate(m.client, MND, { fetch: m.fetch, rails: ["tbc", "solana"] });
    assert.equal(r.state === "done" && r.vault, expected);
  }
});

test("bank-only mandate: the adapter is not asked", async () => {
  const m = mocks(ok());
  const r = await revokeMandate(m.client, MND, { fetch: m.fetch, rails: ["tbc"] });
  assert.equal(r.state === "done" && r.vault, "no_vault");
  assert.ok(!m.calls.some((c) => c.includes("/solana/")));
});

test("revoke refused or Gateway down -> error, nothing else is called", async () => {
  const unknown = mocks({ [`POST /api/gateway/mandates/${MND}/revoke`]: { status: 404, body: { error: { code: "MANDATE_NOT_FOUND", message: "x" } } } });
  assert.deepEqual(await revokeMandate(unknown.client, MND, { fetch: unknown.fetch }), { state: "error", message: "This mandate is not known to the Gateway." });
  assert.equal(unknown.calls.length, 1);
  const down = mocks({});
  assert.deepEqual(await revokeMandate(down.client, MND, { fetch: down.fetch }), { state: "error", message: "The Gateway is not reachable." });
});

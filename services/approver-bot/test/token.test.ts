// APPROVER_TOKEN end to end: the real bot against the real Gateway app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp as createGateway } from "../../gateway/src/app.ts";
import { MND, harness, pharmacyCart, signed } from "../../gateway/test/helpers.ts";
import { openStore } from "../../gateway/src/store.ts";
import type { Outbound } from "../../gateway/src/rails.ts";
import { createApp } from "../src/app.ts";
import { createBot } from "../src/bot.ts";

const TOKEN = "test-approver-token-123";

async function setup(botToken: string | undefined) {
  const outbound: Outbound = { async registerCaps() {}, async notifyApprover() {}, async listHolds() { return []; }, async releaseHold() {}, async revokeVault() { return { state: "no_vault" as const }; }, pay: async () => ({ ok: true, status: "held", railRef: "hold_token" }) };
  const quote = async () => ({ totalTetri: pharmacyCart.totalTetri, items: pharmacyCart.items.map((i) => ({ sku: i.sku, unitPriceTetri: i.unitPriceTetri })) });
  const gateway = createGateway({ store: openStore(":memory:"), outbound, quote, approverToken: TOKEN, now: () => new Date("2026-12-05T09:30:00.000Z") });
  const post = async (path: string, body: unknown) =>
    (await gateway.request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })).json() as Promise<any>;
  await post("/mandates", signed);
  const d = await post("/payments/authorize", { mandateId: MND, cart: pharmacyCart, rail: "tbc", idempotencyKey: "idem-token-0001" });

  const logs: string[] = [];
  const toGateway = ((url: string, init: RequestInit) => gateway.request(new URL(url).pathname, init)) as unknown as typeof fetch;
  const bot = createBot({ telegram: null, chatId: "", gatewayUrl: "http://gw", fetch: toGateway, log: (m) => logs.push(m), ...(botToken ? { approverToken: botToken } : {}) });
  return { d, bot, logs, gateway };
}

test("the bot sends the token and the Gateway accepts its decision", async () => {
  const s = await setup(TOKEN);
  assert.equal(await s.bot.decide(s.d.approvalId, true, "telegram:1"), "approved");
});

test("a bot with no or a different token cannot approve, and logs why without the token", async () => {
  for (const botToken of [undefined, "some-other-token"]) {
    const s = await setup(botToken);
    assert.equal(await s.bot.decide(s.d.approvalId, true, "telegram:1"), "error");
    assert.match(s.logs.join("\n"), /APPROVER_TOKEN/);
    assert.doesNotMatch(s.logs.join("\n"), /test-approver-token|some-other-token/);
    const order = (await (await s.gateway.request(`/orders/${s.d.orderId}`)).json()) as { status: string };
    assert.equal(order.status, "pending_approval");
  }
});

test("/dev/press needs the token when one is configured", async () => {
  const s = await setup(TOKEN);
  const app = createApp(s.bot, { approverToken: TOKEN });
  const press = (headers: Record<string, string>) =>
    app.request("/dev/press", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ approvalId: s.d.approvalId, approve: true }) });
  assert.equal((await press({})).status, 401);
  assert.equal((await press({ "x-approver-token": "wrong" })).status, 401);
  const ok = await press({ "x-approver-token": TOKEN });
  assert.equal(((await ok.json()) as { outcome: string }).outcome, "approved");
});

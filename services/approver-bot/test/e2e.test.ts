// In-process end to end: real Gateway app + real bot, fake Telegram and fake rails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp as createGateway } from "../../gateway/src/app.ts";
import { openStore } from "../../gateway/src/store.ts";
import type { Outbound } from "../../gateway/src/rails.ts";
import { MND, pharmacyCart, signed } from "../../gateway/test/helpers.ts";
import { createBot } from "../src/bot.ts";
import type { InlineButton, TelegramApi } from "../src/telegram.ts";

test("STEP_UP -> Telegram message -> press approve -> order held", async () => {
  const sent: { text: string; buttons: InlineButton[][] }[] = [];
  const tg: TelegramApi = {
    sendMessage: async (_c, text, buttons) => (sent.push({ text, buttons }), { message_id: 1 }),
    editMessageText: async () => {},
    answerCallbackQuery: async () => {},
    getUpdates: async () => [],
  };

  let gateway: ReturnType<typeof createGateway>;
  const toGateway = ((url: string, init: RequestInit) => gateway.request(new URL(url).pathname, init)) as unknown as typeof fetch;
  const bot = createBot({ telegram: tg, chatId: "777", gatewayUrl: "http://gw", fetch: toGateway });

  const outbound: Outbound = {
    registerCaps: async () => {},
    listHolds: async () => [],
    releaseHold: async () => {},
    revokeVault: async () => ({ state: "revoked" as const, signature: null }),
    pay: async () => ({ ok: true, status: "held", railRef: "hold_e2e" }),
    notifyApprover: async (a) => void (await bot.notify(a)),
  };
  const quote = async () => ({
    totalTetri: pharmacyCart.totalTetri,
    items: pharmacyCart.items.map((i) => ({ sku: i.sku, unitPriceTetri: i.unitPriceTetri })),
  });
  gateway = createGateway({ store: openStore(":memory:"), outbound, quote, now: () => new Date("2026-12-05T09:30:00.000Z") });

  const post = async (path: string, body: unknown) =>
    (await gateway.request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })).json() as Promise<any>;

  await post("/mandates", signed);
  const d = await post("/payments/authorize", { mandateId: MND, cart: pharmacyCart, rail: "tbc", idempotencyKey: "idem-e2e-0001" });
  assert.equal(d.decision, "STEP_UP");
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /94\.30 ₾/);

  const approveData = sent[0]!.buttons[0]![0]!.callback_data;
  await bot.handleCallback({ id: "cb", from: { id: 42 }, message: { message_id: 1, chat: { id: 777 } }, data: approveData });

  const order = await (await gateway.request(`/orders/${d.orderId}`)).json() as any;
  assert.deepEqual([order.status, order.railRef], ["held", "hold_e2e"]);
  const audit = (await (await gateway.request(`/audit?mandateId=${MND}`)).json()) as { type: string; payload: { decidedBy?: string } }[];
  assert.equal(audit.find((e) => e.type === "approval.decided")?.payload.decidedBy, "telegram:42");
});

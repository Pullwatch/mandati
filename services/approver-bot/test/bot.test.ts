import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Approval } from "@mandati/shared";
import { createApp } from "../src/app.ts";
import { createBot } from "../src/bot.ts";
import { approvalText, tbilisiTime } from "../src/messages.ts";
import type { CallbackQuery, InlineButton, TelegramApi } from "../src/telegram.ts";

const approval = Approval.parse(
  JSON.parse(readFileSync(new URL(import.meta.resolve("@mandati/shared/fixtures/approval.pending.json")), "utf8")),
);
const CHAT = "777";

function fakeTelegram() {
  const log = {
    sent: [] as { chatId: string; text: string; buttons: InlineButton[][] }[],
    edits: [] as { messageId: number; text: string }[],
    answers: [] as { id: string; text: string }[],
  };
  const tg: TelegramApi = {
    async sendMessage(chatId, text, buttons) {
      log.sent.push({ chatId, text, buttons });
      return { message_id: 100 + log.sent.length };
    },
    async editMessageText(_c, messageId, text) {
      log.edits.push({ messageId, text });
    },
    async answerCallbackQuery(id, text) {
      log.answers.push({ id, text });
    },
    async getUpdates() {
      return [];
    },
  };
  return { tg, log };
}

/** Fake Gateway: records decide calls and answers with a scripted status. */
function fakeGateway(reply: { status: number; body?: unknown } | "down") {
  const calls: { url: string; body: unknown }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    if (reply === "down") throw new Error("ECONNREFUSED");
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const ok = (approvalStatus: string, orderStatus: string) => ({
  status: 200,
  body: { approval: { status: approvalStatus }, order: { status: orderStatus } },
});

const press = (data: string, chatId = Number(CHAT)): CallbackQuery => ({
  id: "cb1",
  from: { id: 42 },
  message: { message_id: 101, chat: { id: chatId }, text: "old" },
  data,
});

test("Georgian message shows shop, amount, reason and Tbilisi deadline", () => {
  const text = approvalText(approval);
  assert.match(text, /kutaisi-pharmacy/);
  assert.match(text, /94\.30 ₾/);
  assert.match(text, /თანხა აღემატება დასტურის ზღვარს/);
  assert.equal(tbilisiTime("2026-12-05T09:36:00.000Z"), "13:36");
  assert.match(text, /13:36/);
});

test("notify sends one message with approve/deny buttons, once per approval", async () => {
  const { tg, log } = fakeTelegram();
  const bot = createBot({ telegram: tg, chatId: CHAT, gatewayUrl: "http://gw", fetch: fakeGateway("down").f });
  await bot.notify(approval);
  await bot.notify(approval);
  assert.equal(log.sent.length, 1);
  assert.equal(log.sent[0]!.chatId, CHAT);
  assert.deepEqual(log.sent[0]!.buttons[0]!.map((b) => b.callback_data), [`a:${approval.id}`, `d:${approval.id}`]);
});

test("approve press calls the Gateway and edits the message", async () => {
  const { tg, log } = fakeTelegram();
  const gw = fakeGateway(ok("approved", "held"));
  const bot = createBot({ telegram: tg, chatId: CHAT, gatewayUrl: "http://gw", fetch: gw.f });
  await bot.notify(approval);
  await bot.handleCallback(press(`a:${approval.id}`));
  assert.deepEqual(gw.calls, [{ url: `http://gw/approvals/${approval.id}/decide`, body: { approve: true, decidedBy: "telegram:42" } }]);
  assert.match(log.answers[0]!.text, /დადასტურებულია/);
  assert.match(log.edits[0]!.text, /94\.30 ₾[\s\S]*დადასტურებულია/);
});

test("outcomes: denied, expired, already decided, blocked after approval", async () => {
  const cases: [Parameters<typeof fakeGateway>[0], RegExp][] = [
    [ok("denied", "blocked"), /უარყოფილია/],
    [ok("expired", "blocked"), /ვადა გავიდა/],
    [{ status: 409, body: {} }, /უკვე გადაწყვეტილია/],
    [ok("approved", "blocked"), /ლიმიტმა/],
    [ok("approved", "failed"), /ბანკმა/],
  ];
  for (const [reply, expected] of cases) {
    const { tg, log } = fakeTelegram();
    const bot = createBot({ telegram: tg, chatId: CHAT, gatewayUrl: "http://gw", fetch: fakeGateway(reply).f });
    await bot.handleCallback(press(`d:${approval.id}`));
    assert.match(log.answers[0]!.text, expected);
    assert.equal(log.edits.length, 1);
  }
});

test("Gateway down: user is told, buttons stay for a retry", async () => {
  const { tg, log } = fakeTelegram();
  const bot = createBot({ telegram: tg, chatId: CHAT, gatewayUrl: "http://gw", fetch: fakeGateway("down").f, log: () => {} });
  await bot.handleCallback(press(`a:${approval.id}`));
  assert.match(log.answers[0]!.text, /მიუწვდომელია/);
  assert.equal(log.edits.length, 0);
});

test("presses from another chat or with junk data never reach the Gateway", async () => {
  const { tg, log } = fakeTelegram();
  const gw = fakeGateway(ok("approved", "held"));
  const bot = createBot({ telegram: tg, chatId: CHAT, gatewayUrl: "http://gw", fetch: gw.f, log: () => {} });
  await bot.handleCallback(press(`a:${approval.id}`, 999));
  await bot.handleCallback(press("a:apr_../../mandates"));
  await bot.handleCallback(press("x:apr_pharmacydemo001"));
  assert.equal(gw.calls.length, 0);
  assert.equal(log.answers.length, 3);
});

test("HTTP: /notify validates, /dev/press only in mock mode", async () => {
  const gw = fakeGateway(ok("approved", "held"));
  const mock = createApp(createBot({ telegram: null, chatId: "", gatewayUrl: "http://gw", fetch: gw.f, log: () => {} }));
  assert.equal((await mock.request("/notify", { method: "POST", body: "{}" })).status, 400);
  const res = await mock.request("/notify", { method: "POST", body: JSON.stringify(approval) });
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { delivered: true, channel: "telegram" });
  const p = await mock.request("/dev/press", { method: "POST", body: JSON.stringify({ approvalId: approval.id, approve: true }) });
  assert.equal(((await p.json()) as { outcome: string }).outcome, "approved");
  assert.deepEqual(await (await mock.request("/health")).json(), { ok: true, service: "approver-bot", mode: "mock" });

  const real = createApp(createBot({ telegram: fakeTelegram().tg, chatId: CHAT, gatewayUrl: "http://gw", fetch: gw.f }));
  assert.equal((await real.request("/dev/press", { method: "POST", body: "{}" })).status, 404);
});

test("Telegram failure on notify is a 502 so the Gateway can see it", async () => {
  const { tg } = fakeTelegram();
  tg.sendMessage = async () => {
    throw new Error("telegram sendMessage: Unauthorized");
  };
  const app = createApp(createBot({ telegram: tg, chatId: CHAT, gatewayUrl: "http://gw" }));
  const res = await app.request("/notify", { method: "POST", body: JSON.stringify(approval) });
  assert.equal(res.status, 502);
});

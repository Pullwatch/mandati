import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createBot } from "./bot.ts";
import { httpTelegram } from "./telegram.ts";

const PORT = 4600;
const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
const chatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? "";
if (token && !chatId) throw new Error("TELEGRAM_CHAT_ID is required when TELEGRAM_BOT_TOKEN is set");

const bot = createBot({
  telegram: token ? httpTelegram(token) : null,
  chatId,
  gatewayUrl: process.env.GATEWAY_URL ?? "http://localhost:4000",
});

const stop = new AbortController();
void bot.poll(stop.signal);
const server = serve({ fetch: createApp(bot).fetch, port: PORT }, (info) =>
  console.log(`[approver-bot] listening on http://localhost:${info.port} (telegram: ${bot.mode})`),
);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stop.abort();
    server.close();
    process.exit(0);
  });
}

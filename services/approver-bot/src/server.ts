import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createBot } from "./bot.ts";
import { httpTelegram } from "./telegram.ts";

const PORT = 4600;
// This machine only unless HOST says otherwise: the services have no login.
const HOSTNAME = process.env.HOST?.trim() || "127.0.0.1";
const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
const chatId = process.env.TELEGRAM_CHAT_ID?.trim() ?? "";
if (token && !chatId) throw new Error("TELEGRAM_CHAT_ID is required when TELEGRAM_BOT_TOKEN is set");

const approverToken = process.env.APPROVER_TOKEN?.trim() || undefined;

const bot = createBot({
  telegram: token ? httpTelegram(token) : null,
  chatId,
  gatewayUrl: process.env.GATEWAY_URL ?? "http://localhost:4000",
  ...(approverToken ? { approverToken } : {}),
});

const stop = new AbortController();
void bot.poll(stop.signal);
const server = serve({ fetch: createApp(bot, approverToken ? { approverToken } : {}).fetch, port: PORT, hostname: HOSTNAME }, (info) =>
  console.log(`[approver-bot] listening on http://localhost:${info.port} (telegram: ${bot.mode})`),
);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stop.abort();
    server.close();
    process.exit(0);
  });
}

// Minimal Telegram Bot API client over fetch (no library). https://core.telegram.org/bots/api

export type InlineButton = { text: string; callback_data: string };
export type CallbackQuery = {
  id: string;
  from: { id: number; username?: string };
  message?: { message_id: number; chat: { id: number }; text?: string };
  data?: string;
};
export type Update = { update_id: number; callback_query?: CallbackQuery };

export interface TelegramApi {
  sendMessage(chatId: string, text: string, buttons: InlineButton[][]): Promise<{ message_id: number }>;
  editMessageText(chatId: string | number, messageId: number, text: string): Promise<void>;
  answerCallbackQuery(id: string, text: string): Promise<void>;
  getUpdates(offset: number, timeoutSec: number): Promise<Update[]>;
}

export function httpTelegram(token: string, base = "https://api.telegram.org"): TelegramApi {
  async function call<T>(method: string, body: unknown, timeoutMs = 10_000): Promise<T> {
    const res = await fetch(`${base}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
    // Never include the token in errors: the URL is not logged.
    if (!json.ok) throw new Error(`telegram ${method}: ${json.description ?? res.status}`);
    return json.result as T;
  }
  return {
    sendMessage: (chatId, text, buttons) =>
      call("sendMessage", { chat_id: chatId, text, reply_markup: { inline_keyboard: buttons } }),
    editMessageText: async (chatId, messageId, text) => {
      await call("editMessageText", { chat_id: chatId, message_id: messageId, text, reply_markup: { inline_keyboard: [] } });
    },
    answerCallbackQuery: async (id, text) => {
      await call("answerCallbackQuery", { callback_query_id: id, text });
    },
    getUpdates: (offset, timeoutSec) =>
      call("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["callback_query"] }, (timeoutSec + 10) * 1000),
  };
}

// Approver bot core: send approval requests, turn button presses into Gateway decisions.
import type { Approval } from "@mandati/shared";
import { BUTTON_APPROVE, BUTTON_DENY, OUTCOME_KA, approvalText } from "./messages.ts";
import type { Outcome } from "./messages.ts";
import type { CallbackQuery, TelegramApi } from "./telegram.ts";

export type BotDeps = {
  /** null = mock mode: messages are logged, buttons are pressed via POST /dev/press. */
  telegram: TelegramApi | null;
  chatId: string;
  gatewayUrl: string;
  /** Sent to the Gateway with every decision when it requires one (APPROVER_TOKEN). */
  approverToken?: string;
  fetch?: typeof fetch;
  log?: (msg: string) => void;
};

type Sent = { approval: Approval; messageId: number | null };

export function createBot(deps: BotDeps) {
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? ((m: string) => console.log(`[approver-bot] ${m}`));
  const sent = new Map<string, Sent>();

  async function notify(approval: Approval): Promise<{ delivered: boolean }> {
    if (sent.has(approval.id)) return { delivered: true }; // Gateway retry: do not double-message
    const text = approvalText(approval);
    if (!deps.telegram) {
      sent.set(approval.id, { approval, messageId: null });
      log(`MOCK telegram message (no TELEGRAM_BOT_TOKEN):\n${text}\n-> POST /dev/press {"approvalId":"${approval.id}","approve":true}`);
      return { delivered: true };
    }
    const msg = await deps.telegram.sendMessage(deps.chatId, text, [
      [
        { text: BUTTON_APPROVE, callback_data: `a:${approval.id}` },
        { text: BUTTON_DENY, callback_data: `d:${approval.id}` },
      ],
    ]);
    sent.set(approval.id, { approval, messageId: msg.message_id });
    return { delivered: true };
  }

  /** Calls the Gateway and maps its answer to a user-facing outcome. */
  async function decide(approvalId: string, approve: boolean, decidedBy: string): Promise<Outcome> {
    let res: Response;
    try {
      res = await doFetch(`${deps.gatewayUrl}/approvals/${approvalId}/decide`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(deps.approverToken ? { "x-approver-token": deps.approverToken } : {}) },
        body: JSON.stringify({ approve, decidedBy }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      log(`gateway unreachable for ${approvalId}: ${e instanceof Error ? e.message : e}`);
      return "error";
    }
    if (res.status === 409) return "already";
    if (res.status === 401 || res.status === 403) {
      log(`gateway refused the decision for ${approvalId} (${res.status}): APPROVER_TOKEN here is missing or differs from the Gateway's`);
      return "error";
    }
    if (!res.ok) {
      log(`gateway ${res.status} for ${approvalId}: ${await res.text().catch(() => "")}`);
      return "error";
    }
    const body = (await res.json()) as { approval: { status: string }; order: { status: string } };
    if (body.approval.status === "expired") return "expired";
    if (body.approval.status === "denied") return "denied";
    if (body.order.status === "blocked") return "blocked_after_approval";
    return body.order.status === "failed" ? "rail_failed" : "approved";
  }

  async function handleCallback(q: CallbackQuery): Promise<void> {
    const tg = deps.telegram!;
    // Only the mandate owner's chat may approve. Anyone else who finds the bot is ignored.
    if (!q.message || String(q.message.chat.id) !== deps.chatId) {
      await tg.answerCallbackQuery(q.id, "⛔");
      log(`ignored callback from chat ${q.message?.chat.id ?? "?"} user ${q.from.id}`);
      return;
    }
    const m = /^([ad]):(apr_[0-9a-z]{8,32})$/.exec(q.data ?? "");
    if (!m) {
      await tg.answerCallbackQuery(q.id, "?");
      return;
    }
    const approvalId = m[2]!;
    const outcome = await decide(approvalId, m[1] === "a", `telegram:${q.from.id}`);
    await tg.answerCallbackQuery(q.id, OUTCOME_KA[outcome]);
    // Keep the buttons when the Gateway was unreachable so the user can retry.
    if (outcome !== "error") {
      const original = sent.get(approvalId)?.approval;
      const head = original ? approvalText(original) : (q.message.text ?? "");
      await tg.editMessageText(q.message.chat.id, q.message.message_id, `${head}\n\n${OUTCOME_KA[outcome]}`);
    }
  }

  /** Long-polls Telegram until `signal` aborts. */
  async function poll(signal: AbortSignal): Promise<void> {
    const tg = deps.telegram;
    if (!tg) return;
    let offset = 0;
    while (!signal.aborted) {
      try {
        for (const u of await tg.getUpdates(offset, 25)) {
          offset = u.update_id + 1;
          if (u.callback_query) await handleCallback(u.callback_query).catch((e) => log(`callback failed: ${e}`));
        }
      } catch (e) {
        if (signal.aborted) break;
        log(`getUpdates failed: ${e instanceof Error ? e.message : e}; retrying in 3s`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  return { notify, decide, handleCallback, poll, mode: deps.telegram ? ("real" as const) : ("mock" as const) };
}

export type Bot = ReturnType<typeof createBot>;

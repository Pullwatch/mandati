// Approver bot HTTP API (docs/API.md): POST /notify from the Gateway.
import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { Approval, ApprovalId } from "@mandati/shared";
import { OUTCOME_KA } from "./messages.ts";
import type { Bot } from "./bot.ts";

const DevPress = z.object({ approvalId: ApprovalId, approve: z.boolean() }).strict();

const sameSecret = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** With `approverToken` set, /dev/press needs it too: otherwise this port would approve on anyone's behalf. */
export function createApp(bot: Bot, options: { approverToken?: string } = {}) {
  const app = new Hono();
  const fail = (c: Context, status: 400 | 401 | 404 | 500 | 502, code: string, message: string) =>
    c.json({ error: { code, message } }, status);

  async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T | Response> {
    const raw = await c.req.json().catch(() => undefined);
    const r = schema.safeParse(raw);
    return r.success ? r.data : fail(c, 400, "INVALID_INPUT", r.error ? z.prettifyError(r.error) : "invalid JSON");
  }

  app.get("/health", (c) => c.json({ ok: true, service: "approver-bot", mode: bot.mode }));

  app.post("/notify", async (c) => {
    const a = await parse(c, Approval);
    if (a instanceof Response) return a;
    try {
      await bot.notify(a);
    } catch (e) {
      return fail(c, 502, "TELEGRAM_FAILED", e instanceof Error ? e.message : String(e));
    }
    return c.json({ delivered: true, channel: "telegram" }, 202);
  });

  // MOCK mode only: simulates pressing a Telegram button. Disabled when a real bot token is set.
  app.post("/dev/press", async (c) => {
    if (bot.mode !== "mock") return fail(c, 404, "NOT_FOUND", "only available without TELEGRAM_BOT_TOKEN");
    if (options.approverToken && !sameSecret(options.approverToken, c.req.header("x-approver-token") ?? "")) {
      return fail(c, 401, "APPROVER_TOKEN_REQUIRED", "APPROVER_TOKEN is set: send it in the x-approver-token header");
    }
    const p = await parse(c, DevPress);
    if (p instanceof Response) return p;
    const outcome = await bot.decide(p.approvalId, p.approve, "mock:dev-press");
    return c.json({ outcome, text: OUTCOME_KA[outcome] });
  });

  app.notFound((c) => fail(c, 404, "NOT_FOUND", `${c.req.method} ${c.req.path} does not exist`));
  app.onError((err, c) => {
    console.error("[approver-bot]", err);
    return fail(c, 500, "INTERNAL", "internal error");
  });
  return app;
}

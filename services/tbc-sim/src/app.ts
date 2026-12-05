// Mock TBC bank HTTP API (docs/API.md). No AI, no real money: the simulator only.
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { IsoTime, MandateId, MerchantId, OrderId, PositiveTetri } from "@mandati/shared";
import type { Bank, Result } from "./bank.ts";
import type { Relay } from "./relay.ts";

const HoldId = z.string().regex(/^hold_[0-9a-z]{8,32}$/);

const CapBody = z.object({ mandateId: MandateId, capTetri: PositiveTetri, expiresAt: IsoTime }).strict();
const HoldBody = z
  .object({
    orderId: OrderId,
    mandateId: MandateId,
    merchantId: MerchantId,
    amountTetri: PositiveTetri,
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();
const CaptureBody = z.object({ amountTetri: PositiveTetri }).strict();
const ReleaseBody = z.object({}).strict();
const RefundBody = z
  .object({ holdId: HoldId, amountTetri: PositiveTetri, reason: z.string().min(1).max(500) })
  .strict();

export type TbcSimDeps = { bank: Bank; relay: Pick<Relay, "send"> };

export function createApp({ bank, relay }: TbcSimDeps) {
  const app = new Hono();

  const fail = (c: Context, status: 400 | 402 | 404 | 409 | 500, code: string, message: string) =>
    c.json({ error: { code, message } }, status);

  async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return { ok: false, res: fail(c, 400, "INVALID_JSON", "body is not valid JSON") };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return { ok: false, res: fail(c, 400, "INVALID_INPUT", z.prettifyError(parsed.error)) };
    return { ok: true, data: parsed.data };
  }

  /** Sends the bank's event to the Gateway without awaiting (never delays the response). */
  function reply<T>(c: Context, status: 200 | 201, res: Result<T>) {
    if (!res.ok) return fail(c, res.status, res.code, res.message);
    if (res.event) relay.send(res.event);
    return c.json(res.body, status);
  }

  // ---------- health ----------
  app.get("/health", (c) => c.json({ ok: true, service: "tbc-sim", mode: "mock" }));

  // ---------- caps ----------
  app.post("/caps", async (c) => {
    const body = await readBody(c, CapBody);
    if (!body.ok) return body.res;
    return reply(c, 201, bank.setCap(body.data));
  });

  // ---------- holds ----------
  app.post("/holds", async (c) => {
    const body = await readBody(c, HoldBody);
    if (!body.ok) return body.res;
    return reply(c, 201, bank.hold(body.data));
  });

  app.get("/holds/:holdId", (c) => {
    const holdId = c.req.param("holdId");
    const h = bank.getHold(holdId);
    if (!h) return fail(c, 404, "HOLD_NOT_FOUND", `unknown hold ${holdId}`);
    return c.json({
      holdId: h.holdId,
      orderId: h.orderId,
      mandateId: h.mandateId,
      amountTetri: h.amountTetri,
      status: h.status,
    });
  });

  app.post("/holds/:holdId/capture", async (c) => {
    const body = await readBody(c, CaptureBody);
    if (!body.ok) return body.res;
    return reply(c, 200, bank.capture(c.req.param("holdId"), body.data.amountTetri));
  });

  app.post("/holds/:holdId/release", async (c) => {
    const body = await readBody(c, ReleaseBody);
    if (!body.ok) return body.res;
    return reply(c, 200, bank.release(c.req.param("holdId")));
  });

  // ---------- refunds ----------
  app.post("/refunds", async (c) => {
    const body = await readBody(c, RefundBody);
    if (!body.ok) return body.res;
    return reply(c, 201, bank.refund(body.data.holdId, body.data.amountTetri, body.data.reason));
  });

  app.notFound((c) => fail(c, 404, "NOT_FOUND", `${c.req.method} ${c.req.path} does not exist`));
  app.onError((err, c) => {
    console.error("[tbc-sim]", err);
    return fail(c, 500, "INTERNAL", "internal error");
  });

  return app;
}

export type TbcSimApp = ReturnType<typeof createApp>;

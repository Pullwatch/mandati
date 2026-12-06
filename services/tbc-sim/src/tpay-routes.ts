// TBC Checkout-shaped HTTP routes (/v1/tpay/...) plus /sim helpers. MOCK: no TBC, no real money.
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { AmountBody, CreatePaymentBody, RefundAmountBody, toGel } from "./tpay.ts";
import type { Payment, Tpay, TpayResult } from "./tpay.ts";

/** Public mock credentials. They open nothing but this simulator. */
export const SIM_CREDENTIALS = { apiKey: "sim-apikey", clientId: "sim-client", clientSecret: "sim-secret" };
export const TOKEN_TTL_SECONDS = 86_400;

export const SIM_NOTE = { mock: true, notice: "SIMULATED bank (not TBC). No real money moves." } as const;

const ApproveBody = z.object({ cardNumber: z.string().regex(/^\d{12,19}$/).optional() }).strict();

export function tpayRoutes(tpay: Tpay, now: () => Date) {
  const app = new Hono();
  const tokens = new Map<string, number>();

  const fail = (c: Context, status: 400 | 401 | 402 | 404 | 409, code: string, message: string) =>
    c.json({ error: { code, message }, httpStatusCode: status, sim: SIM_NOTE }, status);

  async function readBody<T>(c: Context, schema: z.ZodType<T>, emptyOk = false): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
    const text = await c.req.text();
    let raw: unknown;
    try {
      raw = emptyOk && text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      return { ok: false, res: fail(c, 400, "INVALID_JSON", "body is not valid JSON") };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return { ok: false, res: fail(c, 400, "INVALID_INPUT", z.prettifyError(parsed.error)) };
    return { ok: true, data: parsed.data };
  }

  const approvalUrl = (c: Context, payId: string) => `${new URL(c.req.url).origin}/sim/payments/${payId}/approve`;

  function body(c: Context, p: Payment) {
    return {
      payId: p.payId,
      status: p.status,
      currency: "GEL",
      amount: toGel(p.amountTetri),
      confirmedAmount: toGel(p.confirmedTetri),
      returnedAmount: toGel(p.returnedTetri),
      links: p.status === "Created" ? [{ uri: approvalUrl(c, p.payId), method: "GET", rel: "approval_url" }] : [],
      preAuth: true,
      ...(p.resultCode ? { resultCode: p.resultCode } : {}),
      ...(p.message ? { developerMessage: p.message } : {}),
      ...(p.extra ? { extra: p.extra } : {}),
      ...(p.extra2 ? { extra2: p.extra2 } : {}),
      ...(p.merchantPaymentId ? { merchantPaymentId: p.merchantPaymentId } : {}),
      sim: { ...SIM_NOTE, ...(p.holdId ? { holdId: p.holdId } : {}) },
    };
  }

  const reply = (c: Context, res: TpayResult) => (res.ok ? c.json(body(c, res.payment)) : fail(c, res.status, res.code, res.message));

  function authProblem(c: Context): Response | null {
    if (c.req.header("apikey") !== SIM_CREDENTIALS.apiKey) return fail(c, 401, "INVALID_API_KEY", "missing or wrong apikey header");
    const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const expires = token ? tokens.get(token) : undefined;
    if (expires === undefined || now().getTime() >= expires) return fail(c, 401, "INVALID_TOKEN", "missing, unknown or expired bearer token");
    return null;
  }

  app.post("/v1/tpay/access-token", async (c) => {
    if (c.req.header("apikey") !== SIM_CREDENTIALS.apiKey) return fail(c, 401, "INVALID_API_KEY", "missing or wrong apikey header");
    const form = await c.req.parseBody();
    if (form.client_id !== SIM_CREDENTIALS.clientId || form.client_secret !== SIM_CREDENTIALS.clientSecret)
      return fail(c, 400, "INVALID_CLIENT", "wrong client_id or client_secret (form-urlencoded)");
    const token = `simtok_${Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(24))).toString("hex")}`;
    const t = now().getTime();
    for (const [old, expires] of tokens) if (expires <= t) tokens.delete(old);
    tokens.set(token, t + TOKEN_TTL_SECONDS * 1000);
    return c.json({ access_token: token, token_type: "Bearer", expires_in: TOKEN_TTL_SECONDS, sim: SIM_NOTE });
  });

  app.post("/v1/tpay/payments", async (c) => {
    const denied = authProblem(c);
    if (denied) return denied;
    const input = await readBody(c, CreatePaymentBody);
    return input.ok ? reply(c, tpay.create(input.data)) : input.res;
  });

  app.get("/v1/tpay/payments/:payId", (c) => authProblem(c) ?? reply(c, tpay.get(c.req.param("payId"))));

  app.post("/v1/tpay/payments/:payId/completion", async (c) => {
    const denied = authProblem(c);
    if (denied) return denied;
    const input = await readBody(c, AmountBody, true);
    return input.ok ? reply(c, tpay.complete(c.req.param("payId"), input.data.amount)) : input.res;
  });

  app.post("/v1/tpay/payments/:payId/cancel", async (c) => {
    const denied = authProblem(c);
    if (denied) return denied;
    const input = await readBody(c, AmountBody, true);
    return input.ok ? reply(c, tpay.cancel(c.req.param("payId"), input.data.amount)) : input.res;
  });

  // The public TBC docs show refunds through /cancel; this route is the simulator's explicit alias.
  app.post("/v1/tpay/payments/:payId/refund", async (c) => {
    const denied = authProblem(c);
    if (denied) return denied;
    const input = await readBody(c, RefundAmountBody);
    return input.ok ? reply(c, tpay.refund(c.req.param("payId"), input.data.amount)) : input.res;
  });

  // ---------- simulator only: stands in for the customer on the bank's payment page ----------
  app.get("/sim/payments/:payId/approve", (c) => {
    const res = tpay.get(c.req.param("payId"));
    if (!res.ok) return fail(c, res.status, res.code, res.message);
    const p = res.payment; // only a number and a fixed status word are interpolated
    return c.html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MOCK bank</title>
<h1>MOCK bank page (not TBC)</h1><p>${toGel(p.amountTetri).toFixed(2)} GEL, status ${p.status}. No real money moves.</p>
<form method="post"><label>Test card <input name="cardNumber" value="4000000000000000"></label> <button>Approve</button></form>`);
  });

  app.post("/sim/payments/:payId/approve", async (c) => {
    const isForm = (c.req.header("content-type") ?? "").startsWith("application/x-www-form-urlencoded");
    let cardNumber: string | undefined;
    if (isForm) {
      const parsed = ApproveBody.safeParse(await c.req.parseBody());
      if (!parsed.success) return fail(c, 400, "INVALID_INPUT", z.prettifyError(parsed.error));
      cardNumber = parsed.data.cardNumber;
    } else {
      const input = await readBody(c, ApproveBody, true);
      if (!input.ok) return input.res;
      cardNumber = input.data.cardNumber;
    }
    const res = tpay.approve(c.req.param("payId"), cardNumber);
    if (isForm && res.ok) return c.redirect(res.payment.returnUrl, 303);
    return reply(c, res);
  });

  return app;
}

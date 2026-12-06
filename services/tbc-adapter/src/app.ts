// tbc-adapter HTTP API (:4150, docs/API.md). Local service: it can move money, so it is not for the network.
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { MandateId, MerchantId, OrderId, PositiveTetri } from "@mandati/shared";
import type { Reconciler } from "./reconciler.ts";
import type { Registry } from "./registry.ts";
import type { SimRail } from "./sim.ts";
import { TbcError } from "./types.ts";
import type { Payment, TbcRail } from "./types.ts";

export type AdapterDeps = { rail: TbcRail | SimRail; registry: Registry; reconciler: Reconciler; returnUrl: string; callbackUrl?: string };

const CreateBody = z.object({ orderId: OrderId, mandateId: MandateId.max(25), merchantId: MerchantId, amountTetri: PositiveTetri }).strict();
const CompleteBody = z.object({ amountTetri: PositiveTetri.optional() }).strict();
const RefundBody = z.object({ amountTetri: PositiveTetri }).strict();
const EmptyBody = z.object({}).strict();
const ApproveBody = z.object({ cardNumber: z.string().regex(/^\d{12,19}$/).optional() }).strict();
const CallbackBody = z.object({ PaymentId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const WatchBody = z.object({ mandateId: MandateId }).strict();

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function provenanceOf(mode: TbcRail["mode"]) {
  return mode === "sim"
    ? { mode, bank: "mock", notice: "SIMULATED bank (services/tbc-sim). No real money moves." }
    : { mode, bank: "real-untested", notice: "TBC Checkout API. This code path is UNTESTED against the real API." };
}

export function createApp(deps: AdapterDeps) {
  const { rail, registry, reconciler } = deps;
  const sim = "simulateApproval" in rail ? rail : null;
  const provenance = provenanceOf(rail.mode);
  const app = new Hono();
  const creating = new Map<string, Promise<Payment>>();

  const fail = (c: Context, status: 400 | 402 | 403 | 404 | 409 | 415 | 500 | 502, code: string, message: string, resultCode?: string) =>
    c.json({ error: { code, message, ...(resultCode ? { details: { resultCode } } : {}) }, provenance }, status);

  app.use("*", async (c, next) => {
    const path = c.req.path;
    // Only the callback (and health) may arrive through a public tunnel.
    if (path !== "/callback" && path !== "/health" && !LOCAL_HOSTS.has(new URL(c.req.url).hostname))
      return fail(c, 403, "LOCAL_ONLY", "this route only answers on localhost");
    // A web page cannot send JSON cross-origin without a preflight, which is never granted.
    // /callback is exempt: it only makes us ask the bank, and the real bank's content type is unverified.
    if (c.req.method === "POST" && path !== "/callback" && !(c.req.header("content-type") ?? "").startsWith("application/json"))
      return fail(c, 415, "JSON_REQUIRED", "content-type must be application/json");
    await next();
  });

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

  const show = (c: Context, payment: Payment, status: 200 | 201 = 200) => {
    const e = registry.byPay(payment.payId);
    return c.json({ ...payment, ...(e ? { orderId: e.orderId, mandateId: e.mandateId, merchantId: e.merchantId } : {}), provenance }, status);
  };

  app.get("/health", (c) => c.json({ ok: true, service: "tbc-adapter", mode: rail.mode === "sim" ? "mock" : "real", provenance }));

  app.post("/payments", async (c) => {
    const body = await readBody(c, CreateBody);
    if (!body.ok) return body.res;
    const input = body.data;
    const clash = () => fail(c, 409, "DUPLICATE_REQUEST", `order ${input.orderId} was used with a different request`);
    const same = (e: { mandateId: string; merchantId: string; amountTetri: number }) =>
      e.mandateId === input.mandateId && e.merchantId === input.merchantId && e.amountTetri === input.amountTetri;

    await creating.get(input.orderId)?.catch(() => {});
    const prior = registry.byOrder(input.orderId);
    if (prior) return same(prior) ? show(c, await rail.status(prior.payId), 201) : clash();
    // Real TBC has no idempotency key, so one order is only ever sent once at a time.
    if (creating.has(input.orderId)) return fail(c, 409, "IN_PROGRESS", `order ${input.orderId} is being created`);
    const work = rail
      .createPreAuth({ ...input, returnUrl: deps.returnUrl, ...(deps.callbackUrl ? { callbackUrl: deps.callbackUrl } : {}) })
      .then((p) => {
        registry.add({ ...input, payId: p.payId });
        return p;
      });
    creating.set(input.orderId, work);
    try {
      return show(c, await work, 201);
    } finally {
      creating.delete(input.orderId);
    }
  });

  app.get("/payments/:payId", async (c) => show(c, await rail.status(c.req.param("payId"))));

  app.post("/payments/:payId/complete", async (c) => {
    const body = await readBody(c, CompleteBody);
    return body.ok ? show(c, await rail.complete(c.req.param("payId"), body.data.amountTetri)) : body.res;
  });

  app.post("/payments/:payId/cancel", async (c) => {
    const body = await readBody(c, EmptyBody);
    return body.ok ? show(c, await rail.cancel(c.req.param("payId"))) : body.res;
  });

  app.post("/payments/:payId/refund", async (c) => {
    const body = await readBody(c, RefundBody);
    return body.ok ? show(c, await rail.refund(c.req.param("payId"), body.data.amountTetri)) : body.res;
  });

  app.post("/payments/:payId/sim-approve", async (c) => {
    if (!sim) return fail(c, 404, "NOT_FOUND", "sim-approve exists in sim mode only");
    const body = await readBody(c, ApproveBody);
    return body.ok ? show(c, await sim.simulateApproval(c.req.param("payId"), body.data.cardNumber)) : body.res;
  });

  // The callback is unauthenticated, so nothing in it is believed: the bank is asked for the status.
  app.post("/callback", async (c) => {
    const body = await readBody(c, CallbackBody);
    if (!body.ok) return body.res;
    await reconciler.syncPayment(body.data.PaymentId); // a throw answers non-200, so the bank retries
    return c.json({ received: true, provenance });
  });

  /** Tells the reconciler about a mandate it cannot discover itself (tbc mode). */
  app.post("/watch", async (c) => {
    const body = await readBody(c, WatchBody);
    if (!body.ok) return body.res;
    registry.watch(body.data.mandateId);
    return c.json({ watching: body.data.mandateId, provenance });
  });

  app.post("/reconcile", async (c) => c.json({ ...(await reconciler.run()), provenance }));

  app.notFound((c) => fail(c, 404, "NOT_FOUND", `${c.req.method} ${c.req.path} does not exist`));
  app.onError((err, c) => {
    if (err instanceof TbcError) {
      const status = err.status === 400 || err.status === 402 || err.status === 404 || err.status === 409 ? err.status : 502;
      return fail(c, status, err.code, err.message, err.resultCode);
    }
    // Message only: never dump objects that could hold request details.
    console.error(`[tbc-adapter] ${c.req.method} ${c.req.path}: ${err.message}`);
    return fail(c, 502, "UPSTREAM_FAILED", "the bank or the gateway could not be used");
  });

  return app;
}

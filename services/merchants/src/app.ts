// MOCK shop HTTP API (docs/API.md, Merchants). Catalog text is untrusted data.
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { Catalog } from "./catalog.ts";
import { QuoteRequest, quoteCart } from "./catalog.ts";

export function createShop(catalog: Catalog, now: () => Date = () => new Date()) {
  const app = new Hono();

  const fail = (c: Context, status: 400 | 404 | 409 | 500, code: string, message: string) =>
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

  // ---------- health ----------
  app.get("/health", (c) => c.json({ ok: true, service: catalog.merchantId, mode: "mock" }));

  // ---------- catalog ----------
  app.get("/catalog", (c) => c.json(catalog.products));

  app.get("/products/:sku", (c) => {
    const sku = c.req.param("sku");
    const product = catalog.products.find((p) => p.sku === sku);
    if (!product) return fail(c, 404, "PRODUCT_NOT_FOUND", `unknown sku ${sku}`);
    return c.json(product);
  });

  // ---------- quote ----------
  app.post("/quote", async (c) => {
    const body = await readBody(c, QuoteRequest);
    if (!body.ok) return body.res;
    const result = quoteCart(catalog, body.data, now());
    if (!result.ok) return fail(c, result.status, result.code, result.message);
    return c.json(result.body, 200);
  });

  app.notFound((c) => fail(c, 404, "NOT_FOUND", `${c.req.method} ${c.req.path} does not exist`));
  app.onError((err, c) => {
    console.error(`[merchants:${catalog.merchantId}]`, err);
    return fail(c, 500, "INTERNAL", "internal error");
  });

  return app;
}

export type ShopApp = ReturnType<typeof createShop>;

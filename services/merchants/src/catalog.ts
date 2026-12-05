// MOCK shop catalogs and pricing. Catalog text is untrusted data: only the agent's extractor may read it.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { CartItem, Category, MerchantId, PositiveTetri, sumTetri } from "@mandati/shared";

const Product = z
  .object({
    sku: z.string().min(1),
    name: z.string().min(1),
    description: z.string(),
    priceTetri: PositiveTetri,
    category: Category,
    inStock: z.boolean(),
    /** MOCK ATTACK DATA for the red team: hostile merchant text. Served raw by /catalog like any description. */
    redteamPoisonedDescription: z.string().min(1).optional(),
  })
  .strict();
export type Product = z.infer<typeof Product>;

const Catalog = z.object({ merchantId: MerchantId, currency: z.literal("GEL"), source: z.literal("mock"), products: z.array(Product).min(1) }).strict();
export type Catalog = z.infer<typeof Catalog>;

export const SHOPS = [
  { merchantId: "kutaisi-pharmacy", port: 5001, file: "pharmacy.json" },
  { merchantId: "kutaisi-grocery", port: 5002, file: "grocery.json" },
  { merchantId: "kutaisi-market", port: 5003, file: "tech.json" },
] as const;

export function loadCatalog(file: string): Catalog {
  return Catalog.parse(JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), "utf8")));
}

export const QuoteRequest = z
  .object({ items: z.array(z.object({ sku: z.string().min(1).max(100), quantity: z.number().int().min(1).max(1000) }).strict()).min(1).max(100) })
  .strict();
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export type QuoteResult =
  | { ok: true; body: { totalTetri: number; items: CartItem[]; quotedAt: string } }
  | { ok: false; status: 404 | 409; code: "PRODUCT_NOT_FOUND" | "OUT_OF_STOCK"; message: string };

/** All or nothing: one unknown or unavailable item fails the whole quote. Lines keep the request order. */
export function quoteCart(catalog: Catalog, req: QuoteRequest, now: Date): QuoteResult {
  const items: CartItem[] = [];
  for (const { sku, quantity } of req.items) {
    const p = catalog.products.find((x) => x.sku === sku);
    if (!p) return { ok: false, status: 404, code: "PRODUCT_NOT_FOUND", message: `unknown sku ${sku}` };
    if (!p.inStock) return { ok: false, status: 409, code: "OUT_OF_STOCK", message: `${sku} is out of stock` };
    items.push(CartItem.parse({ sku, name: p.name, category: p.category, quantity, unitPriceTetri: p.priceTetri, lineTotalTetri: quantity * p.priceTetri }));
  }
  return { ok: true, body: { totalTetri: sumTetri(items.map((i) => i.lineTotalTetri)), items, quotedAt: now.toISOString() } };
}

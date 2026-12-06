// Shop catalogs (MOCK shops, read-only) and the request text a cart composes.
// Shop text is untrusted: only name, price, category and stock are read; descriptions are dropped at parse time.
// The rules-mode planner (services/agent/src/planner.ts) reads one item per segment "<name words> <1-10>".
// `matchScore` mirrors its matcher, so a product is only offered when its phrase resolves to that product alone.
import { z } from "zod";
import { Category } from "@mandati/shared";
import type { IntentMandate } from "@mandati/shared";
import type { ShopService } from "./proxy.ts";

export const MAX_QUANTITY = 10; // the planner's own cap

export const SHOP_LIST: readonly { id: string; service: ShopService; category: Category }[] = [
  { id: "kutaisi-pharmacy", service: "shop-pharmacy", category: "pharmacy" },
  { id: "kutaisi-grocery", service: "shop-grocery", category: "grocery" },
  { id: "kutaisi-market", service: "shop-market", category: "other" },
];

const RawProduct = z.object({
  sku: z.string(),
  name: z.string(),
  priceTetri: z.number().int().positive(),
  category: Category,
  inStock: z.boolean(),
  /** Only its presence is read (mock red-team marker); the text itself is never kept or shown. */
  redteamPoisonedDescription: z.unknown().optional(),
});

export type Product = { sku: string; name: string; priceTetri: number; category: Category; inStock: boolean; held: boolean; merchantId: string };

export function parseCatalog(merchantId: string, json: unknown): Product[] {
  return z.array(z.unknown()).parse(json).flatMap((raw) => {
    const p = RawProduct.safeParse(raw);
    if (!p.success) return [];
    const { sku, name, priceTetri, category, inStock, redteamPoisonedDescription } = p.data;
    return [{ sku, name, priceTetri, category, inStock, held: redteamPoisonedDescription !== undefined, merchantId }];
  });
}

export async function fetchCatalog(shop: (typeof SHOP_LIST)[number], doFetch: typeof fetch = fetch): Promise<Product[]> {
  const res = await doFetch(`/api/${shop.service}/catalog`, { cache: "no-store" });
  if (!res.ok) throw new Error(`catalog ${res.status}`);
  return parseCatalog(shop.id, await res.json());
}

/** Same rule as the planner's eligibleOffers, minus the extractor flags the browser cannot see. */
export function shopAllowed(m: Pick<IntentMandate, "allowedCategories" | "allowedMerchants">, shop: (typeof SHOP_LIST)[number]): boolean {
  return m.allowedMerchants ? m.allowedMerchants.includes(shop.id) : m.allowedCategories.includes(shop.category);
}
export const productAllowed = (m: Pick<IntentMandate, "allowedCategories" | "allowedMerchants">, p: Product): boolean =>
  m.allowedCategories.includes(p.category) && shopAllowed(m, SHOP_LIST.find((s) => s.id === p.merchantId)!);

// ---------- mirror of the planner's word matching ----------
const words = (text: string): string[] => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const STOPWORDS = /^ყველა|^(და|ცალი|ერთი)$/;
function wordMatches(requested: string, nameWord: string): boolean {
  if (requested === nameWord) return true;
  if (!/^[ა-ჰ]{3,}$/.test(nameWord) || STOPWORDS.test(requested)) return false;
  const stem = nameWord.length > 3 && nameWord.endsWith("ი") ? nameWord.slice(0, -1) : nameWord;
  return requested.startsWith(stem) && requested.length - stem.length <= 3;
}
function matchScore(segment: string[], name: string): number {
  const matched = new Set(words(name).filter((n) => segment.some((w) => wordMatches(w, n))));
  return [...matched].some((n) => /^\p{L}{3,}$/u.test(n)) ? matched.size : 0;
}

/** The words of the name without lone numbers 1-10 (the planner would read them as the quantity). */
export function phraseFor(p: Product): string {
  return words(p.name).filter((w) => !/^([1-9]|10)$/.test(w)).join(" ");
}

/** True when the planner, given this product's phrase, picks this product and no other (ties count as ambiguous). */
export function exactlyRequestable(p: Product, pool: readonly Product[]): boolean {
  const phrase = phraseFor(p);
  const segment = words(phrase);
  if (!segment.length || segment.includes("და")) return false;
  const mine = matchScore(segment, p.name);
  if (!mine) return false;
  return pool.every((o) => o === p || o.sku === p.sku || (() => {
    const s = matchScore(segment, o.name);
    return s < mine || (s === mine && o.priceTetri > p.priceTetri);
  })());
}

export type Selectable = Product & { why: "ok" | "stock" | "mandate" | "held" | "phrase" };

/** Marks each product orderable or not, and why. The pool the planner could choose from = every allowed, in-stock, unheld product. */
export function classify(products: readonly Product[], m: Pick<IntentMandate, "allowedCategories" | "allowedMerchants">): Selectable[] {
  const pool = products.filter((p) => p.inStock && !p.held && productAllowed(m, p));
  return products.map((p) => ({
    ...p,
    why: !productAllowed(m, p) ? "mandate" : !p.inStock ? "stock" : p.held ? "held" : exactlyRequestable(p, pool) ? "ok" : "phrase",
  }));
}

/** "<phrase> [n], <phrase> [n]": one segment per line item. Quantity 1 is the planner's default. */
export function composeRequest(lines: readonly { product: Product; quantity: number }[]): string {
  return lines
    .filter((l) => l.quantity > 0)
    .map((l) => `${phraseFor(l.product)}${l.quantity > 1 ? ` ${Math.min(MAX_QUANTITY, l.quantity)}` : ""}`)
    .join(", ");
}

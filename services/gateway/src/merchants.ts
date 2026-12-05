// Known shops and the Gateway's own price check (POST /quote on the shop, per docs/API.md).
import type { CartItem, Category } from "@mandati/shared";

export type MerchantInfo = { id: string; category: Category; baseUrl: string };

export const MERCHANTS: readonly MerchantInfo[] = [
  { id: "kutaisi-pharmacy", category: "pharmacy", baseUrl: "http://localhost:5001" },
  { id: "kutaisi-grocery", category: "grocery", baseUrl: "http://localhost:5002" },
  { id: "kutaisi-market", category: "other", baseUrl: "http://localhost:5003" },
];

export type Quote = { totalTetri: number; items: Pick<CartItem, "sku" | "unitPriceTetri">[] };

/** Returns the shop's live quote, or null if the shop could not be reached or answered nonsense. */
export type QuoteFn = (merchant: MerchantInfo, items: { sku: string; quantity: number }[]) => Promise<Quote | null>;

export const httpQuote: QuoteFn = async (merchant, items) => {
  try {
    const res = await fetch(`${merchant.baseUrl}/quote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Quote;
    if (!Number.isSafeInteger(body?.totalTetri) || !Array.isArray(body.items)) return null;
    return body;
  } catch {
    return null;
  }
};

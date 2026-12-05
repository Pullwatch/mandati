import { readFileSync } from "node:fs";
import { Cart, SignedMandate } from "@mandati/shared";
import type { Approval, Cart as CartT, CartItem, Order } from "@mandati/shared";
import { createApp } from "../src/app.ts";
import type { Quote, QuoteFn } from "../src/merchants.ts";
import type { Outbound, RailResult } from "../src/rails.ts";
import { openStore } from "../src/store.ts";

export const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(import.meta.resolve(`@mandati/shared/fixtures/${name}`)), "utf8"));

export const signed = SignedMandate.parse(fixture("mandate.signed.json"));
export const MND = signed.mandate.id;
export const groceryCart = Cart.parse(fixture("cart.grocery.json"));
export const pharmacyCart = Cart.parse(fixture("cart.pharmacy.json"));

/** Fixture clock: mandate created 09:00, expires a week later. */
export const T0 = new Date("2026-12-05T09:30:00.000Z");

export function makeCart(id: string, merchantId: string, items: Omit<CartItem, "lineTotalTetri">[]): CartT {
  const full = items.map((i) => ({ ...i, lineTotalTetri: i.quantity * i.unitPriceTetri }));
  return Cart.parse({
    id,
    mandateId: MND,
    merchantId,
    currency: "GEL",
    items: full,
    totalTetri: full.reduce((s, i) => s + i.lineTotalTetri, 0),
    createdAt: "2026-12-05T09:20:00.000Z",
  });
}

export function harness() {
  const prices = new Map<string, number>();
  for (const c of [groceryCart, pharmacyCart]) for (const i of c.items) prices.set(i.sku, i.unitPriceTetri);

  const calls = { caps: 0, pay: [] as Order[], notify: [] as Approval[], revoke: [] as { mandateId: string; rails: string[] }[] };
  const state = { clock: T0, quoteDown: false, payResult: null as RailResult | null };

  const quote: QuoteFn = async (_m, items) => {
    if (state.quoteDown) return null;
    const out: Quote["items"] = items.map((i) => ({ sku: i.sku, unitPriceTetri: prices.get(i.sku) ?? 100 }));
    return { items: out, totalTetri: items.reduce((s, i, n) => s + i.quantity * out[n]!.unitPriceTetri, 0) };
  };
  const outbound: Outbound = {
    async registerCaps() {
      calls.caps++;
    },
    async pay(order) {
      calls.pay.push(order);
      return state.payResult ?? (order.rail === "tbc" ? { ok: true, status: "held", railRef: `hold_${calls.pay.length}` } : { ok: true, status: "captured", railRef: `sig${calls.pay.length}` });
    },
    async notifyApprover(a) {
      calls.notify.push(a);
    },
    async revokeRails(a) {
      calls.revoke.push(a);
    },
  };

  const store = openStore(":memory:");
  const app = createApp({ store, outbound, quote, now: () => state.clock });

  const req = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  const authorize = (cart: CartT, extra: Record<string, unknown> = {}) =>
    req("POST", "/payments/authorize", { mandateId: MND, cart, rail: "tbc", idempotencyKey: `idem-${cart.id}`, ...extra });

  return { app, store, calls, state, prices, req, authorize };
}

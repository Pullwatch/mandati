import { readFileSync } from "node:fs";
import { Cart, SignedMandate } from "@mandati/shared";
import type { Approval, Cart as CartT, CartItem, Order } from "@mandati/shared";
import { createApp } from "../src/app.ts";
import type { Quote, QuoteFn } from "../src/merchants.ts";
import type { Outbound, RailResult } from "../src/rails.ts";
import { openStore } from "../src/store.ts";
import type { Store } from "../src/store.ts";
import type { BankHold } from "../src/revocation.ts";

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

export type Bank = { holds: BankHold[]; down: boolean };

export function harness(extra: { approverToken?: string; store?: Store; bank?: Bank; noVaultGraceMs?: number } = {}) {
  const prices = new Map<string, number>();
  for (const c of [groceryCart, pharmacyCart]) for (const i of c.items) prices.set(i.sku, i.unitPriceTetri);

  const calls = { caps: 0, pay: [] as Order[], notify: [] as Approval[], released: [] as string[], vault: [] as string[] };
  const state = {
    clock: T0,
    quoteDown: false,
    payResult: null as RailResult | null,
    /** What the Solana rail answers to a revoke; an Error is thrown. */
    vault: { state: "revoked", signature: "sig-revoke" } as { state: "revoked"; signature: string } | { state: "no_vault" } | Error,
    /** Retries the Gateway asked for, in order. Tests run them by hand. */
    scheduled: [] as { fn: () => void; ms: number }[],
  };
  /** MOCK bank behind the fake rails: shared between "restarts" when passed in. */
  const bank: Bank = extra.bank ?? { holds: [], down: false };
  const reach = () => {
    if (bank.down) throw new Error("tbc unreachable");
  };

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
      if (state.payResult) return state.payResult;
      if (order.rail !== "tbc") return { ok: true, status: "captured", railRef: `sig${calls.pay.length}` };
      const holdId = `hold_${calls.pay.length}`;
      bank.holds.push({ holdId, orderId: order.id, mandateId: order.mandateId, amountTetri: order.amountTetri, capturedTetri: 0, status: "held" });
      return { ok: true, status: "held", railRef: holdId };
    },
    async notifyApprover(a) {
      calls.notify.push(a);
    },
    async listHolds(mandateId) {
      reach();
      return bank.holds.filter((h) => h.mandateId === mandateId).map((h) => ({ ...h }));
    },
    async releaseHold(holdId) {
      reach();
      const hold = bank.holds.find((h) => h.holdId === holdId)!;
      calls.released.push(holdId);
      if (hold.status !== "held" && hold.status !== "released") throw new Error(`cannot release a ${hold.status} hold`);
      hold.status = "released";
    },
    async revokeVault(mandateId) {
      calls.vault.push(mandateId);
      if (state.vault instanceof Error) throw state.vault;
      return state.vault;
    },
  };

  const store = extra.store ?? openStore(":memory:");
  const app = createApp({
    store,
    outbound,
    quote,
    now: () => state.clock,
    ...(extra.approverToken ? { approverToken: extra.approverToken } : {}),
    revocation: {
      schedule: (fn, ms) => {
        const job = { fn, ms };
        state.scheduled.push(job);
        return () => {
          const i = state.scheduled.indexOf(job);
          if (i >= 0) state.scheduled.splice(i, 1);
        };
      },
      log: () => {},
      ...(extra.noVaultGraceMs === undefined ? {} : { noVaultGraceMs: extra.noVaultGraceMs }),
    },
  });

  const req = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  const authorize = (cart: CartT, extra: Record<string, unknown> = {}) =>
    req("POST", "/payments/authorize", { mandateId: MND, cart, rail: "tbc", idempotencyKey: `idem-${cart.id}`, ...extra });

  return { app, store, calls, state, bank, prices, outbound, req, authorize };
}

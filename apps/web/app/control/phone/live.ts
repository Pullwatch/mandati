// Live data from the Gateway (through the web app's /api proxy and K2's typed client), turned into what the
// phone shows. Pure functions; the loading lives in PhoneApp.
import { formatGel } from "@mandati/shared";
import type { Order, OrderStatus, Rail } from "@mandati/shared";
import { ServiceError } from "../../../lib/api.ts";
import type { Client } from "../../../lib/api.ts";
import type { MandateView } from "../../../lib/contracts.ts";

export type Load<T> =
  | { state: "loading" }
  | { state: "error"; message: string; notFound?: boolean }
  | { state: "ok"; data: T };

export function describeError(e: unknown, what: "mandate" | "payments" | "approvals"): string {
  if (e instanceof ServiceError) {
    if (e.kind === "down") return e.code === "SERVICE_TIMEOUT" ? "The Gateway did not answer in time." : "The Gateway is not reachable.";
    if (e.kind === "shape") return "The Gateway sent an unexpected response.";
    if (e.status === 404) {
      if (what === "mandate") return "This mandate is not known to the Gateway.";
      return what === "approvals" ? "An approval was not found on the Gateway." : "No payments found for this mandate.";
    }
    return `The Gateway refused the request (${e.code}).`;
  }
  return "Something went wrong.";
}

/** The Gateway does not know this id (404), as opposed to being down or refusing. */
export function isNotFound(e: unknown): boolean {
  return e instanceof ServiceError && e.kind === "api" && e.status === 404;
}

export const RAIL_CHIP: Record<Rail, string> = { tbc: "Bank", solana: "Solana" };

export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: "ok" | "wait" | "muted" | "bad" }> = {
  pending_approval: { label: "Waiting for approval", tone: "wait" },
  authorized: { label: "Authorized", tone: "ok" },
  held: { label: "On hold", tone: "ok" },
  captured: { label: "Paid", tone: "ok" },
  released: { label: "Released", tone: "muted" },
  refunded: { label: "Refunded", tone: "muted" },
  blocked: { label: "Blocked", tone: "bad" },
  failed: { label: "Failed", tone: "bad" },
};

export const MANDATE_STATUS: Record<MandateView["status"], string> = { active: "Active", revoked: "Revoked", expired: "Expired" };

/** "kutaisi-grocery" -> "Kutaisi grocery". Formatting only; the id comes from the Gateway. */
export function merchantName(merchantId: string): string {
  const s = merchantId.replace(/-/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function maskId(id: string): string {
  return `•••• ${id.slice(-4)}`;
}

export type WalletModel = {
  mandateId: string;
  owner: string;
  status: MandateView["status"];
  statusLabel: string;
  budgetTetri: number;
  spentTetri: number;
  heldTetri: number;
  remainingTetri: number;
  stepUpTetri: number;
  categories: string[];
  rails: Rail[];
  merchants: string[] | null;
  deliveryCity: string | null;
  expiresAt: string;
};

export function toWalletModel(view: MandateView): WalletModel {
  const m = view.signed.mandate;
  return {
    mandateId: m.id,
    owner: m.principal.displayName,
    status: view.status,
    statusLabel: MANDATE_STATUS[view.status],
    budgetTetri: m.budgetTetri,
    spentTetri: view.spentTetri,
    heldTetri: view.heldTetri,
    remainingTetri: view.remainingBudgetTetri,
    stepUpTetri: m.stepUpAboveTetri,
    categories: [...m.allowedCategories],
    rails: [...m.rails],
    merchants: m.allowedMerchants ? [...m.allowedMerchants] : null,
    deliveryCity: m.deliveryCity ?? null,
    expiresAt: m.expiresAt,
  };
}

export type PaymentRow = {
  id: string;
  merchant: string;
  amount: string;
  amountTetri: number;
  rail: Rail;
  railLabel: string;
  status: OrderStatus;
  statusLabel: string;
  tone: "ok" | "wait" | "muted" | "bad";
  createdAt: string;
  label: string;
};

/** Newest first. */
export function toPaymentRows(orders: readonly Order[]): PaymentRow[] {
  return [...orders]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))
    .map((o) => {
      const st = ORDER_STATUS[o.status];
      const merchant = merchantName(o.merchantId);
      const amount = formatGel(o.amountTetri);
      return {
        id: o.id,
        merchant,
        amount,
        amountTetri: o.amountTetri,
        rail: o.rail,
        railLabel: RAIL_CHIP[o.rail],
        status: o.status,
        statusLabel: st.label,
        tone: st.tone,
        createdAt: o.createdAt,
        label: `${merchant}, ${amount}, ${st.label}, ${RAIL_CHIP[o.rail]}`,
      };
    });
}

export async function loadWallet(client: Client, mandateId: string): Promise<Load<WalletModel>> {
  try {
    return { state: "ok", data: toWalletModel(await client.getMandate(mandateId)) };
  } catch (e) {
    return { state: "error", message: describeError(e, "mandate"), ...(isNotFound(e) ? { notFound: true } : {}) };
  }
}

export async function loadPayments(client: Client, mandateId: string): Promise<Load<PaymentRow[]>> {
  try {
    return { state: "ok", data: toPaymentRows(await client.listOrders(mandateId)) };
  } catch (e) {
    return { state: "error", message: describeError(e, "payments") };
  }
}

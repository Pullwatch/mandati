// Approvals for the phone, read-only. There is no list endpoint: pending approvals come from the mandate's
// orders (GET /orders, approvalId set) and GET /approvals/:id. Deciding happens in Telegram only: the web
// app's proxy refuses POST /approvals/:id/decide by design (approver-bot is the only caller).
import { formatGel } from "@mandati/shared";
import type { Approval, Order, ReasonCode } from "@mandati/shared";
import type { Client } from "../../../lib/api.ts";
import type { Load } from "./live.ts";
import { describeError, merchantName } from "./live.ts";

export const REASON_TEXT: Partial<Record<ReasonCode, string>> = {
  ABOVE_STEP_UP_THRESHOLD: "Above your approval limit",
  PRICE_CHANGED: "Price changed since the plan",
  INJECTION_FLAGGED: "Suspicious shop text",
  APPROVAL_DENIED: "You denied it",
  APPROVAL_EXPIRED: "Approval expired",
};

export type ApprovalItem = {
  id: string;
  orderId: string;
  merchant: string;
  amount: string;
  reasons: string[];
  status: Approval["status"];
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  result: string | null;
  label: string;
};

/** What happened after the decision, from the approval and its order. */
export function resultText(approval: Approval, order: Order | undefined): string | null {
  if (approval.status === "pending") return null;
  if (approval.status === "denied") return "Denied · payment blocked";
  if (approval.status === "expired") return "Expired · payment blocked";
  switch (order?.status) {
    case "held":
      return "Approved · payment on hold";
    case "captured":
      return "Approved · paid";
    case "authorized":
      return "Approved · sent to the rail";
    case "blocked":
      return "Approved, but the rules blocked it";
    case "failed":
      return "Approved, but the rail failed";
    default:
      return "Approved";
  }
}

export function toApprovalItem(approval: Approval, order: Order | undefined): ApprovalItem {
  const merchant = merchantName(approval.merchantId);
  const amount = formatGel(approval.amountTetri);
  const reasons = approval.reasons.map((r) => REASON_TEXT[r.code] ?? r.message);
  const result = resultText(approval, order);
  return {
    id: approval.id,
    orderId: approval.orderId,
    merchant,
    amount,
    reasons,
    status: approval.status,
    createdAt: approval.createdAt,
    expiresAt: approval.expiresAt,
    decidedAt: approval.decidedAt ?? null,
    result,
    label: `${merchant}, ${amount}, ${result ?? "waiting for your approval"}`,
  };
}

/** Pending first (oldest first: it expires soonest), then decided (newest decision first). */
export function sortApprovals(items: ApprovalItem[]): ApprovalItem[] {
  const pending = items.filter((i) => i.status === "pending").sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const done = items
    .filter((i) => i.status !== "pending")
    .sort((a, b) => Date.parse(b.decidedAt ?? b.createdAt) - Date.parse(a.decidedAt ?? a.createdAt));
  return [...pending, ...done];
}

/** Approvals that were pending in `prev` and are decided in `next`: shown as a result banner. */
export function newlyDecided(prev: readonly ApprovalItem[], next: readonly ApprovalItem[]): ApprovalItem[] {
  const wasPending = new Set(prev.filter((i) => i.status === "pending").map((i) => i.id));
  return next.filter((i) => i.status !== "pending" && wasPending.has(i.id));
}

export async function loadApprovals(client: Client, mandateId: string): Promise<Load<ApprovalItem[]>> {
  try {
    const orders = (await client.listOrders(mandateId)).filter((o) => o.approvalId);
    const approvals = await Promise.all(orders.map((o) => client.getApproval(o.approvalId as string)));
    const byOrder = new Map(orders.map((o) => [o.id, o]));
    return { state: "ok", data: sortApprovals(approvals.map((a) => toApprovalItem(a, byOrder.get(a.orderId)))) };
  } catch (e) {
    return { state: "error", message: describeError(e, "approvals") };
  }
}

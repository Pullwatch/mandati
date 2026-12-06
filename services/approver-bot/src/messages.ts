// Georgian user-facing templates (fixed text, no LLM).
import { formatGel } from "@mandati/shared";
import type { Approval, ReasonCode } from "@mandati/shared";

const REASON_KA: Partial<Record<ReasonCode, string>> = {
  ABOVE_STEP_UP_THRESHOLD: "თანხა აღემატება დასტურის ზღვარს",
  CUMULATIVE_STEP_UP_THRESHOLD: "ბოლო გადახდების ჯამი აღემატება დასტურის ზღვარს",
  PRICE_CHANGED: "ფასი შეიცვალა ან ვერ გადამოწმდა",
};

export function tbilisiTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("ka-GE", { timeZone: "Asia/Tbilisi", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function approvalText(a: Approval): string {
  const reasons = [...new Set(a.reasons.map((r) => REASON_KA[r.code] ?? "საჭიროებს შემოწმებას"))];
  return [
    "🛒 გადახდას სჭირდება თქვენი დასტური",
    `მაღაზია: ${a.merchantId}`,
    `თანხა: ${formatGel(a.amountTetri)}`,
    `მიზეზი: ${reasons.join("; ")}`,
    `ვადა: ${tbilisiTime(a.expiresAt)}-მდე (თბილისის დრო)`,
    `შეკვეთა: ${a.orderId}`,
  ].join("\n");
}

export const BUTTON_APPROVE = "✅ დადასტურება";
export const BUTTON_DENY = "❌ უარყოფა";

export type Outcome = "approved" | "denied" | "expired" | "already" | "blocked_after_approval" | "rail_failed" | "error";

export const OUTCOME_KA: Record<Outcome, string> = {
  approved: "✅ დადასტურებულია. გადახდა გაგრძელდა.",
  denied: "❌ უარყოფილია. გადახდა შეჩერდა.",
  expired: "⌛ ვადა გავიდა. გადახდა შეჩერდა.",
  already: "ეს მოთხოვნა უკვე გადაწყვეტილია.",
  blocked_after_approval: "⛔ დადასტურდა, მაგრამ ლიმიტმა გადახდა დაბლოკა.",
  rail_failed: "⚠️ დადასტურდა, მაგრამ ბანკმა გადახდა ვერ შეასრულა.",
  error: "⚠️ Gateway მიუწვდომელია. სცადეთ ხელახლა.",
};

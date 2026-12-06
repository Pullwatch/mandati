// Audit log for the phone: GET /audit (the hash chain) and GET /audit/verify (the Gateway's check). The chain is
// also re-checked on this phone with the shared verifier, so the result does not rest on the Gateway alone.
import { formatGel, verifyAuditChain } from "@mandati/shared";
import type { AuditEntry, ChainCheck } from "@mandati/shared";
import type { Client } from "../../../lib/api.ts";
import type { AuditResult } from "../../../lib/contracts.ts";
import type { Load } from "./live.ts";
import { describeError, merchantName } from "./live.ts";

export const AUDIT_TYPE: Record<AuditEntry["type"], string> = {
  "mandate.registered": "Mandate signed",
  "mandate.revoked": "Mandate revoked",
  "payment.decided": "Payment decided",
  "approval.requested": "Approval requested",
  "approval.decided": "Approval decided",
  "rail.held": "Bank hold placed",
  "rail.captured": "Payment captured",
  "rail.released": "Hold released",
  "rail.refunded": "Refunded",
  "rail.failed": "Rail failed",
  "injection.flagged": "Shop text flagged",
};

export const CHECK_REASON: Record<string, string> = {
  schema: "the entry is malformed",
  "seq gap": "an entry is missing or out of order",
  "prevHash mismatch": "it does not link to the entry before it",
  "hash mismatch": "its content was changed after it was written",
};

export type AuditRow = { seq: number; type: string; at: string; summary: string; hash: string };
export type AuditModel = { rows: AuditRow[]; entries: AuditEntry[] };

const str = (v: unknown) => (typeof v === "string" ? v : null);
const tetri = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? formatGel(v) : null);

/** One readable line from the entry's payload. Only known fields; raw shop text is never shown. */
export function summarize(e: AuditEntry): string {
  const p = e.payload;
  const merchant = str(p.merchantId) ? merchantName(str(p.merchantId) as string) : null;
  const amount = tetri(p.amountTetri);
  const parts: (string | null)[] = (() => {
    switch (e.type) {
      case "mandate.registered":
        return ["Starts the chain"];
      case "payment.decided":
        return [str(p.decision), amount, merchant];
      case "approval.requested":
        return [amount, merchant];
      case "approval.decided":
        return [str(p.status), str(p.decidedBy)?.startsWith("telegram:") ? "in Telegram" : null];
      case "injection.flagged":
        return [merchant, str(p.field)];
      default:
        return [amount, merchant];
    }
  })();
  return parts.filter(Boolean).join(" · ");
}

export function toAuditModel(entries: AuditEntry[]): AuditModel {
  return {
    entries,
    rows: entries.map((e) => ({ seq: e.seq, type: AUDIT_TYPE[e.type], at: e.at, summary: summarize(e), hash: e.hash.slice(0, 10) })),
  };
}

export async function loadAudit(client: Client, mandateId: string): Promise<Load<AuditModel>> {
  try {
    return { state: "ok", data: toAuditModel(await client.listAudit(mandateId)) };
  } catch (e) {
    return { state: "error", message: describeError(e, "mandate") };
  }
}

export type VerifyResult =
  | { state: "error"; message: string }
  | { state: "done"; gateway: AuditResult; local: ChainCheck | "unavailable"; entries: number };

export async function verifyAudit(client: Client, mandateId: string, entries: readonly AuditEntry[]): Promise<VerifyResult> {
  let gateway: AuditResult;
  try {
    gateway = await client.verifyAudit(mandateId);
  } catch (e) {
    return { state: "error", message: describeError(e, "mandate") };
  }
  let local: ChainCheck | "unavailable";
  try {
    local = await verifyAuditChain(entries);
  } catch {
    local = "unavailable"; // WebCrypto needs localhost or HTTPS
  }
  return { state: "done", gateway, local, entries: entries.length };
}

/** First broken entry from either check, if any. */
export function brokenSeq(r: VerifyResult | null): number | null {
  if (!r || r.state !== "done") return null;
  const seqs = [r.gateway.ok ? null : r.gateway.seq, r.local !== "unavailable" && !r.local.ok ? r.local.seq : null].filter((s): s is number => s !== null);
  return seqs.length ? Math.min(...seqs) : null;
}

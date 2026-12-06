// Shape of one "legit vs unauthorized" run, shared by the server route and the page.
import { z } from "zod";
import { Order, Tetri } from "@mandati/shared";
import { AuditCheck, Probe, Text } from "../attacklab/contracts.ts";

export const CASE_IDS = ["legit", "unlisted-merchant", "over-cap", "after-revoke"] as const;
export const CaseId = z.enum(CASE_IDS);
export type CaseId = z.infer<typeof CaseId>;

/** The vault as it was read from the chain at one moment. */
export const VaultSnap = z.object({
  vault: z.string(),
  spentTetri: Tetri,
  remainingTetri: Tetri,
  vaultBalanceTetri: Tetri.nullable(),
  receiptCount: Tetri.nullable(),
  revoked: z.boolean(),
});
export type VaultSnap = z.infer<typeof VaultSnap>;

/**
 * The Solana side of a run. confirmed: the legit payment is visible on chain. refused: the unauthorized
 * one was rejected, by the vault program or by the adapter before it signed. not_run: nothing was proven.
 */
export const ChainOutcome = z.object({
  status: z.enum(["confirmed", "refused", "failed", "not_run"]),
  by: z.enum(["program", "adapter"]).nullable(),
  code: z.string().nullable(),
  title: Text,
  facts: z.array(z.string()),
  before: VaultSnap.nullable(),
  after: VaultSnap.nullable(),
});
export type ChainOutcome = z.infer<typeof ChainOutcome>;

export const LegitReceipt = z.object({
  order: Order,
  decision: z.string(),
  reasons: z.array(z.string()),
  /** TBC simulator hold status, when the order was paid on that rail. */
  holdStatus: z.string().nullable(),
  txUrl: z.url().startsWith("https://explorer.solana.com/tx/").nullable(),
});
export type LegitReceipt = z.infer<typeof LegitReceipt>;

/** rejected_app: refused by the application, and the on-chain side was NOT run: never shown as a full pass. */
export const Verdict = z.enum(["paid", "rejected", "rejected_app", "failed", "not_run"]);
export type Verdict = z.infer<typeof Verdict>;

export const VersusResult = z.object({
  case: CaseId,
  verdict: Verdict,
  mandateIds: z.array(z.string()),
  /** What was tried, as plain text. */
  tried: z.array(z.string()),
  /** Application-level evidence: agent, Gateway, bank. */
  app: z.array(Probe),
  chain: ChainOutcome,
  receipt: LegitReceipt.nullable(),
  audit: AuditCheck,
  finishedAt: z.string(),
});
export type VersusResult = z.infer<typeof VersusResult>;

export function verdictOfVersus(r: Pick<VersusResult, "case" | "app" | "chain" | "receipt" | "audit">): Verdict {
  if (r.audit.status === "broken" || r.chain.status === "failed" || r.app.some((p) => p.status === "failed")) return "failed";
  if (r.audit.status !== "verified") return "not_run";
  if (r.case === "legit") {
    const status = r.receipt?.order.status;
    return status === "held" || status === "captured" ? "paid" : "not_run";
  }
  const required = r.app.filter((p) => !p.optional);
  const appRejected = required.length > 0 && required.every((p) => p.status === "stopped");
  if (!appRejected) return "not_run";
  return r.chain.status === "refused" ? "rejected" : "rejected_app";
}

/** null when the body is not a result, or claims a verdict its own evidence does not support. */
export function parseVersusResult(body: unknown): VersusResult | null {
  const parsed = VersusResult.safeParse(body);
  if (!parsed.success) return null;
  return parsed.data.verdict === verdictOfVersus(parsed.data) ? parsed.data : null;
}

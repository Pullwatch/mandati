// What the screens do. A session signed against the real Gateway only ever reads real data; mock data is
// used for sessions born in mock mode, and for a clearly labelled sample run while the agent is down.
import { mandateHash } from "@mandati/shared";
import type { Approval, Order, ReasonCode } from "@mandati/shared";
import { ServiceError, createClient } from "./api.ts";
import type { AuditResult, MandateView, RunStatus } from "./contracts.ts";
import { signDraft } from "./mandate.ts";
import type { MandateDraft } from "./mandate.ts";
import { createMockRun, mockMandateView, mockOrders, mockRunStatus, mockVerifyAudit } from "./mock.ts";
import type { MockRun } from "./mock.ts";
import { setSession } from "./session.ts";
import type { Session } from "./session.ts";

export const api = createClient();

export const isDown = (e: unknown): boolean => e instanceof ServiceError && e.kind === "down";

export async function signAndRegister(draft: MandateDraft): Promise<void> {
  const signed = await signDraft(draft);
  const base = { signed, revokedAt: null, mockRuns: [], run: null };
  try {
    await api.health("gateway");
  } catch (e) {
    if (!isDown(e)) throw e;
    setSession({ ...base, source: "mock", mandateHash: await mandateHash(signed.mandate) });
    return;
  }
  const registered = await api.registerMandate(signed);
  setSession({ ...base, source: "live", mandateHash: registered.mandateHash });
}

export async function loadMandate(s: Session): Promise<MandateView> {
  if (s.source === "mock") return mockMandateView(s.signed, s.mockRuns, s.revokedAt);
  return api.getMandate(s.signed.mandate.id);
}

export async function revoke(s: Session): Promise<void> {
  if (s.source === "mock") setSession({ ...s, revokedAt: new Date().toISOString() });
  else await api.revokeMandate(s.signed.mandate.id);
}

export async function startRun(s: Session, request: string): Promise<void> {
  if (s.source === "live") {
    try {
      const created = await api.startRun(s.signed.mandate.id, request);
      setSession({ ...s, run: { runId: created.runId, source: "live", request } });
      return;
    } catch (e) {
      if (!isDown(e)) throw e;
    }
  }
  const run = createMockRun(s.signed);
  setSession({ ...s, mockRuns: [...s.mockRuns, run].slice(-5), run: { runId: run.runId, source: "mock", request } });
}

export async function loadRun(s: Session): Promise<RunStatus | null> {
  if (!s.run) return null;
  if (s.run.source === "live") return api.getRun(s.run.runId);
  const run = s.mockRuns.find((r) => r.runId === s.run!.runId);
  return run ? mockRunStatus(s.signed, run, s.revokedAt) : null;
}

export function answerMockApproval(s: Session, runId: string, approval: Exclude<MockRun["approval"], "pending">): void {
  setSession({ ...s, mockRuns: s.mockRuns.map((r) => (r.runId === runId ? { ...r, approval } : r)) });
}

export type Receipt = {
  order: Order;
  reasons: ReasonCode[];
  approval: Approval | null;
  /** Bank hold status from the TBC simulator, when it answers. */
  holdStatus: string | null;
  mockRunId: string | null;
};

export type Receipts = { receipts: Receipt[]; vaultUrl: string | null };

const optional = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

export async function loadReceipts(s: Session): Promise<Receipts> {
  const m = s.signed.mandate;
  if (s.source === "mock") {
    const receipts = s.mockRuns.flatMap((run) =>
      mockOrders(s.signed, run, s.revokedAt).map<Receipt>((order) => ({
        order,
        reasons: order.decision === "STEP_UP" ? ["ABOVE_STEP_UP_THRESHOLD"] : [],
        approval: null,
        holdStatus: null,
        mockRunId: run.runId,
      })),
    );
    return { receipts: receipts.reverse(), vaultUrl: null };
  }
  const [orders, log, vault] = await Promise.all([
    api.listOrders(m.id),
    optional(api.listAudit(m.id)),
    m.rails.includes("solana") ? optional(api.getVault(m.id)) : null,
  ]);
  const receipts = await Promise.all(
    orders.map(async (order): Promise<Receipt> => {
      const decided = log?.filter((e) => e.type === "payment.decided" && e.refId === order.id).at(-1);
      const reasons = Array.isArray(decided?.payload.reasons) ? (decided.payload.reasons as ReasonCode[]) : [];
      return {
        order,
        reasons,
        approval: order.status === "pending_approval" && order.approvalId ? await optional(api.getApproval(order.approvalId)) : null,
        holdStatus: order.rail === "tbc" && order.railRef ? ((await optional(api.getHold(order.railRef)))?.status ?? null) : null,
        mockRunId: null,
      };
    }),
  );
  receipts.sort((a, b) => b.order.createdAt.localeCompare(a.order.createdAt));
  return { receipts, vaultUrl: vault?.explorer ?? null };
}

export async function verifyLog(s: Session): Promise<AuditResult> {
  if (s.source === "mock") return mockVerifyAudit(s.signed, s.mockRuns, s.revokedAt);
  return api.verifyAudit(s.signed.mandate.id);
}

/** A real Solana signature, devnet. Never built for mock data. */
export function solanaTxUrl(order: Order, source: Session["source"]): string | null {
  if (source !== "live" || order.rail !== "solana" || !order.railRef) return null;
  return /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(order.railRef) ? `https://explorer.solana.com/tx/${order.railRef}?cluster=devnet` : null;
}

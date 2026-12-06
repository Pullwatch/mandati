// SERVER ONLY (used by /api/demo/press). Stands in for the Telegram button during Demo Mode, and only
// then: the approver bot must be in mock mode and the mandate must carry the signed demo marker. The
// marker is inside the signature, so it cannot be added to someone's mandate afterwards.
import { z } from "zod";
import { Approval, ApprovalId } from "@mandati/shared";
import { Health, MandateView } from "./contracts.ts";
import { isDemoNote } from "./demo.ts";
import { statusUrls } from "./status.ts";
import type { StatusUrls } from "./status.ts";

export const PressBody = z.object({ approvalId: ApprovalId, approve: z.boolean() }).strict();

export type PressResult = { status: number; body: unknown };

const refuse = (status: number, code: string, message: string): PressResult => ({ status, body: { error: { code, message } } });

export async function pressForDemo(
  press: z.infer<typeof PressBody>,
  urls: StatusUrls = statusUrls(),
  doFetch: typeof fetch = fetch,
  /** The mock button asks for it when set. Server environment only: it is never sent to the browser. */
  approverToken: string | undefined = process.env.APPROVER_TOKEN?.trim() || undefined,
): Promise<PressResult> {
  const call = async (url: string, init?: RequestInit) => {
    const res = await doFetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000), ...init });
    return { ok: res.ok, status: res.status, json: (await res.json().catch(() => undefined)) as unknown };
  };
  try {
    const bot = Health.safeParse((await call(`${urls.approver}/health`)).json);
    if (!bot.success) return refuse(502, "SERVICE_DOWN", "approver-bot is not reachable");
    if (bot.data.mode !== "mock") return refuse(409, "REAL_TELEGRAM", "a real Telegram bot is connected: answer there");
    const found = await call(`${urls.gateway}/approvals/${press.approvalId}`);
    const approval = Approval.safeParse(found.json);
    if (!found.ok || !approval.success) return refuse(404, "APPROVAL_NOT_FOUND", "the Gateway does not know this approval");
    const mandate = MandateView.safeParse((await call(`${urls.gateway}/mandates/${approval.data.mandateId}`)).json);
    if (!mandate.success || !isDemoNote(mandate.data.signed.mandate.note)) {
      return refuse(403, "NOT_A_DEMO_MANDATE", "only approvals of Demo Mode mandates can be pressed here");
    }
    const headers = { "content-type": "application/json", ...(approverToken ? { "x-approver-token": approverToken } : {}) };
    const pressed = await call(`${urls.approver}/dev/press`, { method: "POST", headers, body: JSON.stringify(press) });
    if (!pressed.ok) return refuse(502, "PRESS_FAILED", `approver-bot answered ${pressed.status}`);
    return { status: 200, body: pressed.json };
  } catch {
    return refuse(502, "SERVICE_DOWN", "the Gateway or approver-bot is not reachable");
  }
}

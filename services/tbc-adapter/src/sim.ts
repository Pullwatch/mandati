// MOCK bank: the same tpay client pointed at services/tbc-sim, with the simulator's public mock credentials.
// TBC_* secrets from the environment are never read or sent in this mode.
import { createTpayRail } from "./client.ts";
import { TbcError } from "./types.ts";
import type { Payment, TbcRail } from "./types.ts";

const SIM_CREDENTIALS = { clientId: "sim-client", clientSecret: "sim-secret", apiKey: "sim-apikey" };

export type SimHold = {
  holdId: string;
  orderId: string;
  mandateId: string;
  amountTetri: number;
  capturedTetri: number;
  refundedTetri: number;
  status: "held" | "captured" | "released" | "refunded";
  payId: string | null;
};

export type SimRail = TbcRail & {
  /** Stands in for the customer approving on the bank's page. */
  simulateApproval(payId: string, cardNumber?: string): Promise<Payment>;
  /** Simulator-only calls for holds the Gateway places directly (POST /holds). Real TBC has neither. */
  listHolds(mandateId?: string): Promise<SimHold[]>;
  releaseHold(holdId: string): Promise<void>;
};

export function createSimRail(opts: { baseUrl: string; fetch?: typeof fetch; now?: () => Date }): SimRail {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl.replace(/\/$/, "");
  const rail = createTpayRail({ mode: "sim", credentials: SIM_CREDENTIALS, ...opts });

  async function sim(path: string, body?: unknown): Promise<any> {
    const init: RequestInit = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new TbcError(502, "BANK_UNREACHABLE", `simulator unreachable for ${path}`);
    }
    const json: any = await res.json().catch(() => null);
    if (!res.ok) throw new TbcError(res.status, String(json?.error?.code ?? "BANK_ERROR"), `simulator answered ${res.status} for ${path}`);
    return json;
  }

  return {
    ...rail,
    async simulateApproval(payId, cardNumber) {
      await sim(`/sim/payments/${encodeURIComponent(payId)}/approve`, cardNumber ? { cardNumber } : {});
      return rail.status(payId);
    },
    async listHolds(mandateId) {
      const json = await sim(`/holds${mandateId ? `?mandateId=${encodeURIComponent(mandateId)}` : ""}`);
      return json.holds as SimHold[];
    },
    async releaseHold(holdId) {
      await sim(`/holds/${encodeURIComponent(holdId)}/release`, {});
    },
  };
}

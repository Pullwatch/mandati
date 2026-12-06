// The Gateway's public API only (docs/API.md).
import { z } from "zod";
import { Order } from "@mandati/shared";

export type RailEventName = "held" | "captured" | "released" | "refunded" | "failed";
export type RailEvent = { orderId: string; rail: "tbc"; event: RailEventName; railRef: string; amountTetri: number; at: string; detail?: string };

const MandateSummary = z.object({ status: z.enum(["active", "revoked", "expired"]) });

export function createGatewayClient(opts: { baseUrl: string; fetch?: typeof fetch }) {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl.replace(/\/$/, "");

  async function request(path: string, init: RequestInit = {}) {
    const res = await doFetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) });
    return { status: res.status, ok: res.ok, json: (await res.json().catch(() => null)) as any };
  }

  async function read<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
    const res = await request(path);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`gateway answered ${res.status} for ${path}`);
    return schema.parse(res.json);
  }

  return {
    mandate: (id: string) => read(`/mandates/${encodeURIComponent(id)}`, MandateSummary),
    order: (id: string) => read(`/orders/${encodeURIComponent(id)}`, Order),
    orders: async (mandateId: string) => (await read(`/orders?mandateId=${encodeURIComponent(mandateId)}`, z.array(Order))) ?? [],
    async railEvent(event: RailEvent): Promise<{ ok: boolean; problem?: string }> {
      const res = await request("/rail-events", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event) });
      if (res.status >= 500) throw new Error(`gateway answered ${res.status} for /rail-events`);
      return res.ok ? { ok: true } : { ok: false, problem: `${res.status} ${res.json?.error?.code ?? ""}`.trim() };
    },
  };
}

export type GatewayClient = ReturnType<typeof createGatewayClient>;

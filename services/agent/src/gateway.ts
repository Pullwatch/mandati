// The agent's only way to the money: the Gateway's public API (docs/API.md). It never calls a rail,
// never registers or revokes a mandate and never decides an approval.
import { z } from "zod";
import { Decision, Order, SignedMandate, Tetri } from "@mandati/shared";
import type { PaymentRequest } from "@mandati/shared";

const MandateView = z.object({
  signed: SignedMandate,
  status: z.enum(["active", "revoked", "expired"]),
  remainingBudgetTetri: Tetri,
});
export type MandateView = z.infer<typeof MandateView>;

export type GatewayClient = ReturnType<typeof gatewayClient>;

export function gatewayClient(baseUrl: string, fetchFn: typeof fetch = fetch) {
  const base = baseUrl.replace(/\/+$/, "");

  async function call<T>(schema: z.ZodType<T>, path: string, body?: unknown): Promise<T | null> {
    const res = await fetchFn(`${base}${path}`, {
      ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      // Authorize waits for the rail; devnet can take a while.
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
      throw new Error(`Gateway answered ${res.status} ${err?.error?.code ?? ""}`.trim());
    }
    return schema.parse(await res.json());
  }

  const found = <T>(value: T | null, what: string): T => {
    if (value === null) throw new Error(`Gateway does not know ${what}`);
    return value;
  };

  return {
    /** null = unknown mandate. */
    getMandate: (mandateId: string) => call(MandateView, `/mandates/${encodeURIComponent(mandateId)}`),
    authorize: async (req: PaymentRequest) => found(await call(Decision, "/payments/authorize", req), "this payment"),
    getOrder: async (orderId: string) => found(await call(Order, `/orders/${encodeURIComponent(orderId)}`), orderId),
  };
}

// Outbound calls to the payment rails and the approver bot (shapes per docs/API.md).
import type { Approval, Order } from "@mandati/shared";

export type RailResult = { ok: true; status: "held" | "captured"; railRef: string } | { ok: false; detail: string };

export interface Outbound {
  /** Lock #1 / #2 setup when a mandate is registered. Best effort: failures are logged, not fatal. */
  registerCaps(args: { mandateId: string; mandateHash: string; budgetTetri: number; expiresAt: string; rails: string[]; allowedMerchants?: string[] }): Promise<void>;
  /** Revoke the mandate on the rails too. Solana: the owner revokes the vault on-chain and the rest is refunded.
   *  TBC sim has no cap-release endpoint. Best effort: failures are logged, not fatal. */
  revokeRails(args: { mandateId: string; rails: string[] }): Promise<void>;
  /** TBC: place a hold. Solana: pay through the vault. */
  pay(order: Order): Promise<RailResult>;
  notifyApprover(approval: Approval): Promise<void>;
}

export type OutboundUrls = { tbc: string; solana: string; approver: string };

export const DEFAULT_URLS: OutboundUrls = {
  tbc: "http://localhost:4100",
  solana: "http://localhost:4300",
  approver: "http://localhost:4600",
};

async function post(url: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function httpOutbound(urls: OutboundUrls = DEFAULT_URLS): Outbound {
  return {
    async registerCaps(a) {
      if (a.rails.includes("tbc")) {
        await post(`${urls.tbc}/caps`, { mandateId: a.mandateId, capTetri: a.budgetTetri, expiresAt: a.expiresAt }).catch((e) =>
          console.warn(`[gateway] tbc /caps failed for ${a.mandateId}: ${errText(e)}`),
        );
      }
      if (a.rails.includes("solana")) {
        await post(`${urls.solana}/vaults`, {
          mandateId: a.mandateId,
          mandateHash: a.mandateHash,
          budgetTetri: a.budgetTetri,
          expiresAt: a.expiresAt,
          allowedMerchants: a.allowedMerchants ?? [],
        }).catch((e) => console.warn(`[gateway] solana /vaults failed for ${a.mandateId}: ${errText(e)}`));
      }
    },

    async revokeRails(a) {
      if (!a.rails.includes("solana")) return;
      const res = await post(`${urls.solana}/vaults/${encodeURIComponent(a.mandateId)}/revoke`, {}).catch((e) => ({ status: 0, json: { error: errText(e) } }));
      if (res.status >= 300 || res.status === 0) console.warn(`[gateway] solana revoke failed for ${a.mandateId}: ${res.status} ${JSON.stringify(res.json)}`);
    },

    async pay(order) {
      try {
        if (order.rail === "tbc") {
          const { status, json } = await post(`${urls.tbc}/holds`, {
            orderId: order.id,
            mandateId: order.mandateId,
            merchantId: order.merchantId,
            amountTetri: order.amountTetri,
            idempotencyKey: order.id,
          });
          if (status >= 300 || typeof json.holdId !== "string") return { ok: false, detail: `tbc ${status} ${JSON.stringify(json)}` };
          return { ok: true, status: "held", railRef: json.holdId };
        }
        const { status, json } = await post(`${urls.solana}/payments`, {
          orderId: order.id,
          mandateId: order.mandateId,
          merchantId: order.merchantId,
          amountTetri: order.amountTetri,
        });
        if (status >= 300 || typeof json.signature !== "string") return { ok: false, detail: `solana ${status} ${JSON.stringify(json)}` };
        return { ok: true, status: "captured", railRef: json.signature };
      } catch (e) {
        return { ok: false, detail: `${order.rail} unreachable: ${errText(e)}` };
      }
    },

    async notifyApprover(approval) {
      await post(`${urls.approver}/notify`, approval).catch((e) =>
        console.warn(`[gateway] approver /notify failed for ${approval.id}: ${errText(e)}`),
      );
    },
  };
}

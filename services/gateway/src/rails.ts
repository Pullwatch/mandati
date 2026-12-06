// Outbound calls to the payment rails and the approver bot (shapes per docs/API.md).
import { z } from "zod";
import type { Approval, Order } from "@mandati/shared";
import type { RevocationRails } from "./revocation.ts";

export type RailResult = { ok: true; status: "held" | "captured"; railRef: string } | { ok: false; detail: string };

export interface Outbound extends RevocationRails {
  /** Lock #1 / #2 setup when a mandate is registered. Best effort: failures are logged, not fatal.
   * The one answer that is reported back: somebody else holds the mandate's vault address. */
  registerCaps(args: { mandateId: string; mandateHash: string; budgetTetri: number; expiresAt: string; rails: string[]; allowedMerchants?: string[] }): Promise<void | { vaultAddressTaken?: { vault: string | null } }>;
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
const errCode = (json: Record<string, unknown>) => String((json.error as { code?: unknown } | undefined)?.code ?? "");

const BankHolds = z.object({
  holds: z.array(
    z.object({
      holdId: z.string().min(1),
      orderId: z.string(),
      mandateId: z.string(),
      amountTetri: z.number().int().nonnegative(),
      capturedTetri: z.number().int().nonnegative(),
      status: z.enum(["held", "captured", "released", "refunded"]),
    }),
  ),
});

export function httpOutbound(urls: OutboundUrls = DEFAULT_URLS): Outbound {
  return {
    async registerCaps(a) {
      if (a.rails.includes("tbc")) {
        await post(`${urls.tbc}/caps`, { mandateId: a.mandateId, capTetri: a.budgetTetri, expiresAt: a.expiresAt }).catch((e) =>
          console.warn(`[gateway] tbc /caps failed for ${a.mandateId}: ${errText(e)}`),
        );
      }
      if (a.rails.includes("solana")) {
        const made = await post(`${urls.solana}/vaults`, {
          mandateId: a.mandateId,
          mandateHash: a.mandateHash,
          budgetTetri: a.budgetTetri,
          expiresAt: a.expiresAt,
          allowedMerchants: a.allowedMerchants ?? [],
        }).catch((e) => console.warn(`[gateway] solana /vaults failed for ${a.mandateId}: ${errText(e)}`));
        if (made && made.status === 409 && errCode(made.json) === "VAULT_ADDRESS_TAKEN") {
          const vault = (made.json.error as { details?: { vault?: unknown } }).details?.vault;
          return { vaultAddressTaken: { vault: typeof vault === "string" ? vault : null } };
        }
      }
    },

    // Lock #1. GET /holds is a simulator call; a real bank adapter has to provide the same list.
    async listHolds(mandateId) {
      const res = await fetch(`${urls.tbc}/holds?mandateId=${encodeURIComponent(mandateId)}`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`tbc GET /holds answered ${res.status}`);
      return BankHolds.parse(await res.json()).holds;
    },

    async releaseHold(holdId) {
      const { status, json } = await post(`${urls.tbc}/holds/${encodeURIComponent(holdId)}/release`, {});
      if (status !== 200) throw new Error(`tbc release answered ${status} ${errCode(json)}`);
    },

    // Lock #2: the owner revokes the vault on chain and the rest is refunded.
    async revokeVault(mandateId) {
      const { status, json } = await post(`${urls.solana}/vaults/${encodeURIComponent(mandateId)}/revoke`, {});
      if (status === 200) return { state: "revoked", signature: typeof json.signature === "string" ? json.signature : null };
      if (status === 404 && errCode(json) === "VAULT_NOT_FOUND") return { state: "no_vault" };
      // A stranger holds the address: there is no vault of ours, and there never can be.
      if (status === 409 && errCode(json) === "VAULT_ADDRESS_TAKEN") return { state: "no_vault", permanent: true };
      throw new Error(`solana revoke answered ${status} ${errCode(json)}`);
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

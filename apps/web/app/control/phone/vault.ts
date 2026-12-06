// Solana vault for the phone: solana-adapter GET /vaults/:mandateId (through the web app's proxy), the mandate
// from the Gateway (to check the vault's mandateHash), and the mandate's Solana payments (tx signatures).
import { z } from "zod";
import { Hex64, MerchantId, Tetri, formatGel, mandateHash } from "@mandati/shared";
import type { Order } from "@mandati/shared";
import { ApiError } from "@mandati/shared";
import { HOSTED_DEMO } from "../../../lib/hostedRoutes.ts";
import { ServiceError } from "../../../lib/api.ts";
import type { Client } from "../../../lib/api.ts";
import { Vault } from "../../../lib/contracts.ts";
import type { Load } from "./live.ts";
import { describeError, merchantName, ORDER_STATUS } from "./live.ts";

export const PROGRAM_ID = "7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp";
const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

export function isPubkey(s: string): boolean {
  return B58.test(s) && s.length >= 32 && s.length <= 44;
}
export function isSignature(s: string): boolean {
  return B58.test(s) && s.length >= 64 && s.length <= 88;
}

/** Devnet explorer links, built only from validated base58 (never from a URL a service sent). */
export function explorerAddress(pubkey: string): string | null {
  return isPubkey(pubkey) ? `https://explorer.solana.com/address/${pubkey}?cluster=devnet` : null;
}
export function explorerTx(signature: string): string | null {
  return isSignature(signature) ? `https://explorer.solana.com/tx/${signature}?cluster=devnet` : null;
}

// K2's Vault contract plus the optional fields the adapter also sends.
export const VaultView = Vault.extend({
  mandateHash: Hex64.optional(),
  stepUpAboveTetri: Tetri.optional(),
  merchants: z.array(MerchantId).optional(),
});
export type VaultView = z.infer<typeof VaultView>;

export type ChainPayment = { orderId: string; merchant: string; amount: string; status: string; signature: string | null; txUrl: string | null };

export type VaultModel = {
  programId: string;
  programUrl: string;
  usesSolana: boolean;
  vault: null | {
    address: string;
    addressUrl: string | null;
    budget: string;
    spent: string;
    left: string;
    stepUp: string | null;
    merchants: string[] | null;
    expiresAt: string;
    revoked: boolean;
  };
  /** Why there is no vault, when there is none. */
  missing: string | null;
  /** Does the vault's mandateHash equal the hash of the signed mandate the Gateway holds? */
  hashCheck: "match" | "mismatch" | "unchecked";
  payments: ChainPayment[];
};

type Fetch = typeof globalThis.fetch;

export async function fetchVault(fetchImpl: Fetch, base: string, mandateId: string): Promise<VaultView> {
  let res: Response;
  try {
    res = await fetchImpl(`${base}/solana/vaults/${encodeURIComponent(mandateId)}`, { cache: "no-store" });
  } catch {
    throw new ServiceError("down", "solana", "SERVICE_DOWN", "solana is not reachable", 0);
  }
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const err = ApiError.safeParse(json);
    const code = err.success ? err.data.error.code : "HTTP_ERROR";
    throw new ServiceError(code === "SERVICE_DOWN" || code === "SERVICE_TIMEOUT" ? "down" : "api", "solana", code, `solana answered ${res.status}`, res.status);
  }
  const parsed = VaultView.safeParse(json);
  if (!parsed.success) throw new ServiceError("shape", "solana", "BAD_RESPONSE", "solana sent an unexpected response", res.status);
  return parsed.data;
}

export function describeSolanaError(e: unknown): string {
  if (e instanceof ServiceError) {
    if (e.kind === "down") return "The Solana adapter is not reachable.";
    if (e.kind === "shape") return "The Solana adapter sent an unexpected response.";
    if (e.code === "SOLANA_NOT_CONFIGURED") return "The Solana adapter has no devnet keys on this machine.";
    return `The Solana adapter refused the request (${e.code}).`;
  }
  return "Something went wrong.";
}

export function toChainPayments(orders: readonly Order[]): ChainPayment[] {
  return orders
    .filter((o) => o.rail === "solana")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((o) => {
      const signature = o.railRef && isSignature(o.railRef) ? o.railRef : null;
      return {
        orderId: o.id,
        merchant: merchantName(o.merchantId),
        amount: formatGel(o.amountTetri),
        status: ORDER_STATUS[o.status].label,
        signature,
        txUrl: signature ? explorerTx(signature) : null,
      };
    });
}

async function hashMatches(signed: Parameters<typeof mandateHash>[0], vaultHash: string | undefined): Promise<VaultModel["hashCheck"]> {
  if (!vaultHash) return "unchecked";
  try {
    return (await mandateHash(signed)) === vaultHash ? "match" : "mismatch";
  } catch {
    return "unchecked"; // WebCrypto needs localhost or HTTPS
  }
}

export async function loadVault(client: Client, mandateId: string, opts: { fetch?: Fetch; base?: string } = {}): Promise<Load<VaultModel>> {
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const base = opts.base ?? "/api";
  let view, orders;
  try {
    [view, orders] = await Promise.all([client.getMandate(mandateId), client.listOrders(mandateId)]);
  } catch (e) {
    return { state: "error", message: describeError(e, "mandate") };
  }
  const usesSolana = view.signed.mandate.rails.includes("solana");
  const programUrl = explorerAddress(PROGRAM_ID) as string;
  const payments = toChainPayments(orders);
  const empty = { programId: PROGRAM_ID, programUrl, usesSolana, payments, hashCheck: "unchecked" as const };
  if (!usesSolana) return { state: "ok", data: { ...empty, vault: null, missing: "This mandate does not use the Solana rail, so it has no vault." } };

  let v: VaultView;
  try {
    v = await fetchVault(fetchImpl, base, mandateId);
  } catch (e) {
    if (e instanceof ServiceError && e.status === 404) {
      return { state: "ok", data: { ...empty, vault: null, missing: "No vault on-chain for this mandate yet." } };
    }
    return { state: "error", message: describeSolanaError(e) };
  }
  return {
    state: "ok",
    data: {
      ...empty,
      hashCheck: await hashMatches(view.signed.mandate, v.mandateHash),
      missing: null,
      vault: {
        address: v.vault,
        addressUrl: HOSTED_DEMO ? null : explorerAddress(v.vault), // the hosted demo vault is not an on-chain account
        budget: formatGel(v.budgetTetri),
        spent: formatGel(v.spentTetri),
        left: formatGel(Math.max(0, v.budgetTetri - v.spentTetri)),
        stepUp: v.stepUpAboveTetri === undefined ? null : formatGel(v.stepUpAboveTetri),
        merchants: v.merchants ? v.merchants.map(merchantName) : null,
        expiresAt: v.expiresAt,
        revoked: v.revoked,
      },
    },
  };
}

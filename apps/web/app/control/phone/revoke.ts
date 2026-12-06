// Revoke: Gateway POST /mandates/:id/revoke (lock #1), then read back what happened: the vault on-chain
// (lock #2, revoked by the Gateway best-effort) and any bank holds that stay in place.
import type { Client } from "../../../lib/api.ts";
import { ServiceError } from "../../../lib/api.ts";
import { describeError } from "./live.ts";
import { fetchVault } from "./vault.ts";

export type RevokeResult =
  | { state: "error"; message: string }
  | {
      state: "done";
      mandateId: string;
      /** Lock #2 after the revoke. */
      vault: "revoked" | "not_revoked" | "no_vault" | "unchecked";
      /** Orders still holding money on the bank rail (revoke does not release them). */
      heldOnBank: number;
      /** Approvals still pending: approving one now is refused by the Gateway. */
      pendingApprovals: number;
    };

type Fetch = typeof globalThis.fetch;

export async function revokeMandate(client: Client, mandateId: string, opts: { fetch?: Fetch; base?: string; rails?: readonly string[] } = {}): Promise<RevokeResult> {
  try {
    await client.revokeMandate(mandateId);
  } catch (e) {
    return { state: "error", message: describeError(e, "mandate") };
  }
  const [orders, vault] = await Promise.all([
    client.listOrders(mandateId).catch(() => null),
    opts.rails && !opts.rails.includes("solana")
      ? Promise.resolve("no_vault" as const)
      : fetchVault(opts.fetch ?? globalThis.fetch, opts.base ?? "/api", mandateId)
          .then((v) => (v.revoked ? ("revoked" as const) : ("not_revoked" as const)))
          .catch((e) => (e instanceof ServiceError && e.status === 404 ? ("no_vault" as const) : ("unchecked" as const))),
  ]);
  return {
    state: "done",
    mandateId,
    vault,
    heldOnBank: orders ? orders.filter((o) => o.rail === "tbc" && o.status === "held").length : 0,
    pendingApprovals: orders ? orders.filter((o) => o.status === "pending_approval").length : 0,
  };
}

export function vaultLine(v: Extract<RevokeResult, { state: "done" }>["vault"]): string {
  switch (v) {
    case "revoked":
      return "Solana vault: revoked on-chain.";
    case "not_revoked":
      return "Solana vault: not revoked yet. Revoke again to retry.";
    case "no_vault":
      return "Solana vault: none for this mandate.";
    default:
      return "Solana vault: could not be checked.";
  }
}

// Static demo data for the Home screen. MOCK: not read from any service; the Gateway is wired in later steps.
// Money is integer tetri (1 GEL = 100 tetri), formatted only for display.
import { formatGel, sumTetri } from "@mandati/shared";

export type Rail = "tbc" | "solana";

export const DEMO = {
  source: "mock",
  owner: { name: "Nino", initials: "N" },
  mandate: {
    status: "active" as "active" | "revoked" | "expired",
    budgetTetri: 25_000,
    stepUpTetri: 8_000,
    expiresAt: "2026-12-20T20:00:00.000Z",
    categories: ["pharmacy", "grocery"],
  },
  account: { label: "Demo account", last4: "4821" },
  spentByRail: { tbc: 7_130, solana: 1_190 } satisfies Record<Rail, number>,
  rails: [
    { id: "tbc", name: "Bank hold", on: true },
    { id: "solana", name: "Solana vault", on: true },
  ] satisfies { id: Rail; name: string; on: boolean }[],
} as const;

export const RAIL_NAMES: Record<Rail, string> = { tbc: "Bank hold", solana: "Solana vault" };
export const STATUS_LABELS: Record<"active" | "revoked" | "expired", string> = { active: "Active", revoked: "Revoked", expired: "Expired" };

export function spentTetri(): number {
  return sumTetri(Object.values(DEMO.spentByRail));
}

export function remainingTetri(): number {
  return DEMO.mandate.budgetTetri - spentTetri();
}

/** Share of the budget per rail, in percent (for the Spending bar). */
export function railShares(): { rail: Rail; tetri: number; percent: number }[] {
  return (Object.keys(DEMO.spentByRail) as Rail[]).map((rail) => {
    const tetri = DEMO.spentByRail[rail];
    return { rail, tetri, percent: (tetri / DEMO.mandate.budgetTetri) * 100 };
  });
}

export function maskedAccount(): string {
  return `${DEMO.account.label} •••• ${DEMO.account.last4}`;
}

export { formatGel };

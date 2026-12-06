// One switch per phone feature. A feature that is not "ready" shows the Under development screen.
export type FeatureStatus = "ready" | "under_development";

export const FEATURE_IDS = ["mandate", "payments", "approvals", "vault", "audit", "demoPanel", "revoke", "shop", "attackLab"] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

export const FEATURES: Readonly<Record<FeatureId, FeatureStatus>> = Object.freeze({
  mandate: "ready", // wallet card + Mandate screen: GET /mandates/:id
  payments: "ready", // Payments tab: GET /orders?mandateId=
  approvals: "ready", // Approvals tab: read-only list, decided in Telegram
  vault: "ready", // Vault: solana-adapter GET /vaults/:id + Explorer links
  audit: "ready", // Audit: GET /audit + Verify chain (GET /audit/verify + local check)
  demoPanel: "ready", // Demo panel: live service status; actions without endpoints listed as Under development
  revoke: "ready", // Revoke: bottom-sheet confirm, POST /mandates/:id/revoke, then vault + holds read back
  shop: "ready", // Shop: POST /runs + GET /runs/:id through /api/agent; carts, Gateway decision, rules vs api, flags
  attackLab: "ready", // Attack lab: POST /api/attack-lab/run and POST /api/versus (existing routes)
});

export const FEATURE_NAMES: Readonly<Record<FeatureId, string>> = Object.freeze({
  mandate: "Mandate",
  payments: "Payments",
  approvals: "Approvals",
  vault: "Vault",
  audit: "Audit log",
  demoPanel: "Demo panel",
  revoke: "Revoke",
  shop: "Shop",
  attackLab: "Attack lab",
});

export function isFeatureId(value: unknown): value is FeatureId {
  return typeof value === "string" && (FEATURE_IDS as readonly string[]).includes(value);
}

export function isReady(id: FeatureId, map: Readonly<Record<FeatureId, FeatureStatus>> = FEATURES): boolean {
  return map[id] === "ready";
}

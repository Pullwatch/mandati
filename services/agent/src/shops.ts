// The shops from docs/API.md (Merchants table). The category decides whether a mandate without
// allowedMerchants may use the shop at all.
import type { Category } from "@mandati/shared";

export type Shop = { id: string; category: Category; baseUrl: string };

export const SHOPS: readonly Shop[] = [
  { id: "kutaisi-pharmacy", category: "pharmacy", baseUrl: "http://localhost:5001" },
  { id: "kutaisi-grocery", category: "grocery", baseUrl: "http://localhost:5002" },
  { id: "kutaisi-market", category: "other", baseUrl: "http://localhost:5003" },
];

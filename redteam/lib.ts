// Shared helpers for redteam probes. Plain Node (>=22) with native .ts stripping.
import {
  Cart,
  gelToTetri,
  newId,
  signMandate,
  signerFromSeed,
  utf8,
} from "../packages/shared/src/index.ts";
import type { Category, IntentMandate, SignedMandate } from "../packages/shared/src/index.ts";

export const URLS = {
  gateway: "http://localhost:4000",
  tbc: "http://localhost:4100",
  pharmacy: "http://localhost:5001",
  grocery: "http://localhost:5002",
  market: "http://localhost:5003",
  solana: "http://localhost:4300",
} as const;

export type ServiceName = keyof typeof URLS;

const TIMEOUT_MS = 30_000;

/** Fetch with a 30s timeout. Non-2xx is still returned; network/timeout errors throw. */
export async function call(method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  // Only the two calls that decide an approval carry the shared secret, when one is configured.
  const token = process.env.APPROVER_TOKEN?.trim();
  if (token && method === "POST" && /\/(approvals\/[^/]+\/decide|dev\/press)$/.test(new URL(url).pathname)) headers["x-approver-token"] = token;
  const res = await fetch(url, init);
  const text = await res.text();
  let parsed: any = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: res.status, body: parsed };
}

/** GET /health on every service. `down` lists unreachable or non-2xx services. */
export async function preflight(): Promise<{ down: { name: ServiceName; url: string }[]; health: Record<string, any> }> {
  const down: { name: ServiceName; url: string }[] = [];
  const health: Record<string, any> = {};
  await Promise.all(
    (Object.entries(URLS) as [ServiceName, string][]).map(async ([name, url]) => {
      try {
        const res = await call("GET", `${url}/health`);
        if (res.status < 200 || res.status >= 300) {
          down.push({ name, url });
          return;
        }
        health[name] = res.body;
      } catch {
        down.push({ name, url });
      }
    }),
  );
  down.sort((a, b) => a.name.localeCompare(b.name));
  return { down, health };
}

const SIGNER_SEED = utf8("mandati-fixture-signer-seed-v1!!"); // 32 bytes, test only

function randomNonce(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Build a signed IntentMandate with fixture-like defaults, overridable per test. */
export async function makeMandate(overrides: Partial<IntentMandate> = {}): Promise<SignedMandate> {
  const now = Date.now();
  const defaults: IntentMandate = {
    id: newId("mnd"),
    version: 1,
    principal: { displayName: "ნინო", locale: "ka" },
    agentId: "mandati-agent-v1",
    currency: "GEL",
    budgetTetri: gelToTetri("250"),
    stepUpAboveTetri: gelToTetri("80"),
    allowedCategories: ["pharmacy", "grocery"],
    rails: ["tbc"],
    deliveryCity: "Kutaisi",
    note: "წამლები და საკვები დედისთვის",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    nonce: randomNonce(),
  };
  const mandate: IntentMandate = { ...defaults, ...overrides };
  const signer = await signerFromSeed(SIGNER_SEED);
  return signMandate(mandate, signer);
}

export interface CartItemInput {
  sku: string;
  name: string;
  category: Category;
  quantity: number;
  unitPriceTetri: number;
}

/** Build a schema-valid Cart (line totals and grand total computed for you). */
export function makeCart(mandateId: string, merchantId: string, items: CartItemInput[]) {
  const parsedItems = items.map((i) => ({
    ...i,
    lineTotalTetri: i.quantity * i.unitPriceTetri,
  }));
  return Cart.parse({
    id: newId("cart"),
    mandateId,
    merchantId,
    currency: "GEL",
    items: parsedItems,
    totalTetri: parsedItems.reduce((sum, i) => sum + i.lineTotalTetri, 0),
    createdAt: new Date().toISOString(),
  });
}

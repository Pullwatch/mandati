// The browser only talks to this app; the app forwards to the services (the Gateway sends no CORS headers,
// and a phone only needs to reach port 3000). Allow-list: the web app can never authorize a payment,
// decide an approval or post a rail event.

export type ServiceName = "gateway" | "agent" | "tbc" | "solana";

/** MOCK shops: the only thing the web app may ask them is their public catalog (read-only). */
export type ShopService = "shop-pharmacy" | "shop-grocery" | "shop-market";

type Route = [method: "GET" | "POST", path: RegExp];

const ID = "[A-Za-z0-9_-]{1,100}";
const re = (p: string) => new RegExp(`^${p}$`);

const ALLOWED: Record<ServiceName | ShopService, Route[]> = {
  gateway: [
    ["GET", re("health")],
    ["POST", re("mandates")],
    ["GET", re(`mandates/${ID}`)],
    ["POST", re(`mandates/${ID}/revoke`)],
    ["GET", re("orders")],
    ["GET", re(`orders/${ID}`)],
    ["GET", re(`approvals/${ID}`)],
    ["GET", re("audit")],
    ["GET", re("audit/verify")],
  ],
  agent: [
    ["GET", re("health")],
    ["POST", re("runs")],
    ["GET", re(`runs/${ID}`)],
  ],
  tbc: [
    ["GET", re("health")],
    ["GET", re(`holds/${ID}`)],
  ],
  solana: [
    ["GET", re("health")],
    ["GET", re(`vaults/${ID}`)],
  ],
  "shop-pharmacy": [["GET", re("catalog")]],
  "shop-grocery": [["GET", re("catalog")]],
  "shop-market": [["GET", re("catalog")]],
};

export const SHOP_URLS: Record<ShopService, string> = {
  "shop-pharmacy": "http://localhost:5001",
  "shop-grocery": "http://localhost:5002",
  "shop-market": "http://localhost:5003",
};

export function isShopService(s: string): s is ShopService {
  return Object.hasOwn(SHOP_URLS, s);
}

export const DEFAULT_SERVICE_URLS: Record<ServiceName, string> = {
  gateway: "http://localhost:4000",
  agent: "http://localhost:4500",
  tbc: "http://localhost:4100",
  solana: "http://localhost:4300",
};

export function isServiceName(s: string): s is ServiceName {
  return Object.hasOwn(DEFAULT_SERVICE_URLS, s);
}

export function isAllowed(service: string, method: string, path: string): boolean {
  return (isServiceName(service) || isShopService(service)) && ALLOWED[service].some(([m, p]) => m === method && p.test(path));
}

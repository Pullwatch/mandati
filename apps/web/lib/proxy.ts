// The browser only talks to this app; the app forwards to the services (the Gateway sends no CORS headers,
// and a phone only needs to reach port 3000). Allow-list: the web app can never authorize a payment,
// decide an approval or post a rail event.

export type ServiceName = "gateway" | "agent" | "tbc" | "solana";

type Route = [method: "GET" | "POST", path: RegExp];

const ID = "[A-Za-z0-9_-]{1,100}";
const re = (p: string) => new RegExp(`^${p}$`);

const ALLOWED: Record<ServiceName, Route[]> = {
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
};

export const DEFAULT_SERVICE_URLS: Record<ServiceName, string> = {
  gateway: "http://localhost:4000",
  agent: "http://localhost:4500",
  tbc: "http://localhost:4100",
  solana: "http://localhost:4300",
};

export function isServiceName(s: string): s is ServiceName {
  return Object.hasOwn(ALLOWED, s);
}

export function isAllowed(service: string, method: string, path: string): boolean {
  return isServiceName(service) && ALLOWED[service].some(([m, p]) => m === method && p.test(path));
}

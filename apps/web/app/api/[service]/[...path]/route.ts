import { DEFAULT_SERVICE_URLS, SHOP_URLS, isAllowed, isServiceName, isShopService } from "../../../../lib/proxy.ts";
import type { ServiceName, ShopService } from "../../../../lib/proxy.ts";

export const dynamic = "force-dynamic";

function baseUrl(service: ServiceName | ShopService): string {
  if (isShopService(service)) return SHOP_URLS[service];
  const configured = {
    gateway: process.env.NEXT_PUBLIC_GATEWAY_URL,
    agent: process.env.NEXT_PUBLIC_AGENT_URL,
    tbc: process.env.NEXT_PUBLIC_TBC_URL,
    solana: process.env.NEXT_PUBLIC_SOLANA_URL,
  }[service];
  return (configured || DEFAULT_SERVICE_URLS[service]).replace(/\/+$/, "");
}

const error = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

async function forward(request: Request, ctx: { params: Promise<{ service: string; path: string[] }> }): Promise<Response> {
  const { service, path } = await ctx.params;
  const target = path.join("/");
  if (!(isServiceName(service) || isShopService(service)) || !isAllowed(service, request.method, target)) {
    return error(404, "NOT_FOUND", "this path is not exposed to the web app");
  }
  // A JSON content type forces a CORS preflight, so other sites cannot POST here from a visitor's browser.
  if (request.method === "POST" && !request.headers.get("content-type")?.startsWith("application/json")) {
    return error(400, "INVALID_INPUT", "content-type must be application/json");
  }
  try {
    const res = await fetch(`${baseUrl(service)}/${target}${new URL(request.url).search}`, {
      method: request.method,
      ...(request.method === "POST" ? { body: await request.text(), headers: { "content-type": "application/json" } } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
  } catch (e) {
    // A timeout means the request may have arrived; only a failed connection counts as "down".
    if (e instanceof Error && e.name === "TimeoutError") return error(504, "SERVICE_TIMEOUT", `${service} did not answer in time`);
    return error(502, "SERVICE_DOWN", `${service} is not reachable`);
  }
}

export const GET = forward;
export const POST = forward;

// In-process stack for tests: real Gateway, bank simulator, shops and agent behind a fake fetch (no ports).
// Other lanes' sources are loaded untyped, so the web type check stays inside the web app.
const load = (file: string): Promise<any> => import(new URL(`../../../services/${file}`, import.meta.url).href);

export type Handler = (req: Request) => Response | Promise<Response>;
export type Tamper = (url: URL, req: Request, real: Handler) => Response | Promise<Response> | undefined;
type StackOptions = { down?: number[]; solana?: Handler; tamper?: Tamper; /** The real approver bot in mock mode instead of a stub. */ bot?: boolean; /** APPROVER_TOKEN of the Gateway and the bot. */ approverToken?: string };

export const FAST = { pollMs: 20, runTimeoutMs: 5000, expiryMs: 1500, vaultTimeoutMs: 100 };

/** Runs `body` with fetch routed to fresh in-memory services. `globalCalls` are those not made by the agent or relay. */
export async function withStack(options: StackOptions, body: (globalCalls: string[]) => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  const originalWarn = console.warn;
  const ports = new Map<number, Handler>();
  const globalCalls: string[] = [];

  const route = async (input: string | URL | Request, init?: RequestInit, global = false) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (global) globalCalls.push(`${req.method} ${url.port}${url.pathname}`);
    const handler = ports.get(Number(url.port));
    if (!handler) throw new TypeError("connection refused");
    return (global && options.tamper?.(url, req, handler)) || handler(req);
  };
  // Services call each other through this one; only the lab uses the global.
  const internal = ((i: string | URL | Request, n?: RequestInit) => route(i, n)) as typeof fetch;

  const [gw, store, rails, bank, tbc, relayMod, shop, catalog, agent, client, shops] = await Promise.all(
    ["gateway/src/app.ts", "gateway/src/store.ts", "gateway/src/rails.ts", "tbc-sim/src/bank.ts", "tbc-sim/src/app.ts", "tbc-sim/src/relay.ts", "merchants/src/app.ts", "merchants/src/catalog.ts", "agent/src/app.ts", "agent/src/gateway.ts", "agent/src/shops.ts"].map(load),
  );
  const mount = (port: number, app: { fetch: Handler }) => ports.set(port, (r) => app.fetch(r));

  mount(4000, gw.createApp({ store: store.openStore(":memory:"), outbound: rails.httpOutbound(), ...(options.approverToken ? { approverToken: options.approverToken } : {}) }));
  mount(4100, tbc.createApp({ bank: bank.openBank(":memory:"), relay: relayMod.createRelay({ gatewayUrl: "http://localhost:4000", fetch: internal, retryDelaysMs: [] }) }));
  for (const s of catalog.SHOPS) mount(s.port, shop.createShop(catalog.loadCatalog(s.file)));
  mount(4500, agent.createApp({ gateway: client.gatewayClient("http://localhost:4000", internal), shops: shops.SHOPS, fetchFn: internal, pollMs: 20, approvalTimeoutMs: 4000 }));
  mount(4600, { fetch: () => Response.json({ delivered: true }, { status: 202 }) });
  if (options.bot) {
    const [botApp, bot] = await Promise.all(["approver-bot/src/app.ts", "approver-bot/src/bot.ts"].map(load));
    const token = options.approverToken ? { approverToken: options.approverToken } : {};
    mount(4600, botApp.createApp(bot.createBot({ telegram: null, chatId: "", gatewayUrl: "http://localhost:4000", fetch: internal, log: () => {}, ...token }), token));
  }
  if (options.solana) ports.set(4300, options.solana);
  for (const port of options.down ?? []) ports.delete(port);

  // Global fetch is what the lab uses (and the Gateway, for rails and quotes). The agent and bank relay use
  // `internal`, so a /payments/authorize seen on the global one could only be the lab's own.
  globalThis.fetch = ((i: string | URL | Request, n?: RequestInit) => route(i, n, true)) as typeof fetch;
  console.warn = () => {};
  try {
    await body(globalCalls);
    // Let background agent runs notice their orders settled before fetch is restored.
    await new Promise((r) => setTimeout(r, 60));
  } finally {
    globalThis.fetch = original;
    console.warn = originalWarn;
  }
}

export const unconfigured: Handler = () => Response.json({ ok: true, service: "solana-adapter", mode: "unconfigured", missing: ["agent keypair"] });

/** FAKE devnet adapter. `spentAfterPayment` is what the vault shows once /payments was called (default: unchanged). */
export function devnet(payment: () => Response, spentAfterPayment = 0): Handler {
  let paid = false;
  return (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/health") return Response.json({ ok: true, service: "solana-adapter", mode: "devnet" });
    if (path === "/payments") return (paid = true), payment();
    if (req.method === "GET" && path.startsWith("/vaults/")) return Response.json({ vault: "FakeVault", spentTetri: paid ? spentAfterPayment : 0, receiptCount: 0 });
    return Response.json({ vault: "FakeVault" }, { status: path === "/vaults" ? 201 : 200 });
  };
}


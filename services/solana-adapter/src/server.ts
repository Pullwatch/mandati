import { serve } from "@hono/node-server";
import { createApp, httpGateway } from "./app.ts";
import { loadConfig } from "./config.ts";
import { httpRpc } from "./solana.ts";

const PORT = 4300;
// This machine only unless HOST says otherwise: the services have no login.
const HOSTNAME = process.env.HOST?.trim() || "127.0.0.1";
const loaded = loadConfig();
const app = createApp(
  loaded.ok
    ? { ok: true, config: loaded.config, rpc: httpRpc(loaded.config.rpcUrl), gateway: httpGateway(process.env.GATEWAY_URL ?? "http://localhost:4000") }
    : loaded,
);

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOSTNAME }, (info) => {
  if (loaded.ok) {
    const c = loaded.config;
    console.log(`[solana-adapter] listening on http://localhost:${info.port} (${c.cluster}, program ${c.programId.base58}, agent ${c.agent.publicKey.base58})`);
  } else {
    console.log(`[solana-adapter] listening on http://localhost:${info.port} UNCONFIGURED, missing:\n  ${loaded.missing.join("\n  ")}`);
  }
});
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close();
    process.exit(0);
  });
}

import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { llmFromEnv } from "./config.ts";
import { gatewayClient } from "./gateway.ts";
import { SHOPS } from "./shops.ts";

const PORT = 4500;
const llm = llmFromEnv();
const app = createApp({ gateway: gatewayClient(process.env.GATEWAY_URL?.trim() || "http://localhost:4000"), shops: SHOPS, llm });

serve({ fetch: app.fetch, port: PORT }, (info) =>
  console.log(`[agent] listening on http://localhost:${info.port} (extractor: ${llm.extractor ? "api" : "rules"}, planner: ${llm.planner ? "api" : "rules"})`),
);

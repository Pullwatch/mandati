// SIMULATED bank (mock, not real TBC) on localhost:4100. See docs/API.md.
import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp } from "./app.ts";
import { openBank } from "./bank.ts";
import { createRelay } from "./relay.ts";

const PORT = 4100;
const bank = openBank(path.join(".", "data", "tbc-sim.db"));
const relay = createRelay({ gatewayUrl: process.env.GATEWAY_URL ?? "http://localhost:4000" });
const app = createApp({ bank, relay });

serve({ fetch: app.fetch, port: PORT }, (info) =>
  console.log(`[tbc-sim] MOCK bank listening on http://localhost:${info.port} (not real TBC)`),
);

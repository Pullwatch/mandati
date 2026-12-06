// SIMULATED bank (mock, not real TBC) on localhost:4100. See docs/API.md.
import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp } from "./app.ts";
import { openBank } from "./bank.ts";
import { createRelay } from "./relay.ts";

const PORT = 4100;
// This machine only unless HOST says otherwise: the services have no login.
const HOSTNAME = process.env.HOST?.trim() || "127.0.0.1";
const bank = openBank(path.join(".", "data", "tbc-sim.db"));
const relay = createRelay({ gatewayUrl: process.env.GATEWAY_URL ?? "http://localhost:4000" });
const app = createApp({ bank, relay });

serve({ fetch: app.fetch, port: PORT, hostname: HOSTNAME }, (info) =>
  console.log(`[tbc-sim] MOCK bank listening on http://localhost:${info.port} (not real TBC)`),
);

import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp } from "./app.ts";
import { httpOutbound } from "./rails.ts";
import { openStore } from "./store.ts";

const PORT = 4000;
// This machine only unless HOST says otherwise: the services have no login.
const HOSTNAME = process.env.HOST?.trim() || "127.0.0.1";
const store = openStore(path.join(".", "data", "gateway.db"));
const approverToken = process.env.APPROVER_TOKEN?.trim() || undefined;
if (!approverToken) console.warn("[gateway] WARNING: APPROVER_TOKEN is not set: anyone who can reach this port can approve payments");
// R-CUMULATIVE window. A bad value stops the start: it must not silently switch the rule off.
const windowHours = Number(process.env.STEP_UP_WINDOW_HOURS?.trim() || 24);
if (!Number.isFinite(windowHours) || windowHours <= 0) throw new Error("STEP_UP_WINDOW_HOURS must be a positive number of hours");
const app = createApp({ store, outbound: httpOutbound(), stepUpWindowMs: windowHours * 60 * 60 * 1000, ...(approverToken ? { approverToken } : {}) });

serve({ fetch: app.fetch, port: PORT, hostname: HOSTNAME }, (info) => {
  console.log(`[gateway] listening on http://localhost:${info.port}`);
  // Revocations the rails had not confirmed when the Gateway last stopped.
  void app.revoker.reconcileAll();
});

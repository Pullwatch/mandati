// tbc-adapter on localhost:4150. TBC_MODE=sim (default, MOCK bank) | tbc (real API, UNTESTED).
import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp, provenanceOf } from "./app.ts";
import { createGatewayClient } from "./gateway.ts";
import { createReconciler } from "./reconciler.ts";
import { openRegistry } from "./registry.ts";
import { createSimRail } from "./sim.ts";
import { createRealRail } from "./tbc.ts";

const PORT = 4150;
const env = process.env;
const mode = env.TBC_MODE || "sim";
if (mode !== "sim" && mode !== "tbc") throw new Error(`TBC_MODE must be "sim" or "tbc", got "${mode}"`);

const rail = mode === "sim" ? createSimRail({ baseUrl: env.TBC_SIM_URL ?? "http://localhost:4100" }) : createRealRail(env);
// One database per mode: sim payment ids must never be sent to the real bank.
const registry = openRegistry(path.join(".", "data", `tbc-adapter-${mode}.db`));
const gateway = createGatewayClient({ baseUrl: env.GATEWAY_URL ?? "http://localhost:4000" });
const reconciler = createReconciler({ rail, registry, gateway });

// Real TBC needs a public TBC_CALLBACK_URL (or one set in its merchant dashboard).
const callbackUrl = env.TBC_CALLBACK_URL || (mode === "sim" ? `http://localhost:${PORT}/callback` : undefined);
const app = createApp({ rail, registry, reconciler, returnUrl: env.TBC_RETURN_URL || "http://localhost:3000", ...(callbackUrl ? { callbackUrl } : {}) });

const intervalMs = Number(env.RECONCILE_INTERVAL_MS || 15_000);
if (!Number.isFinite(intervalMs) || intervalMs < 1000) throw new Error("RECONCILE_INTERVAL_MS must be at least 1000");
let lastProblems = "";
setInterval(() => {
  void reconciler.run().then((r) => {
    for (const f of r.fixed) console.log(`[tbc-adapter] reconciled ${f.orderId}: ${f.event} (${f.railRef})`);
    for (const x of r.released) console.log(`[tbc-adapter] released ${x.ref} of revoked mandate ${x.mandateId}`);
    const problems = [...r.errors, ...r.mismatches.map((m) => `${m.mandateId} ${m.ref}: ${m.detail}`)].join("\n");
    if (problems && problems !== lastProblems) console.warn(`[tbc-adapter] needs attention:\n${problems}`);
    lastProblems = problems;
  });
}, intervalMs);

serve({ fetch: app.fetch, port: PORT, hostname: "127.0.0.1" }, (info) =>
  console.log(`[tbc-adapter] http://localhost:${info.port} TBC_MODE=${mode}: ${provenanceOf(mode).notice}`),
);

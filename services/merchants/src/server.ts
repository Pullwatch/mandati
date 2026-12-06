// SIMULATED shops (mock, not real merchants) on localhost:5001-5003. See docs/API.md.
import { serve } from "@hono/node-server";
import { SHOPS, loadCatalog } from "./catalog.ts";
import { createShop } from "./app.ts";

// This machine only unless HOST says otherwise: the services have no login.
const HOSTNAME = process.env.HOST?.trim() || "127.0.0.1";

for (const shop of SHOPS) {
  const app = createShop(loadCatalog(shop.file));
  serve({ fetch: app.fetch, port: shop.port, hostname: HOSTNAME }, (info) =>
    console.log(`[merchants] MOCK shop ${shop.merchantId} listening on http://localhost:${info.port}`),
  );
}

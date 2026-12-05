import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp } from "./app.ts";
import { httpOutbound } from "./rails.ts";
import { openStore } from "./store.ts";

const PORT = 4000;
const store = openStore(path.join(".", "data", "gateway.db"));
const app = createApp({ store, outbound: httpOutbound() });

serve({ fetch: app.fetch, port: PORT }, (info) => console.log(`[gateway] listening on http://localhost:${info.port}`));

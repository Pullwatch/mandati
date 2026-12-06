// The Gateway's real HTTP rails against the real bank simulator (MOCK bank), over a local socket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createApp as createBankApp } from "../../tbc-sim/src/app.ts";
import { openBank } from "../../tbc-sim/src/bank.ts";
import { createRelay } from "../../tbc-sim/src/relay.ts";
import { createApp } from "../src/app.ts";
import { httpOutbound } from "../src/rails.ts";
import { openStore } from "../src/store.ts";
import { MND, T0, groceryCart, harness, makeCart, signed } from "./helpers.ts";

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

test("revoke against tbc-sim: held holds released, partial capture kept, relay callbacks accepted", async () => {
  const bank = openBank(":memory:", () => T0);
  let gateway: ReturnType<typeof createApp>;
  const rejected: string[] = [];
  const relay = createRelay({
    gatewayUrl: "http://gw",
    retryDelaysMs: [],
    fetch: (async (url: string, init: RequestInit) => {
      const res = await gateway.request(new URL(url).pathname, init);
      if (!res.ok) rejected.push(`${res.status} ${await res.clone().text()}`);
      return res;
    }) as unknown as typeof fetch,
  });
  const port = await freePort();
  const server = serve({ fetch: createBankApp({ bank, relay, now: () => T0 }).fetch, port, hostname: "127.0.0.1" });
  const url = `http://127.0.0.1:${port}`;
  const rails = httpOutbound({ tbc: url, solana: "http://127.0.0.1:9", approver: "http://127.0.0.1:9" });
  const outbound = { ...rails, revokeVault: async () => ({ state: "revoked" as const, signature: "sig" }) };
  const h = harness();
  const quote = async (_m: unknown, items: { sku: string; quantity: number }[]) => {
    const priced = items.map((i) => ({ sku: i.sku, unitPriceTetri: groceryCart.items.find((x) => x.sku === i.sku)!.unitPriceTetri }));
    return { items: priced, totalTetri: priced.reduce((s, p, n) => s + p.unitPriceTetri * items[n]!.quantity, 0) };
  };
  gateway = createApp({ store: openStore(":memory:"), outbound, quote, now: () => T0, revocation: { schedule: () => () => {}, log: () => {} } });
  h.app.revoker.stop();
  const send = async (method: string, path: string, body?: unknown) =>
    (await (await gateway.request(path, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) })).json()) as any;

  try {
    await send("POST", "/mandates", signed);
    const item = groceryCart.items[0]!;
    const small = (n: number) =>
      makeCart(`cart_small00000000${n}`, "kutaisi-grocery", [{ sku: item.sku, name: item.name, category: item.category, quantity: 1, unitPriceTetri: item.unitPriceTetri }]);
    const orders: string[] = [];
    for (const n of [1, 2]) orders.push((await send("POST", "/payments/authorize", { mandateId: MND, cart: small(n), rail: "tbc", idempotencyKey: `idem-small-000${n}` })).orderId);
    await relay.idle();
    const [first] = bank.listHolds();
    await fetch(`${url}/holds/${first!.holdId}/capture`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amountTetri: 1 }) });
    await relay.idle();

    await send("POST", `/mandates/${MND}/revoke`, {});
    await relay.idle();
    const s = await send("GET", `/mandates/${MND}/revocation`);
    assert.equal(s.status, "confirmed", JSON.stringify(s));
    assert.deepEqual(bank.listHolds().map((x) => [x.status, x.capturedTetri]), [["captured", 1], ["released", 0]]);
    assert.deepEqual([(await send("GET", `/orders/${orders[0]}`)).status, (await send("GET", `/orders/${orders[1]}`)).status], ["captured", "released"]);
    assert.deepEqual(rejected, [], "every bank callback was accepted");
    assert.deepEqual(await send("GET", `/audit/verify?mandateId=${MND}`), { ok: true });

    // The simulator cannot close the cap: a direct hold still goes in, and the next status read releases it.
    const direct = await fetch(`${url}/holds`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orderId: "ord_bypass00000001", mandateId: MND, merchantId: "kutaisi-market", amountTetri: 100, idempotencyKey: "bypass-key-0001" }) });
    assert.equal(direct.status, 201);
    await relay.idle();
    assert.equal((await send("GET", `/mandates/${MND}/revocation`)).status, "confirmed");
    assert.equal(bank.listHolds().at(-1)!.status, "released");
  } finally {
    gateway.revoker.stop();
    server.close();
  }
});

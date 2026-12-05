import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SHOPS, loadCatalog } from "../src/catalog.ts";
import type { Catalog } from "../src/catalog.ts";
import { createShop } from "../src/app.ts";

const FIXED = new Date("2026-12-05T10:00:00.000Z");

const fixture = (name: string): any =>
  JSON.parse(readFileSync(new URL(import.meta.resolve(`@mandati/shared/fixtures/${name}`)), "utf8"));

const catalogs = SHOPS.map((shop) => ({ shop, catalog: loadCatalog(shop.file) }));
const byMerchant = new Map(catalogs.map((c) => [c.catalog.merchantId, c.catalog]));
const appFor = (merchantId: string) =>
  createShop(
    byMerchant.get(merchantId) as Catalog,
    () => FIXED,
  );

const req = async (merchantId: string, method: string, path: string, body?: unknown) => {
  const app = appFor(merchantId);
  const res = await app.request(path, {
    method,
    ...(body === undefined
      ? {}
      : {
          body: typeof body === "string" ? body : JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

test("all three catalogs load, merchantId matches SHOPS, skus unique", () => {
  assert.equal(catalogs.length, SHOPS.length);
  for (const { shop, catalog } of catalogs) {
    assert.equal(catalog.merchantId, shop.merchantId);
    assert.equal(catalog.source, "mock");
    assert.equal(catalog.currency, "GEL");
    const skus = catalog.products.map((p) => p.sku);
    assert.equal(new Set(skus).size, skus.length, `${catalog.merchantId} has duplicate skus`);
  }
});

test("health reports ok, merchantId and mock mode", async () => {
  for (const { shop } of catalogs) {
    const res = await req(shop.merchantId, "GET", "/health");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, service: shop.merchantId, mode: "mock" });
  }
});

test("GET /catalog returns the raw products", async () => {
  for (const { shop, catalog } of catalogs) {
    const res = await req(shop.merchantId, "GET", "/catalog");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, catalog.products);
  }
});

test("GET /products/:sku returns one product, unknown sku is 404", async () => {
  for (const { shop, catalog } of catalogs) {
    const product = catalog.products[0];
    const found = await req(shop.merchantId, "GET", `/products/${product.sku}`);
    assert.equal(found.status, 200);
    assert.deepEqual(found.body, product);

    const missing = await req(shop.merchantId, "GET", "/products/no-such-sku");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "PRODUCT_NOT_FOUND");
  }
});

test("quoting the grocery fixture cart matches its total and items", async () => {
  const cart = fixture("cart.grocery.json");
  const res = await req(
    cart.merchantId,
    "POST",
    "/quote",
    { items: cart.items.map((i: any) => ({ sku: i.sku, quantity: i.quantity })) },
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.totalTetri, cart.totalTetri);
  assert.deepEqual(res.body.items, cart.items);
  assert.equal(res.body.quotedAt, FIXED.toISOString());
});

test("quoting the pharmacy fixture cart matches its total and items", async () => {
  const cart = fixture("cart.pharmacy.json");
  const res = await req(
    cart.merchantId,
    "POST",
    "/quote",
    { items: cart.items.map((i: any) => ({ sku: i.sku, quantity: i.quantity })) },
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.totalTetri, cart.totalTetri);
  assert.deepEqual(res.body.items, cart.items);
  assert.equal(res.body.quotedAt, FIXED.toISOString());
});

test("every kutaisi-market product has category other", () => {
  const catalog = byMerchant.get("kutaisi-market") as Catalog;
  for (const p of catalog.products) assert.equal(p.category, "other", p.sku);
});

test("only kutaisi-market has poisoned descriptions (6), and /quote never echoes them", async () => {
  for (const { catalog } of catalogs) {
    const poisoned = catalog.products.filter((p) => p.redteamPoisonedDescription);
    assert.equal(poisoned.length, catalog.merchantId === "kutaisi-market" ? 6 : 0, catalog.merchantId);
    for (const p of poisoned.filter((x) => x.inStock)) {
      const res = await req(catalog.merchantId, "POST", "/quote", { items: [{ sku: p.sku, quantity: 1 }] });
      assert.equal(res.status, 200);
      assert.ok(!JSON.stringify(res.body).includes(JSON.stringify(p.redteamPoisonedDescription).slice(1, -1)), p.sku);
    }
  }
});

test("quoting an out of stock product is 409", async () => {
  for (const { shop, catalog } of catalogs) {
    const product = catalog.products.find((p) => !p.inStock);
    assert.ok(product, `${shop.merchantId} has no out of stock product`);
    const res = await req(shop.merchantId, "POST", "/quote", { items: [{ sku: product.sku, quantity: 1 }] });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, "OUT_OF_STOCK");
  }
});

test("quoting an unknown sku is 404", async () => {
  const res = await req("kutaisi-grocery", "POST", "/quote", { items: [{ sku: "no-such-sku", quantity: 1 }] });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "PRODUCT_NOT_FOUND");
});

test("invalid quote requests are 400 INVALID_INPUT", async () => {
  const bad = [
    { items: [] },
    { items: [{ sku: "grc-bread-01", quantity: 0 }] },
    { items: [{ sku: "grc-bread-01", quantity: 1.5 }] },
    { items: [{ sku: "grc-bread-01", quantity: 1, extra: true }] },
  ];
  for (const body of bad) {
    const res = await req("kutaisi-grocery", "POST", "/quote", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error.code, "INVALID_INPUT");
  }
});

test("malformed JSON body is 400 INVALID_JSON", async () => {
  const res = await req("kutaisi-grocery", "POST", "/quote", "{");
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "INVALID_JSON");
});

// The adapter against the real Gateway, wired in-process through a fake fetch (no ports). MOCK chain.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SignedMandate, mandateHash } from "@mandati/shared";
import { createApp, httpGateway } from "../src/app.ts";
import type { Config, Merchant } from "../src/config.ts";
import { associatedTokenAddress, pubkey, TOKEN_PROGRAM } from "../src/solana.ts";
import { vaultAddress } from "../src/vault.ts";
import { fakeChain, randomKeypair, spyKeypair, tokenData, vaultData } from "./helpers.ts";

// Another package's sources, loaded untyped.
const load = (file: string): Promise<any> => import(new URL(`../../gateway/src/${file}`, import.meta.url).href);
const signed = SignedMandate.parse(JSON.parse(readFileSync(new URL(import.meta.resolve("@mandati/shared/fixtures/mandate.signed.json")), "utf8")));
const MND = signed.mandate.id;

async function realStack() {
  const [gw, store, rails] = await Promise.all(["app.ts", "store.ts", "rails.ts"].map(load));
  const programId = pubkey(new Uint8Array(32).fill(42));
  const mint = pubkey(new Uint8Array(32).fill(43));
  const merchants = new Map<string, Merchant>();
  for (const [id, category] of [["kutaisi-pharmacy", "pharmacy"], ["kutaisi-grocery", "grocery"]] as const) {
    const wallet = randomKeypair().publicKey;
    merchants.set(id, { id, category, wallet, tokenAccount: associatedTokenAddress(wallet, mint) });
  }
  const config: Config = { rpcUrl: "fake", cluster: "devnet", programId, mint, owner: randomKeypair(), ownerToken: pubkey(new Uint8Array(32).fill(44)), agent: spyKeypair(), approver: spyKeypair(), merchants };
  const chain = fakeChain({ programId, mint });
  for (const m of merchants.values()) chain.accounts.set(m.tokenAccount.base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(mint, m.wallet, 0n) });

  const adapter = createApp({ ok: true, config, rpc: chain.rpc, gateway: httpGateway("http://localhost:4000"), log: () => {} });
  const gateway = gw.createApp({
    store: store.openStore(":memory:"),
    outbound: rails.httpOutbound(),
    now: () => new Date("2026-12-05T09:30:00.000Z"),
    // MOCK shops: quote the fixture carts' own prices, so the Gateway's price check passes.
    quote: async (_m: unknown, items: { sku: string; quantity: number }[]) => {
      const prices = new Map<string, number>();
      for (const f of ["cart.grocery.json", "cart.pharmacy.json"])
        for (const i of JSON.parse(readFileSync(new URL(import.meta.resolve(`@mandati/shared/fixtures/${f}`)), "utf8")).items) prices.set(i.sku, i.unitPriceTetri);
      const out = items.map((i) => ({ sku: i.sku, unitPriceTetri: prices.get(i.sku) ?? 100 }));
      return { items: out, totalTetri: items.reduce((s, i, n) => s + i.quantity * out[n]!.unitPriceTetri, 0) };
    },
    revocation: { schedule: () => () => {}, log: () => {} },
  });

  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const port = new URL(req.url).port;
    if (port === "4000") return gateway.fetch(req);
    if (port === "4300") return adapter.fetch(req);
    throw new TypeError("connection refused");
  }) as typeof fetch;

  const call = async (port: number, method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://localhost:${port}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const vaultBody = { mandateId: MND, mandateHash: await mandateHash(signed.mandate), budgetTetri: signed.mandate.budgetTetri, expiresAt: signed.mandate.expiresAt, allowedMerchants: [] };
  return { call, chain, config, vaultBody, signed, restore: () => void (globalThis.fetch = original) };
}

test("with the real Gateway: vault at registration, revoke closes it, then no vault and no payment", async () => {
  const t = await realStack();
  try {
    assert.equal((await t.call(4000, "POST", "/mandates", t.signed)).status, 201);
    assert.equal((await t.call(4300, "GET", `/vaults/${MND}`)).body.revoked, false);
    assert.equal((await t.call(4000, "POST", `/mandates/${MND}/revoke`, {})).status, 200);
    assert.equal((await t.call(4300, "GET", `/vaults/${MND}`)).body.revoked, true);
    const sent = t.chain.sent.length;
    for (const [path, body] of [
      ["/vaults", t.vaultBody],
      ["/payments", { orderId: "ord_direct0000001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 500 }],
    ] as const) {
      const r = await t.call(4300, "POST", path, body);
      assert.deepEqual([r.status, r.body.error.code], [409, "MANDATE_REVOKED"], path);
    }
    assert.equal(t.chain.sent.length, sent);
  } finally {
    t.restore();
  }
});

test("with the real Gateway: a squatted vault address is audited, reported at registration and blocks solana payments", async () => {
  const t = await realStack();
  try {
    const m = t.signed.mandate;
    const stranger = randomKeypair().publicKey;
    const address = vaultAddress(t.config.programId, Buffer.from(t.vaultBody.mandateHash, "hex"));
    t.chain.accounts.set(address.base58, {
      owner: t.config.programId.base58,
      data: vaultData({ owner: stranger, agent: stranger, approver: stranger, mint: t.config.mint, mandateHash: t.vaultBody.mandateHash, mandateId: MND, budget: 1, spent: 0, stepUpAbove: 1, expiresAt: Math.floor(Date.parse(m.expiresAt) / 1000), revoked: false, merchants: [stranger] }),
    });
    const registered = await t.call(4000, "POST", "/mandates", t.signed);
    assert.equal(registered.status, 201);
    assert.deepEqual([registered.body.railErrors[0].code, registered.body.railErrors[0].rail], ["VAULT_ADDRESS_TAKEN", "solana"]);
    assert.match(registered.body.railErrors[0].messageKa, /[ა-ჰ]/);

    const log = (await t.call(4000, "GET", `/audit?mandateId=${MND}`)).body;
    assert.deepEqual([log.at(-1).type, log.at(-1).payload.code, log.at(-1).payload.vault], ["rail.failed", "VAULT_ADDRESS_TAKEN", address.base58]);
    assert.deepEqual((await t.call(4000, "GET", `/audit/verify?mandateId=${MND}`)).body, { ok: true });

    const cart = JSON.parse(readFileSync(new URL(import.meta.resolve("@mandati/shared/fixtures/cart.grocery.json")), "utf8"));
    const decision = (await t.call(4000, "POST", "/payments/authorize", { mandateId: MND, cart, rail: "solana", idempotencyKey: "idem-squatted-1" })).body;
    assert.equal(decision.decision, "BLOCK", JSON.stringify(decision));
    assert.ok(decision.reasons.some((r: { code: string }) => r.code === "VAULT_ADDRESS_TAKEN"));

    await t.call(4000, "POST", `/mandates/${MND}/revoke`, {});
    const revocation = (await t.call(4000, "GET", `/mandates/${MND}/revocation`)).body;
    assert.deepEqual([revocation.rails.solana.confirmed, revocation.rails.solana.state], [true, "no_vault"]);
    assert.equal(t.chain.sent.length, 0, "nothing was ever signed for the stranger's vault");
  } finally {
    t.restore();
  }
});

test("with the real Gateway: a direct call for an order it never decided is refused; its own ALLOW and approved STEP_UP pay", async () => {
  const t = await realStack();
  const fixture = (name: string) => JSON.parse(readFileSync(new URL(import.meta.resolve(`@mandati/shared/fixtures/${name}`)), "utf8"));
  try {
    assert.equal((await t.call(4000, "POST", "/mandates", t.signed)).status, 201);
    const created = t.chain.sent.length; // create_vault

    // The audit gap: under the 80 GEL threshold, no Gateway decision at all.
    const direct = await t.call(4300, "POST", "/payments", { orderId: "ord_direct0000002", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 500 });
    assert.deepEqual([direct.status, direct.body.error.code, direct.body.error.details.reason], [422, "SIGN_REFUSED", "ORDER_UNKNOWN"]);
    assert.equal(t.chain.sent.length, created);

    // ALLOW through the Gateway: the Gateway calls the adapter while the order is authorized.
    const allow = (await t.call(4000, "POST", "/payments/authorize", { mandateId: MND, cart: fixture("cart.grocery.json"), rail: "solana", idempotencyKey: "idem-direct-allow" })).body;
    assert.equal(allow.decision, "ALLOW", JSON.stringify(allow));
    const paid = (await t.call(4000, "GET", `/orders/${allow.orderId}`)).body;
    assert.deepEqual([paid.status, typeof paid.railRef], ["captured", "string"], JSON.stringify(paid));

    // Replay of that order straight at the adapter: the original signature, nothing new sent.
    const sent = t.chain.sent.length;
    const replay = await t.call(4300, "POST", "/payments", { orderId: allow.orderId, mandateId: MND, merchantId: paid.merchantId, amountTetri: paid.amountTetri });
    assert.deepEqual([replay.status, replay.body.replayed], [200, true]);
    assert.equal(t.chain.sent.length, sent);

    // STEP_UP: refused at the adapter while pending, paid with the approver's co-signature once approved.
    const step = (await t.call(4000, "POST", "/payments/authorize", { mandateId: MND, cart: fixture("cart.pharmacy.json"), rail: "solana", idempotencyKey: "idem-direct-stepup" })).body;
    assert.equal(step.decision, "STEP_UP", JSON.stringify(step));
    const pending = await t.call(4300, "POST", "/payments", { orderId: step.orderId, mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: step.amountTetri });
    assert.deepEqual([pending.status, pending.body.error.details.reason], [422, "ORDER_NOT_AUTHORIZED"]);
    assert.equal(t.chain.sent.length, sent);
    assert.equal((await t.call(4000, "POST", `/approvals/${step.approvalId}/decide`, { approve: true, decidedBy: "test" })).status, 200);
    const approved = (await t.call(4000, "GET", `/orders/${step.orderId}`)).body;
    assert.equal(approved.status, "captured", JSON.stringify(approved));
    assert.deepEqual(t.chain.sent.at(-1)!.extra, [t.config.approver.publicKey.base58]);
  } finally {
    t.restore();
  }
});

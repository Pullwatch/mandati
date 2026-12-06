import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SignedMandate, mandateHash } from "@mandati/shared";
import type { Approval, Order } from "@mandati/shared";
import { createApp, GatewayUnreachable, type GatewayClient } from "../src/app.ts";
import type { Config, Merchant } from "../src/config.ts";
import { associatedTokenAddress, pubkey, SYSTEM_PROGRAM, TOKEN_PROGRAM, TxError, type Rpc } from "../src/solana.ts";
import { decodeVault, receiptAddress, vaultAddress } from "../src/vault.ts";
import { fakeChain, randomKeypair, spyKeypair, tokenData, vaultData } from "./helpers.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(import.meta.resolve(`@mandati/shared/fixtures/${name}`)), "utf8"));
const signed = SignedMandate.parse(fixture("mandate.signed.json")); // 250 GEL, approval above 80 GEL, pharmacy+grocery, no merchant list
const MND = signed.mandate.id;
const HASH = await mandateHash(signed.mandate);

function setup() {
  const owner = randomKeypair();
  const agent = spyKeypair();
  const approver = spyKeypair();
  const programId = pubkey(new Uint8Array(32).fill(42));
  const mint = pubkey(new Uint8Array(32).fill(43));
  const merchants = new Map<string, Merchant>();
  for (const [id, category] of [["kutaisi-pharmacy", "pharmacy"], ["kutaisi-grocery", "grocery"], ["kutaisi-market", "other"]] as const) {
    const wallet = randomKeypair().publicKey;
    merchants.set(id, { id, category, wallet, tokenAccount: associatedTokenAddress(wallet, mint) });
  }
  const config: Config = { rpcUrl: "fake", cluster: "devnet", programId, mint, owner, ownerToken: pubkey(new Uint8Array(32).fill(44)), agent, approver, merchants };

  const chain = fakeChain({ programId, mint });
  const { accounts, sent } = chain;
  for (const m of merchants.values()) accounts.set(m.tokenAccount.base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(mint, m.wallet, 0n) });
  const rpc: Rpc = chain.rpc;

  // ---- fake gateway ----
  const orders = new Map<string, Order>();
  const approvals = new Map<string, Approval>();
  /** What the fake Gateway says; tests change it. */
  const gw = { down: false, ordersDown: false, ordersGarbage: false, known: true, status: "active" as "active" | "revoked" | "expired", revocation: "not_revoked" as "not_revoked" | "pending" | "confirmed" };
  const reach = () => {
    if (gw.down) throw new GatewayUnreachable("down");
  };
  const gateway: GatewayClient = {
    async getMandate(id) {
      reach();
      return id === MND && gw.known ? { signed, status: gw.status } : null;
    },
    async getRevocation(id) {
      reach();
      return id === MND && gw.known ? { status: gw.revocation } : null;
    },
    async getOrder(id) {
      reach();
      if (gw.ordersDown) throw new GatewayUnreachable("orders down");
      if (gw.ordersGarbage) return { id, note: "not an order" } as unknown as Order;
      return orders.get(id) ?? null;
    },
    async getApproval(id) {
      reach();
      return approvals.get(id) ?? null;
    },
  };
  const logs: string[] = [];
  const app = createApp({ ok: true, config, rpc, gateway, log: (l) => logs.push(l) });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const order = (id: string, merchantId: string, amountTetri: number, approval?: Approval["status"]) => {
    orders.set(id, {
      id, mandateId: MND, cartId: "cart_test00000001", merchantId, rail: "solana", amountTetri, currency: "GEL",
      status: "authorized", decision: approval ? "STEP_UP" : "ALLOW", ...(approval ? { approvalId: `apr_${id.slice(4)}` } : {}),
      createdAt: "2026-12-05T09:30:00.000Z", updatedAt: "2026-12-05T09:30:00.000Z",
    });
    if (approval) {
      approvals.set(`apr_${id.slice(4)}`, {
        id: `apr_${id.slice(4)}`, orderId: id, mandateId: MND, merchantId, amountTetri,
        reasons: [{ code: "ABOVE_STEP_UP_THRESHOLD", ruleId: "R-STEPUP", message: "x" }], channel: "telegram", status: approval,
        createdAt: "2026-12-05T09:30:00.000Z", expiresAt: "2026-12-05T09:45:00.000Z",
      });
    }
  };
  const vaultBody = { mandateId: MND, mandateHash: HASH, budgetTetri: 25000, expiresAt: signed.mandate.expiresAt, allowedMerchants: [] };
  return { config, chain, call, sent, accounts, agent, approver, order, orders, approvals, vaultBody, logs, setGatewayDown: (v: boolean) => (gw.down = v), gw };
}

test("unconfigured: health says what is missing, everything else 503", async () => {
  const app = createApp({ ok: false, missing: ["AGENT_KEYPAIR_PATH (/x/agent.json)"] });
  const h = await app.request("/health");
  assert.deepEqual(((await h.json()) as any).mode, "unconfigured");
  const p = await app.request("/payments", { method: "POST", body: "{}" });
  assert.equal(p.status, 503);
  assert.equal(((await p.json()) as any).error.code, "SOLANA_NOT_CONFIGURED");
});

test("POST /vaults creates the vault from the signed mandate: budget, threshold, expiry, category shops only", async () => {
  const t = setup();
  const r = await t.call("POST", "/vaults", t.vaultBody);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.vault, vaultAddress(t.config.programId, Buffer.from(HASH, "hex")).base58);
  assert.deepEqual(r.body.merchants, ["kutaisi-pharmacy", "kutaisi-grocery"]); // kutaisi-market (category other) is left out
  assert.equal(t.sent[0]!.payer, t.config.owner.publicKey.base58);

  const g = await t.call("GET", `/vaults/${MND}`);
  assert.equal(g.status, 200);
  assert.deepEqual(
    { budget: g.body.budgetTetri, spent: g.body.spentTetri, step: g.body.stepUpAboveTetri, exp: g.body.expiresAt, revoked: g.body.revoked, merchants: g.body.merchants },
    { budget: 25000, spent: 0, step: 8000, exp: "2026-12-12T09:00:00.000Z", revoked: false, merchants: ["kutaisi-pharmacy", "kutaisi-grocery"] },
  );

  const again = await t.call("POST", "/vaults", t.vaultBody);
  assert.equal(again.status, 200);
  assert.equal(again.body.existing, true);
  assert.equal(t.sent.length, 1);
});

test("POST /vaults refuses bodies that disagree with the Gateway's signed mandate", async () => {
  const t = setup();
  assert.equal((await t.call("POST", "/vaults", { ...t.vaultBody, mandateHash: "0".repeat(64) })).body.error.code, "MANDATE_MISMATCH");
  assert.equal((await t.call("POST", "/vaults", { ...t.vaultBody, budgetTetri: 99999 })).body.error.code, "MANDATE_MISMATCH");
  assert.equal((await t.call("POST", "/vaults", { ...t.vaultBody, mandateId: "mnd_unknown000001" })).status, 404);
  assert.equal((await t.call("POST", "/vaults", { mandateId: MND })).status, 400);
  assert.equal(t.sent.length, 0);

  const fresh = setup(); // nothing cached yet
  fresh.setGatewayDown(true);
  assert.equal((await fresh.call("POST", "/vaults", fresh.vaultBody)).body.error.code, "GATEWAY_UNREACHABLE");
  assert.equal(fresh.sent.length, 0);
});

test("payments: below threshold pays without co-signature; retry returns the original", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  const pay = { orderId: "ord_grocery000001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 4500 };
  t.order(pay.orderId, pay.merchantId, pay.amountTetri);
  const r = await t.call("POST", "/payments", pay);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.approved], ["captured", false]);
  assert.deepEqual(t.sent.at(-1)!.extra, []);
  assert.equal(t.sent.at(-1)!.payer, t.config.agent.publicKey.base58);

  const replay = await t.call("POST", "/payments", pay);
  assert.equal(replay.body.replayed, true);
  assert.equal(t.sent.length, 2); // no second transaction
  const conflict = await t.call("POST", "/payments", { ...pay, amountTetri: 4600 });
  assert.equal(conflict.body.error.code, "ORDER_ALREADY_PAID");
});

test("payments: above threshold, approver co-signs only with a matching approved approval", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);

  t.order("ord_pharmacy00001", "kutaisi-pharmacy", 9430, "approved");
  const ok = await t.call("POST", "/payments", { orderId: "ord_pharmacy00001", mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: 9430 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.approved, true);
  assert.deepEqual(t.sent.at(-1)!.extra, [t.config.approver.publicKey.base58]);

  // pending approval: the Gateway has not said yes, so nothing is built or signed
  t.order("ord_pharmacy00002", "kutaisi-pharmacy", 9430, "pending");
  const sentBefore = t.sent.length;
  const approverBefore = t.approver.signed;
  const pending = await t.call("POST", "/payments", { orderId: "ord_pharmacy00002", mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: 9430 });
  assert.deepEqual([pending.status, pending.body.error.code, pending.body.error.details.reason], [422, "SIGN_REFUSED", "APPROVAL_MISSING"]);
  assert.deepEqual([t.sent.length, t.approver.signed], [sentBefore, approverBefore]);

  // approved for 94.30 but asked to pay 150: not the Gateway's order, so nothing is even built
  t.order("ord_pharmacy00003", "kutaisi-pharmacy", 9430, "approved");
  const signedBefore = [t.agent.signed, t.approver.signed];
  const bigger = await t.call("POST", "/payments", { orderId: "ord_pharmacy00003", mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: 15000 });
  assert.deepEqual([bigger.status, bigger.body.error.code, bigger.body.error.details.reason], [422, "SIGN_REFUSED", "ORDER_MISMATCH"]);
  assert.deepEqual([t.agent.signed, t.approver.signed], signedBefore);

  // no order at the Gateway at all (Gateway bypassed): refused before anything is built
  const bypass = await t.call("POST", "/payments", { orderId: "ord_hijacked00001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 12000 }); // within the 155.70 left
  assert.deepEqual([bypass.status, bypass.body.error.code, bypass.body.error.details.reason], [422, "SIGN_REFUSED", "ORDER_UNKNOWN"]);

  // a Gateway that wrongly said ALLOW above the vault threshold: no co-signature, the program refuses (lock #2)
  t.order("ord_grocery000009", "kutaisi-grocery", 12000);
  const wrongAllow = await t.call("POST", "/payments", { orderId: "ord_grocery000009", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 12000 });
  assert.deepEqual([wrongAllow.status, wrongAllow.body.error.details.programError], [422, "ApprovalRequired"]);
  assert.ok(t.logs.some((l) => l.includes("NO co-signature")));
  assert.deepEqual([t.sent.length, t.approver.signed], [sentBefore, approverBefore]);
});

test("payments: a shop outside the vault's list is refused on-chain; unknown shop and bad ids before sending", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  t.order("ord_market0000001", "kutaisi-market", 1000); // a fooled Gateway said ALLOW; the program still refuses
  const market = await t.call("POST", "/payments", { orderId: "ord_market0000001", mandateId: MND, merchantId: "kutaisi-market", amountTetri: 1000 });
  assert.deepEqual([market.status, market.body.error.details.programError], [422, "MerchantNotAllowed"]);
  assert.equal(t.accounts.has(receiptAddress(t.config.programId, vaultAddress(t.config.programId, Buffer.from(HASH, "hex")), "ord_market0000001").base58), false);

  const before = t.sent.length;
  assert.equal((await t.call("POST", "/payments", { orderId: "ord_x0000000001", mandateId: MND, merchantId: "tbilisi-shop", amountTetri: 100 })).body.error.code, "UNKNOWN_MERCHANT");
  assert.equal((await t.call("POST", "/payments", { orderId: "ord_" + "a".repeat(30), mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 100 })).status, 400);
  assert.equal((await t.call("POST", "/payments", { orderId: "ord_x0000000001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 0 })).status, 400);
  assert.equal(t.sent.length, before);
});

test("payments before the vault exists: 404 VAULT_NOT_FOUND", async () => {
  const t = setup();
  const r = await t.call("POST", "/payments", { orderId: "ord_grocery000001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 100 });
  assert.deepEqual([r.status, r.body.error.code], [404, "VAULT_NOT_FOUND"]);
});

test("revoke: owner signs once; repeated revoke is a no-op", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  const r = await t.call("POST", `/vaults/${MND}/revoke`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(t.sent.at(-1)!.payer, t.config.owner.publicKey.base58);
  assert.equal((await t.call("GET", `/vaults/${MND}`)).body.revoked, true);
  const again = await t.call("POST", `/vaults/${MND}/revoke`, {});
  assert.equal(again.body.alreadyRevoked, true);
});

const grocery = { orderId: "ord_grocery000001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 4500 };
/** The Gateway decided ALLOW for exactly the grocery payment. */
const allow = (t: ReturnType<typeof setup>) => t.order(grocery.orderId, grocery.merchantId, grocery.amountTetri);

test("fail closed: no payment without the Gateway's decision for exactly this order", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  const refusedAs = async (body: typeof grocery, status: number, code: string, reason: string, label: string) => {
    const r = await t.call("POST", "/payments", body);
    assert.deepEqual([r.status, r.body.error?.code, r.body.error?.details?.reason], [status, code, reason], `${label}: ${JSON.stringify(r.body)}`);
  };
  const order = (patch: Partial<Order>) => {
    allow(t);
    Object.assign(t.orders.get(grocery.orderId)!, patch);
  };

  // unknown order, under the 80 GEL threshold: the gap from the audit
  await refusedAs(grocery, 422, "SIGN_REFUSED", "ORDER_UNKNOWN", "unknown order");
  // known order, but not this payment
  allow(t);
  await refusedAs({ ...grocery, amountTetri: 4000 }, 422, "SIGN_REFUSED", "ORDER_MISMATCH", "wrong amount");
  await refusedAs({ ...grocery, merchantId: "kutaisi-pharmacy" }, 422, "SIGN_REFUSED", "ORDER_MISMATCH", "wrong merchant");
  order({ rail: "tbc" });
  await refusedAs(grocery, 422, "SIGN_REFUSED", "ORDER_MISMATCH", "other rail");
  // the Gateway did not (or not yet, or no longer) authorize it
  for (const status of ["pending_approval", "blocked", "failed", "held", "captured", "released", "refunded"] as const) {
    order({ status, decision: status === "blocked" ? "BLOCK" : "ALLOW" });
    await refusedAs(grocery, 422, "SIGN_REFUSED", "ORDER_NOT_AUTHORIZED", status);
  }
  order({ decision: "BLOCK" });
  await refusedAs(grocery, 422, "SIGN_REFUSED", "ORDER_NOT_AUTHORIZED", "BLOCK marked authorized");
  // STEP_UP: only an approved approval for the same order, merchant and amount counts
  for (const [status, patch, reason] of [
    ["denied", {}, "APPROVAL_MISSING"],
    ["expired", {}, "APPROVAL_MISSING"],
    ["approved", { amountTetri: 9999 }, "APPROVAL_MISMATCH"],
    ["approved", { merchantId: "kutaisi-pharmacy" }, "APPROVAL_MISMATCH"],
    ["approved", { orderId: "ord_other00000001" }, "APPROVAL_MISMATCH"],
  ] as const) {
    t.order(grocery.orderId, grocery.merchantId, grocery.amountTetri, status);
    Object.assign(t.approvals.get(t.orders.get(grocery.orderId)!.approvalId!)!, patch);
    await refusedAs(grocery, 422, "SIGN_REFUSED", reason, `STEP_UP ${status} ${JSON.stringify(patch)}`);
  }
  order({ decision: "STEP_UP" }); // STEP_UP with no approval id at all
  delete t.orders.get(grocery.orderId)!.approvalId;
  await refusedAs(grocery, 422, "SIGN_REFUSED", "APPROVAL_MISSING", "STEP_UP without approval");
  // the Gateway's mandate check passes but the order lookup fails, or answers nonsense
  allow(t);
  t.gw.ordersDown = true;
  const down = await t.call("POST", "/payments", grocery);
  assert.deepEqual([down.status, down.body.error.code], [502, "GATEWAY_UNREACHABLE"]);
  t.gw.ordersDown = false;
  t.gw.ordersGarbage = true;
  await refusedAs(grocery, 502, "GATEWAY_BAD_ANSWER", "ORDER_UNREADABLE", "garbage order");
  t.gw.ordersGarbage = false;

  // nothing above was built, simulated, signed or sent
  assert.deepEqual([t.agent.signed, t.approver.signed, t.chain.simulated.length, t.sent.length], [0, 0, 0, 1]); // the 1 is create_vault
  assert.ok(t.logs.some((l) => l.includes("ORDER_UNKNOWN") && l.includes("refused")));

  // and the same order, once the Gateway allows it, pays
  allow(t);
  const ok = await t.call("POST", "/payments", grocery);
  assert.deepEqual([ok.status, ok.body.status, ok.body.approved], [200, "captured", false]);
});

test("approved STEP_UP under the threshold (e.g. a price jump) pays without co-signature; replay still answers after capture", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  t.order(grocery.orderId, grocery.merchantId, grocery.amountTetri, "approved");
  const r = await t.call("POST", "/payments", grocery);
  assert.deepEqual([r.status, r.body.approved], [200, false], JSON.stringify(r.body));
  assert.deepEqual(t.sent.at(-1)!.extra, []);
  // The Gateway now records the order as captured; a retry still gets the original signature, nothing new is sent.
  t.orders.get(grocery.orderId)!.status = "captured";
  const sent = t.sent.length;
  const replay = await t.call("POST", "/payments", grocery);
  assert.deepEqual([replay.status, replay.body.replayed, replay.body.signature], [200, true, `sig-created-${receiptAddress(t.config.programId, vaultAddress(t.config.programId, Buffer.from(HASH, "hex")), grocery.orderId).base58.slice(0, 6)}`]);
  assert.equal(t.sent.length, sent);
});

test("payments: a refusing simulation means no key signs and nothing is sent", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  t.order(grocery.orderId, "kutaisi-market", grocery.amountTetri);
  const r = await t.call("POST", "/payments", { ...grocery, merchantId: "kutaisi-market" });
  assert.deepEqual([r.status, r.body.error.code, r.body.error.details.reason, r.body.error.details.programError], [422, "VAULT_REJECTED", "SIMULATION_FAILED", "MerchantNotAllowed"]);
  assert.deepEqual([t.agent.signed, t.approver.signed, t.sent.length], [0, 0, 1]); // the 1 is create_vault
});

test("payments: a simulation that moves a different amount is refused unsigned", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  const shop = t.config.merchants.get("kutaisi-grocery")!;
  allow(t);
  t.chain.hooks.afterSimulate = (post) => post.set(shop.tokenAccount.base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(t.config.mint, shop.wallet, 9999n) });
  const r = await t.call("POST", "/payments", grocery);
  assert.deepEqual([r.status, r.body.error.code, r.body.error.details.reason], [422, "SIGN_REFUSED", "BALANCE_DELTA_MISMATCH"]);
  assert.deepEqual([t.agent.signed, t.sent.length, t.chain.simulated.length], [0, 1, 2]); // re-read once, then refused
});

test("payments: a vault that differs from the signed mandate (created by someone else first) is not paid from", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  const key = vaultAddress(t.config.programId, Buffer.from(HASH, "hex")).base58;
  const real = decodeVault(t.accounts.get(key)!.data);
  allow(t);
  for (const forged of [{ ...real, stepUpAbove: 25000 }, { ...real, owner: randomKeypair().publicKey }, { ...real, merchants: [...real.merchants, randomKeypair().publicKey] }]) {
    t.accounts.set(key, { owner: t.config.programId.base58, data: vaultData(forged) });
    const r = await t.call("POST", "/payments", grocery);
    assert.deepEqual([r.status, r.body.error.details.reason], [422, "VAULT_STATE_MISMATCH"]);
  }
  assert.deepEqual([t.agent.signed, t.sent.length], [0, 1]);
});

test("Gateway gone: fails closed, even with the mandate cached; nothing is signed or sent", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  allow(t);
  t.setGatewayDown(true);
  for (const [path, body] of [["/payments", grocery], ["/vaults", t.vaultBody]] as const) {
    const r = await t.call("POST", path, body);
    assert.deepEqual([r.status, r.body.error.code], [502, "GATEWAY_UNREACHABLE"], path);
  }
  assert.deepEqual([t.agent.signed, t.sent.length], [0, 1]);
});

test("revoked, expired, unknown or unclear mandate: no vault is created and nothing is paid; active works", async () => {
  const cases = [
    [{ status: "revoked" }, 409, "MANDATE_REVOKED"],
    [{ revocation: "pending" }, 409, "MANDATE_REVOKED"],
    [{ revocation: "confirmed" }, 409, "MANDATE_REVOKED"],
    [{ status: "expired" }, 409, "MANDATE_EXPIRED"],
    [{ known: false }, 404, "MANDATE_NOT_FOUND"],
    [{ status: "paused" }, 502, "GATEWAY_BAD_ANSWER"],
    [{ revocation: "?" }, 502, "GATEWAY_BAD_ANSWER"],
  ] as const;
  for (const [says, status, code] of cases) {
    const fresh = setup();
    Object.assign(fresh.gw, says);
    const created = await fresh.call("POST", "/vaults", fresh.vaultBody);
    assert.deepEqual([created.status, created.body.error.code], [status, code], JSON.stringify(says));
    assert.equal(fresh.sent.length, 0);

    const t = setup(); // vault made while active, mandate cached
    assert.equal((await t.call("POST", "/vaults", t.vaultBody)).status, 201);
    allow(t);
    Object.assign(t.gw, says);
    const paid = await t.call("POST", "/payments", grocery);
    assert.deepEqual([paid.status, paid.body.error.code], [status, code], JSON.stringify(says));
    assert.deepEqual([t.agent.signed, t.sent.length], [0, 1]);
  }
  const live = setup();
  await live.call("POST", "/vaults", live.vaultBody);
  allow(live);
  assert.equal((await live.call("POST", "/payments", grocery)).status, 200);
});

test("a revoked mandate: an already paid order still replays, and the vault can still be revoked", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  allow(t);
  await t.call("POST", "/payments", grocery);
  Object.assign(t.gw, { status: "revoked", revocation: "pending" });
  assert.equal((await t.call("POST", "/payments", grocery)).body.replayed, true);
  assert.equal((await t.call("POST", `/vaults/${MND}/revoke`, {})).status, 200);
});

test("a revoke that lands while the vault is being created closes the new vault", async () => {
  const t = setup();
  const send = t.chain.rpc.sendAndConfirm;
  t.chain.rpc.sendAndConfirm = async (...args) => {
    const signature = await send(...args);
    t.gw.status = "revoked";
    return signature;
  };
  const r = await t.call("POST", "/vaults", t.vaultBody);
  assert.deepEqual([r.status, r.body.error.code, r.body.error.details.vaultRevoked], [409, "MANDATE_REVOKED", true]);
  assert.equal((await t.call("GET", `/vaults/${MND}`)).body.revoked, true);
});

test("GET /vaults returns chain state, remaining allowance, receipts and explorer links", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  allow(t);
  const paid = await t.call("POST", "/payments", grocery);
  const { status, body } = await t.call("GET", `/vaults/${MND}`);
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([body.owner, body.agent, body.approver, body.mint], [t.config.owner, t.config.agent, t.config.approver].map((k) => k.publicKey.base58).concat(t.config.mint.base58));
  assert.deepEqual([body.budgetTetri, body.spentTetri, body.remainingTetri, body.vaultBalanceTetri, body.stepUpAboveTetri], [25000, 4500, 20500, 20500, 8000]);
  assert.deepEqual([body.revoked, body.receiptCount, body.receipts.length], [false, 1, 1]);
  const [rc] = body.receipts;
  assert.deepEqual([rc.orderId, rc.merchant, rc.amountTetri, rc.approved], [grocery.orderId, "kutaisi-grocery", 4500, false]);
  assert.equal(rc.receipt, receiptAddress(t.config.programId, pubkey(body.vault), grocery.orderId).base58);
  assert.ok(rc.signature && rc.explorer.includes("/tx/") && body.explorerLinks.vaultToken.includes("cluster=devnet"));
  assert.equal(paid.body.status, "captured");

  t.chain.rpc.findAccounts = async () => {
    throw new Error("getProgramAccounts disabled");
  };
  const degraded = (await t.call("GET", `/vaults/${MND}`)).body;
  assert.deepEqual([degraded.spentTetri, degraded.receipts, degraded.receiptCount], [4500, null, null]);
});

test("POST /vaults: an address somebody else took is VAULT_ADDRESS_TAKEN, not 'existing'", async () => {
  const model = setup();
  await model.call("POST", "/vaults", model.vaultBody);
  const address = (t: ReturnType<typeof setup>) => vaultAddress(t.config.programId, Buffer.from(HASH, "hex"));
  for (const [field, value] of [["owner", randomKeypair().publicKey], ["agent", randomKeypair().publicKey], ["stepUpAbove", 25000]] as const) {
    const t = setup();
    await t.call("POST", "/vaults", t.vaultBody);
    const key = address(t).base58;
    t.accounts.set(key, { owner: t.config.programId.base58, data: vaultData({ ...decodeVault(t.accounts.get(key)!.data), [field]: value }) });
    for (const [method, path, body] of [["POST", "/vaults", t.vaultBody], ["GET", `/vaults/${MND}`, undefined]] as const) {
      const r = await t.call(method, path, body);
      assert.deepEqual([r.status, r.body.error.code], [409, "VAULT_ADDRESS_TAKEN"], `${method} ${field}`);
      assert.equal(r.body.error.details.vault, key);
    }
    const revoke = await t.call("POST", `/vaults/${MND}/revoke`, {});
    assert.equal(revoke.status, field === "owner" ? 409 : 200, "our own vault can always be revoked; a stranger's is not touched");
    assert.equal(t.sent.length, field === "owner" ? 1 : 2);
  }
});

test("POST /vaults: a foreign account or a pre-made token account also blocks; stray lamports do not", async () => {
  const at = (t: ReturnType<typeof setup>) => vaultAddress(t.config.programId, Buffer.from(HASH, "hex"));
  const foreign = setup();
  foreign.accounts.set(at(foreign).base58, { owner: randomKeypair().publicKey.base58, data: new Uint8Array(10) });
  assert.equal((await foreign.call("POST", "/vaults", foreign.vaultBody)).body.error.code, "VAULT_ADDRESS_TAKEN");

  const token = setup();
  token.accounts.set(associatedTokenAddress(at(token), token.config.mint).base58, { owner: TOKEN_PROGRAM.base58, data: tokenData(token.config.mint, at(token), 0n) });
  assert.equal((await token.call("POST", "/vaults", token.vaultBody)).body.error.code, "VAULT_ADDRESS_TAKEN");
  assert.deepEqual([foreign.sent.length, token.sent.length], [0, 0]);

  const dust = setup();
  dust.accounts.set(at(dust).base58, { owner: SYSTEM_PROGRAM.base58, data: new Uint8Array(0) });
  assert.equal((await dust.call("POST", "/vaults", dust.vaultBody)).status, 201);
});

test("POST /vaults: an address taken while our transaction is in flight is reported as taken", async () => {
  const t = setup();
  const key = vaultAddress(t.config.programId, Buffer.from(HASH, "hex")).base58;
  t.chain.rpc.sendAndConfirm = async () => {
    t.accounts.set(key, { owner: randomKeypair().publicKey.base58, data: new Uint8Array(1) });
    throw new TxError({ InstructionError: [0, { Custom: 0 }] }, ["already in use"]);
  };
  assert.equal((await t.call("POST", "/vaults", t.vaultBody)).body.error.code, "VAULT_ADDRESS_TAKEN");
});

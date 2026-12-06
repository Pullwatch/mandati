import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SignedMandate, mandateHash } from "@mandati/shared";
import type { Approval, Order } from "@mandati/shared";
import { createApp, GatewayUnreachable, type GatewayClient } from "../src/app.ts";
import type { Config, Merchant } from "../src/config.ts";
import { associatedTokenAddress, pubkey, TOKEN_PROGRAM, type Rpc } from "../src/solana.ts";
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
  let gatewayDown = false;
  const gateway: GatewayClient = {
    async getMandate(id) {
      if (gatewayDown) throw new GatewayUnreachable("down");
      return id === MND ? { signed } : null;
    },
    async getOrder(id) {
      return orders.get(id) ?? null;
    },
    async getApproval(id) {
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
  return { config, chain, call, sent, accounts, agent, approver, order, orders, approvals, vaultBody, logs, setGatewayDown: (v: boolean) => (gatewayDown = v) };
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

  // pending approval: no co-signature, the program refuses
  t.order("ord_pharmacy00002", "kutaisi-pharmacy", 9430, "pending");
  const sentBefore = t.sent.length;
  const approverBefore = t.approver.signed;
  const pending = await t.call("POST", "/payments", { orderId: "ord_pharmacy00002", mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: 9430 });
  assert.equal(pending.status, 422);
  assert.deepEqual([pending.body.error.code, pending.body.error.details.programError], ["VAULT_REJECTED", "ApprovalRequired"]);
  assert.deepEqual([t.sent.length, t.approver.signed], [sentBefore, approverBefore]);

  // approved for 94.30 but asked to pay 150: not the Gateway's order, so nothing is even built
  t.order("ord_pharmacy00003", "kutaisi-pharmacy", 9430, "approved");
  const signedBefore = [t.agent.signed, t.approver.signed];
  const bigger = await t.call("POST", "/payments", { orderId: "ord_pharmacy00003", mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: 15000 });
  assert.deepEqual([bigger.status, bigger.body.error.code, bigger.body.error.details.reason], [422, "SIGN_REFUSED", "ORDER_MISMATCH"]);
  assert.deepEqual([t.agent.signed, t.approver.signed], signedBefore);

  // no order at the Gateway at all (Gateway bypassed)
  const bypass = await t.call("POST", "/payments", { orderId: "ord_hijacked00001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 12000 }); // within the 155.70 left
  assert.equal(bypass.body.error.details.programError, "ApprovalRequired");
  assert.ok(t.logs.some((l) => l.includes("NO co-signature")));
});

test("payments: a shop outside the vault's list is refused on-chain; unknown shop and bad ids before sending", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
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

test("payments: a refusing simulation means no key signs and nothing is sent", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  const r = await t.call("POST", "/payments", { ...grocery, merchantId: "kutaisi-market" });
  assert.deepEqual([r.status, r.body.error.code, r.body.error.details.reason, r.body.error.details.programError], [422, "VAULT_REJECTED", "SIMULATION_FAILED", "MerchantNotAllowed"]);
  assert.deepEqual([t.agent.signed, t.approver.signed, t.sent.length], [0, 0, 1]); // the 1 is create_vault
});

test("payments: a simulation that moves a different amount is refused unsigned", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  const shop = t.config.merchants.get("kutaisi-grocery")!;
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
  for (const forged of [{ ...real, stepUpAbove: 25000 }, { ...real, owner: randomKeypair().publicKey }, { ...real, merchants: [...real.merchants, randomKeypair().publicKey] }]) {
    t.accounts.set(key, { owner: t.config.programId.base58, data: vaultData(forged) });
    const r = await t.call("POST", "/payments", grocery);
    assert.deepEqual([r.status, r.body.error.details.reason], [422, "VAULT_STATE_MISMATCH"]);
  }
  assert.deepEqual([t.agent.signed, t.sent.length], [0, 1]);
});

test("payments with the Gateway gone: the mandate is cached, no co-signature, the program's limits still apply", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
  t.setGatewayDown(true);
  const big = await t.call("POST", "/payments", { ...grocery, amountTetri: 9000 });
  assert.equal(big.body.error.details.programError, "ApprovalRequired");
  assert.equal(t.approver.signed, 0);
});

test("GET /vaults returns chain state, remaining allowance, receipts and explorer links", async () => {
  const t = setup();
  await t.call("POST", "/vaults", t.vaultBody);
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

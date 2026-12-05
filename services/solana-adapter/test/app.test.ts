import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SignedMandate, mandateHash } from "@mandati/shared";
import type { Approval, Order } from "@mandati/shared";
import { createApp, GatewayUnreachable, type GatewayClient } from "../src/app.ts";
import type { Config, Merchant } from "../src/config.ts";
import { associatedTokenAddress, pubkey, Reader, TxError, Writer, type Instruction, type Keypair, type Rpc } from "../src/solana.ts";
import { DISCRIMINATORS, receiptAddress, vaultAddress } from "../src/vault.ts";
import { randomKeypair } from "./helpers.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(import.meta.resolve(`@mandati/shared/fixtures/${name}`)), "utf8"));
const signed = SignedMandate.parse(fixture("mandate.signed.json")); // 250 GEL, approval above 80 GEL, pharmacy+grocery, no merchant list
const MND = signed.mandate.id;
const HASH = await mandateHash(signed.mandate);

function setup() {
  const owner = randomKeypair();
  const agent = randomKeypair();
  const approver = randomKeypair();
  const programId = pubkey(new Uint8Array(32).fill(42));
  const mint = pubkey(new Uint8Array(32).fill(43));
  const merchants = new Map<string, Merchant>();
  for (const [id, category] of [["kutaisi-pharmacy", "pharmacy"], ["kutaisi-grocery", "grocery"], ["kutaisi-market", "other"]] as const) {
    const wallet = randomKeypair().publicKey;
    merchants.set(id, { id, category, wallet, tokenAccount: associatedTokenAddress(wallet, mint) });
  }
  const config: Config = { rpcUrl: "fake", cluster: "devnet", programId, mint, owner, ownerToken: pubkey(new Uint8Array(32).fill(44)), agent, approver, merchants };

  // ---- fake chain: stores accounts, enforces the merchant list and the approver co-signature ----
  const accounts = new Map<string, Uint8Array>();
  const sent: { payer: string; ixs: Instruction[]; extra: string[] }[] = [];
  const tokenOwner = new Map([...merchants.values()].map((m) => [m.tokenAccount.base58, m.wallet.base58]));
  let down = false;
  const rpc: Rpc = {
    async getAccountData(a) {
      if (down) throw new TxError("never", []);
      return accounts.get(a.base58) ?? null;
    },
    async firstSignature(a) {
      return accounts.has(a.base58) ? `sig-created-${a.base58.slice(0, 6)}` : null;
    },
    async sendAndConfirm(payer: Keypair, ixs: Instruction[], extra: Keypair[] = []) {
      sent.push({ payer: payer.publicKey.base58, ixs, extra: extra.map((k) => k.publicKey.base58) });
      const ix = ixs[0]!;
      const disc = [...ix.data.subarray(0, 8)];
      const refuse = (code: number) => {
        throw new TxError({ InstructionError: [0, { Custom: code }] }, [`Program log: AnchorError ${code}`]);
      };
      if (disc.join() === DISCRIMINATORS.create_vault.join()) {
        const r = new Reader(ix.data.subarray(8));
        const hash = r.bytes(32);
        const id = r.string();
        const [budget, step, exp] = [r.u64(), r.u64(), r.i64()];
        const [ag, ap] = [r.pubkey(), r.pubkey()];
        const ms = Array.from({ length: r.u32() }, () => r.pubkey());
        const w = new Writer().raw(DISCRIMINATORS.Vault).raw(payer.publicKey.bytes).raw(ag.bytes).raw(ap.bytes).raw(mint.bytes).raw(hash).string(id).u64(budget).u64(0).u64(step).i64(exp).u8(0).u32(ms.length);
        for (const m of ms) w.raw(m.bytes);
        accounts.set(ix.keys[1]!.pubkey.base58, w.u8(255).done());
      } else if (disc.join() === DISCRIMINATORS.pay.join()) {
        const r = new Reader(ix.data.subarray(8));
        const orderId = r.string();
        const amount = Number(r.u64());
        const vaultKey = ix.keys[2]!.pubkey.base58;
        const v = new Reader(accounts.get(vaultKey)!.subarray(8 + 32 * 4 + 32));
        v.string();
        v.u64();
        v.u64();
        const step = Number(v.u64());
        v.i64();
        v.u8();
        const allowed = Array.from({ length: v.u32() }, () => v.pubkey().base58);
        const merchantWallet = tokenOwner.get(ix.keys[4]!.pubkey.base58)!;
        if (!allowed.includes(merchantWallet)) refuse(6003);
        if (amount > step && !ix.keys[1]!.isSigner) refuse(6004);
        accounts.set(ix.keys[6]!.pubkey.base58, new Writer().raw(DISCRIMINATORS.Receipt).raw(pubkey(vaultKey).bytes).string(orderId).raw(pubkey(merchantWallet).bytes).u64(amount).i64(1).u8(ix.keys[1]!.isSigner ? 1 : 0).u8(255).done());
      } else if (disc.join() === DISCRIMINATORS.revoke.join()) {
        const data = accounts.get(ix.keys[1]!.pubkey.base58)!;
        // revoked flag: after disc, 5x32 bytes, the mandate id string, 3x u64 and an i64
        const idLen = Buffer.from(data).readUInt32LE(8 + 32 * 5);
        data[8 + 32 * 5 + 4 + idLen + 32] = 1;
      }
      return `sig-${sent.length}`;
    },
  };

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
  return { config, call, sent, accounts, order, orders, approvals, vaultBody, logs, setGatewayDown: (v: boolean) => (gatewayDown = v), setDown: (v: boolean) => (down = v) };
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
  const pending = await t.call("POST", "/payments", { orderId: "ord_pharmacy00002", mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: 9430 });
  assert.equal(pending.status, 422);
  assert.deepEqual([pending.body.error.code, pending.body.error.details.programError], ["VAULT_REJECTED", "ApprovalRequired"]);
  assert.deepEqual(t.sent.at(-1)!.extra, []);

  // approved for 94.30 but asked to pay 150: no co-signature
  t.order("ord_pharmacy00003", "kutaisi-pharmacy", 9430, "approved");
  const bigger = await t.call("POST", "/payments", { orderId: "ord_pharmacy00003", mandateId: MND, merchantId: "kutaisi-pharmacy", amountTetri: 15000 });
  assert.equal(bigger.body.error.details.programError, "ApprovalRequired");

  // no order at the Gateway at all (Gateway bypassed)
  const bypass = await t.call("POST", "/payments", { orderId: "ord_hijacked00001", mandateId: MND, merchantId: "kutaisi-grocery", amountTetri: 20000 });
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

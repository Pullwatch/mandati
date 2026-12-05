// solana-adapter (:4300): lock #2. Turns Gateway rail calls into mandate_vault transactions on devnet.
// Every limit is enforced by the program on-chain; this service only builds and signs transactions.
// Trust: the mandate (budget, threshold, merchants, expiry) is read from the Gateway and its
// signature verified here; the approver key co-signs only when the Gateway shows an approved
// approval for exactly this order, merchant and amount. Otherwise the payment is still sent
// without the co-signature and the program refuses it (ApprovalRequired).
import { Hono, type Context } from "hono";
import { z } from "zod";
import { Hex64, MandateId, MerchantId, mandateHash, OrderId, PositiveTetri, verifySignedMandate } from "@mandati/shared";
import type { Approval, Order, SignedMandate } from "@mandati/shared";
import type { Config, Merchant } from "./config.ts";
import { RpcError, TxError, type Pubkey, type Rpc } from "./solana.ts";
import { createVaultIx, decodeReceipt, decodeVault, MAX_ID_LEN, MAX_MERCHANTS, payIx, programErrorName, receiptAddress, revokeIx, vaultAddress } from "./vault.ts";

export class GatewayUnreachable extends Error {}

export type GatewayClient = {
  getMandate(id: string): Promise<{ signed: SignedMandate } | null>;
  getOrder(id: string): Promise<Order | null>;
  getApproval(id: string): Promise<Approval | null>;
};

export function httpGateway(baseUrl: string): GatewayClient {
  async function get<T>(p: string): Promise<T | null> {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${p}`, { signal: AbortSignal.timeout(5000) });
    } catch (e) {
      throw new GatewayUnreachable(`${p}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new GatewayUnreachable(`${p}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    getMandate: (id) => get(`/mandates/${encodeURIComponent(id)}`),
    getOrder: (id) => get(`/orders/${encodeURIComponent(id)}`),
    getApproval: (id) => get(`/approvals/${encodeURIComponent(id)}`),
  };
}

const VaultBody = z.object({
  mandateId: MandateId,
  mandateHash: Hex64,
  budgetTetri: PositiveTetri,
  expiresAt: z.string(),
  allowedMerchants: z.array(MerchantId),
});

const PaymentBody = z
  .object({ orderId: OrderId, mandateId: MandateId, merchantId: MerchantId, amountTetri: PositiveTetri })
  .strict();

type ErrStatus = 400 | 403 | 404 | 409 | 422 | 502 | 503;
const fail = (c: Context, status: ErrStatus, code: string, message: string, details?: unknown) =>
  c.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);

export type AppDeps =
  | { ok: true; config: Config; rpc: Rpc; gateway: GatewayClient; log?: (line: string) => void }
  | { ok: false; missing: string[] };

export function createApp(deps: AppDeps) {
  const app = new Hono();

  app.get("/health", (c) =>
    deps.ok
      ? c.json({ ok: true, service: "solana-adapter", mode: deps.config.cluster, programId: deps.config.programId.base58, agent: deps.config.agent.publicKey.base58 })
      : c.json({ ok: true, service: "solana-adapter", mode: "unconfigured", missing: deps.missing }),
  );

  if (!deps.ok) {
    app.all("*", (c) => fail(c, 503, "SOLANA_NOT_CONFIGURED", "solana-adapter has no devnet keys/config on this machine", { missing: deps.missing }));
    return app;
  }

  const { config: cfg, rpc, gateway } = deps;
  const log = deps.log ?? ((l: string) => console.log(`[solana-adapter] ${l}`));
  const explorer = (kind: "tx" | "address", id: string) => `https://explorer.solana.com/${kind}/${id}?cluster=${cfg.cluster}`;

  // Signed mandates never change, so a verified one is cached.
  const mandates = new Map<string, { signed: SignedMandate; hash: string; vault: Pubkey }>();
  async function mandate(id: string) {
    const hit = mandates.get(id);
    if (hit) return hit;
    const row = await gateway.getMandate(id);
    if (!row) return null;
    if (!(await verifySignedMandate(row.signed))) throw new Error(`mandate ${id}: signature does not verify`);
    const hash = await mandateHash(row.signed.mandate);
    const entry = { signed: row.signed, hash, vault: vaultAddress(cfg.programId, Buffer.from(hash, "hex")) };
    mandates.set(id, entry);
    return entry;
  }

  /** Maps thrown errors to responses: program refusals 422, infrastructure 502. */
  function failFrom(c: Context, e: unknown, what: string) {
    if (e instanceof TxError) {
      const programError = programErrorName(e.err, e.logs);
      log(`${what}: program refused: ${programError}`);
      return fail(c, 422, "VAULT_REJECTED", `mandate_vault refused: ${programError}`, { programError, logs: e.logs.slice(-6) });
    }
    if (e instanceof GatewayUnreachable) return fail(c, 502, "GATEWAY_UNREACHABLE", e.message);
    if (e instanceof RpcError) return fail(c, 502, "SOLANA_UNAVAILABLE", e.message);
    return fail(c, 502, "SOLANA_UNAVAILABLE", e instanceof Error ? e.message : String(e));
  }

  async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return { ok: false, res: fail(c, 400, "INVALID_JSON", "body is not valid JSON") };
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, res: fail(c, 400, "INVALID_INPUT", z.prettifyError(parsed.error), parsed.error.issues) };
  }

  /** Merchant wallets the vault may pay: the mandate's list, or every known shop in an allowed category. */
  function vaultMerchants(m: SignedMandate["mandate"]): { merchants: Merchant[]; unknown: string[] } {
    const ids = m.allowedMerchants ?? [...cfg.merchants.values()].filter((x) => x.category && m.allowedCategories.includes(x.category)).map((x) => x.id);
    const merchants = ids.map((id) => cfg.merchants.get(id)).filter((x): x is Merchant => !!x);
    return { merchants, unknown: ids.filter((id) => !cfg.merchants.has(id)) };
  }

  // ---------- POST /vaults ----------
  app.post("/vaults", async (c) => {
    const body = await readBody(c, VaultBody);
    if (!body.ok) return body.res;
    const b = body.data;
    try {
      const md = await mandate(b.mandateId);
      if (!md) return fail(c, 404, "MANDATE_NOT_FOUND", `the Gateway does not know mandate ${b.mandateId}`);
      const m = md.signed.mandate;
      if (md.hash !== b.mandateHash) return fail(c, 409, "MANDATE_MISMATCH", "mandateHash does not match the Gateway's signed mandate");
      if (m.budgetTetri !== b.budgetTetri || Date.parse(m.expiresAt) !== Date.parse(b.expiresAt))
        return fail(c, 409, "MANDATE_MISMATCH", "budgetTetri / expiresAt do not match the signed mandate");
      if (!m.rails.includes("solana")) return fail(c, 400, "RAIL_NOT_ALLOWED", "the mandate does not allow the solana rail");
      if (Buffer.byteLength(m.id) > MAX_ID_LEN) return fail(c, 400, "INVALID_INPUT", `mandate id longer than ${MAX_ID_LEN} bytes cannot go on-chain`);

      const { merchants, unknown } = vaultMerchants(m);
      if (merchants.length === 0) return fail(c, 422, "NO_SOLANA_MERCHANTS", "no allowed merchant has a devnet wallet", { unknown });
      if (merchants.length > MAX_MERCHANTS) return fail(c, 422, "TOO_MANY_MERCHANTS", `a vault holds at most ${MAX_MERCHANTS} merchants`);

      const existing = await rpc.getAccountData(md.vault);
      if (existing) {
        log(`vault for ${m.id} already exists: ${md.vault.base58}`);
        return c.json({ vault: md.vault.base58, signature: await rpc.firstSignature(md.vault), existing: true });
      }

      const signature = await rpc.sendAndConfirm(cfg.owner, [
        createVaultIx({
          programId: cfg.programId,
          owner: cfg.owner.publicKey,
          mint: cfg.mint,
          ownerToken: cfg.ownerToken,
          args: {
            mandateHash: Buffer.from(md.hash, "hex"),
            mandateId: m.id,
            budget: m.budgetTetri,
            stepUpAbove: m.stepUpAboveTetri,
            expiresAt: Math.floor(Date.parse(m.expiresAt) / 1000),
            agent: cfg.agent.publicKey,
            approver: cfg.approver.publicKey,
            merchants: merchants.map((x) => x.wallet),
          },
        }),
      ]);
      log(`vault ${md.vault.base58} for ${m.id}: ${m.budgetTetri} tetri, merchants ${merchants.map((x) => x.id).join(",")}${unknown.length ? ` (no wallet: ${unknown.join(",")})` : ""}  ${explorer("tx", signature)}`);
      return c.json({ vault: md.vault.base58, signature, merchants: merchants.map((x) => x.id), explorer: explorer("tx", signature) }, 201);
    } catch (e) {
      return failFrom(c, e, `create vault ${b.mandateId}`);
    }
  });

  // ---------- GET /vaults/:mandateId ----------
  app.get("/vaults/:mandateId", async (c) => {
    const id = c.req.param("mandateId");
    try {
      const md = await mandate(id);
      if (!md) return fail(c, 404, "MANDATE_NOT_FOUND", `the Gateway does not know mandate ${id}`);
      const data = await rpc.getAccountData(md.vault);
      if (!data) return fail(c, 404, "VAULT_NOT_FOUND", `no vault on-chain for ${id}`, { vault: md.vault.base58 });
      const v = decodeVault(data);
      return c.json({
        vault: md.vault.base58,
        mandateHash: v.mandateHash,
        budgetTetri: v.budget,
        spentTetri: v.spent,
        stepUpAboveTetri: v.stepUpAbove,
        expiresAt: new Date(v.expiresAt * 1000).toISOString(),
        revoked: v.revoked,
        merchants: v.merchants.map((w) => [...cfg.merchants.values()].find((x) => x.wallet.base58 === w.base58)?.id ?? w.base58),
        explorer: explorer("address", md.vault.base58),
      });
    } catch (e) {
      return failFrom(c, e, `read vault ${id}`);
    }
  });

  /** The approver co-signs only for an approved approval that matches this exact payment. */
  async function approvalProof(p: z.infer<typeof PaymentBody>): Promise<{ ok: true; approvalId: string } | { ok: false; reason: string }> {
    const order = await gateway.getOrder(p.orderId);
    if (!order) return { ok: false, reason: "order unknown to the Gateway" };
    if (order.mandateId !== p.mandateId || order.merchantId !== p.merchantId || order.amountTetri !== p.amountTetri || order.rail !== "solana")
      return { ok: false, reason: "order does not match the payment" };
    if (!order.approvalId) return { ok: false, reason: "order has no approval" };
    const a = await gateway.getApproval(order.approvalId);
    if (!a || a.status !== "approved") return { ok: false, reason: `approval ${order.approvalId} is ${a?.status ?? "unknown"}` };
    if (a.orderId !== p.orderId || a.amountTetri !== p.amountTetri || a.merchantId !== p.merchantId || a.mandateId !== p.mandateId)
      return { ok: false, reason: "approval does not match the payment" };
    return { ok: true, approvalId: a.id };
  }

  // ---------- POST /payments ----------
  app.post("/payments", async (c) => {
    const body = await readBody(c, PaymentBody);
    if (!body.ok) return body.res;
    const p = body.data;
    if (Buffer.byteLength(p.orderId) > MAX_ID_LEN) return fail(c, 400, "INVALID_INPUT", `order id longer than ${MAX_ID_LEN} bytes cannot go on-chain`);
    try {
      const md = await mandate(p.mandateId);
      if (!md) return fail(c, 404, "MANDATE_NOT_FOUND", `the Gateway does not know mandate ${p.mandateId}`);
      const merchant = cfg.merchants.get(p.merchantId);
      if (!merchant) return fail(c, 422, "UNKNOWN_MERCHANT", `${p.merchantId} has no devnet wallet`);
      const vaultData = await rpc.getAccountData(md.vault);
      if (!vaultData) return fail(c, 404, "VAULT_NOT_FOUND", `no vault on-chain for ${p.mandateId}`, { vault: md.vault.base58 });
      const vault = decodeVault(vaultData);

      // Retry of an order that is already paid: answer with the original transaction.
      const receipt = receiptAddress(cfg.programId, md.vault, p.orderId);
      const paid = await rpc.getAccountData(receipt);
      if (paid) {
        const r = decodeReceipt(paid);
        if (r.amount !== p.amountTetri || r.merchant.base58 !== merchant.wallet.base58)
          return fail(c, 409, "ORDER_ALREADY_PAID", `order ${p.orderId} was already paid with a different amount or merchant`);
        return c.json({ signature: await rpc.firstSignature(receipt), status: "captured", approved: r.approved, replayed: true });
      }

      let coSign = false;
      if (p.amountTetri > vault.stepUpAbove) {
        const proof = await approvalProof(p);
        coSign = proof.ok;
        log(proof.ok ? `${p.orderId}: above threshold, approver co-signs (${proof.approvalId})` : `${p.orderId}: above threshold, NO co-signature (${proof.reason}); the program decides`);
      }
      const signature = await rpc.sendAndConfirm(
        cfg.agent,
        [
          payIx({
            programId: cfg.programId,
            agent: cfg.agent.publicKey,
            approver: coSign ? cfg.approver.publicKey : null,
            vault: md.vault,
            mint: cfg.mint,
            merchantToken: merchant.tokenAccount,
            orderId: p.orderId,
            amount: p.amountTetri,
          }),
        ],
        coSign ? [cfg.approver] : [],
      );
      log(`paid ${p.orderId}: ${p.amountTetri} tetri -> ${p.merchantId}${coSign ? " (co-signed)" : ""}  ${explorer("tx", signature)}`);
      return c.json({ signature, status: "captured", approved: coSign, explorer: explorer("tx", signature) });
    } catch (e) {
      return failFrom(c, e, `pay ${p.orderId}`);
    }
  });

  // ---------- POST /vaults/:mandateId/revoke ----------
  app.post("/vaults/:mandateId/revoke", async (c) => {
    const id = c.req.param("mandateId");
    try {
      const md = await mandate(id);
      if (!md) return fail(c, 404, "MANDATE_NOT_FOUND", `the Gateway does not know mandate ${id}`);
      const data = await rpc.getAccountData(md.vault);
      if (!data) return fail(c, 404, "VAULT_NOT_FOUND", `no vault on-chain for ${id}`, { vault: md.vault.base58 });
      if (decodeVault(data).revoked) return c.json({ signature: null, alreadyRevoked: true });
      const signature = await rpc.sendAndConfirm(cfg.owner, [
        revokeIx({ programId: cfg.programId, owner: cfg.owner.publicKey, vault: md.vault, mint: cfg.mint, ownerToken: cfg.ownerToken }),
      ]);
      log(`revoked vault for ${id}  ${explorer("tx", signature)}`);
      return c.json({ signature, explorer: explorer("tx", signature) });
    } catch (e) {
      return failFrom(c, e, `revoke ${id}`);
    }
  });

  return app;
}

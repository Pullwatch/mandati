// solana-adapter (:4300): lock #2. Turns Gateway rail calls into mandate_vault transactions on devnet.
// The program enforces the vault limits on-chain; this service builds payments, and guard.ts decodes
// and simulates each one before any key signs it.
// Trust: the mandate (budget, threshold, merchants, expiry) is read from the Gateway and its
// signature verified here; before a vault is created or a payment built, the Gateway is asked again
// whether the mandate is still live, and no answer means no (fail closed). A payment is built only
// for an order the Gateway itself authorized (ALLOW, or STEP_UP with an approved approval) for exactly
// this mandate, merchant, amount and rail; an unknown, different or undecided order is refused
// before any key signs. The approver key co-signs only for such an approved STEP_UP.
import { Hono, type Context } from "hono";
import { z } from "zod";
import { Hex64, MandateId, MerchantId, mandateHash, OrderId, PositiveTetri, verifySignedMandate } from "@mandati/shared";
import { Order } from "@mandati/shared";
import type { Approval, SignedMandate } from "@mandati/shared";
import type { Config, Merchant } from "./config.ts";
import { SignRefused, signCheckedPay, vaultDifferences, type VaultExpectation } from "./guard.ts";
import { associatedTokenAddress, compileMessage, RpcError, SYSTEM_PROGRAM, TxError, type Pubkey, type Rpc } from "./solana.ts";
import { createVaultIx, decodeReceipt, decodeVault, DISCRIMINATORS, MAX_ID_LEN, MAX_MERCHANTS, payIx, programErrorName, receiptAddress, revokeIx, vaultAddress } from "./vault.ts";

export class GatewayUnreachable extends Error {}

export type GatewayClient = {
  getMandate(id: string): Promise<{ signed: SignedMandate; status: "active" | "revoked" | "expired" } | null>;
  getRevocation(id: string): Promise<{ status: "not_revoked" | "pending" | "confirmed" } | null>;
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
    getRevocation: (id) => get(`/mandates/${encodeURIComponent(id)}/revocation`),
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

const RECEIPTS_SHOWN = 5;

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

  type Refusal = { status: ErrStatus; code: string; message: string };
  /** Asked fresh every time (never cached): null only if the Gateway positively says the mandate is live. Throws GatewayUnreachable. */
  async function notLive(id: string): Promise<Refusal | null> {
    const revoked: Refusal = { status: 409, code: "MANDATE_REVOKED", message: `mandate ${id} is revoked` };
    const unclear: Refusal = { status: 502, code: "GATEWAY_BAD_ANSWER", message: `the Gateway gave no clear status for mandate ${id}` };
    const row = await gateway.getMandate(id);
    if (!row) return { status: 404, code: "MANDATE_NOT_FOUND", message: `the Gateway does not know mandate ${id}` };
    if (row.status === "revoked") return revoked;
    if (row.status === "expired") return { status: 409, code: "MANDATE_EXPIRED", message: `mandate ${id} has expired` };
    if (row.status !== "active") return unclear;
    const revocation = await gateway.getRevocation(id);
    if (revocation?.status === "pending" || revocation?.status === "confirmed") return revoked;
    return revocation?.status === "not_revoked" ? null : unclear;
  }
  const refuse = (c: Context, what: string, r: Refusal, details?: unknown) => {
    log(`${what}: refused: ${r.code}`);
    return fail(c, r.status, r.code, r.message, details);
  };

  /** Owner revokes the vault and takes the rest back. */
  const sendRevoke = (vault: Pubkey) =>
    rpc.sendAndConfirm(cfg.owner, [revokeIx({ programId: cfg.programId, owner: cfg.owner.publicKey, vault, mint: cfg.mint, ownerToken: cfg.ownerToken })]);

  /** Maps thrown errors to responses: program and guard refusals 422, infrastructure 502. */
  function failFrom(c: Context, e: unknown, what: string) {
    if (e instanceof SignRefused) {
      if (e.simulation) {
        const programError = programErrorName(e.simulation.err, e.simulation.logs);
        log(`${what}: not signed, simulation refused: ${programError}`);
        return fail(c, 422, "VAULT_REJECTED", `mandate_vault refused: ${programError}`, { programError, reason: e.reason, logs: e.simulation.logs.slice(-6) });
      }
      log(`${what}: not signed: ${e.message}`);
      return fail(c, 422, "SIGN_REFUSED", e.message, { reason: e.reason });
    }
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

  /** What the vault of this signed mandate must look like with this machine's keys. */
  const expectedVault = (md: { signed: SignedMandate; hash: string }): VaultExpectation => {
    const m = md.signed.mandate;
    return {
      mint: cfg.mint,
      agent: cfg.agent.publicKey,
      vaultApprover: cfg.approver.publicKey,
      vault: {
        owner: cfg.owner.publicKey,
        mandateHash: md.hash,
        budget: m.budgetTetri,
        stepUpAbove: m.stepUpAboveTetri,
        expiresAt: Math.floor(Date.parse(m.expiresAt) / 1000),
        merchants: vaultMerchants(m).merchants.map((x) => x.wallet),
      },
    };
  };

  type Occupant = { state: "free" } | { state: "ours" } | { state: "taken"; differs: string[]; owner?: string; agent?: string };
  /** Who sits at the mandate's vault address. Anyone who knows the mandate hash can get there first. */
  async function occupant(md: { signed: SignedMandate; hash: string; vault: Pubkey }): Promise<Occupant> {
    const { accounts } = await rpc.getAccounts([md.vault, associatedTokenAddress(md.vault, cfg.mint)]);
    const [vault, token] = accounts;
    // Plain lamports sent to the address do not stop the program from creating the vault.
    if (!vault || (vault.owner === SYSTEM_PROGRAM.base58 && vault.data.length === 0)) {
      // The program creates the vault's token account itself and fails if somebody already made it.
      return token && token.owner !== SYSTEM_PROGRAM.base58 ? { state: "taken", differs: ["token account created without a vault"] } : { state: "free" };
    }
    if (vault.owner !== cfg.programId.base58) return { state: "taken", differs: ["account is not owned by mandate_vault"] };
    const v = decodeVault(vault.data);
    const differs = vaultDifferences(v, expectedVault(md));
    return differs.length ? { state: "taken", differs, owner: v.owner.base58, agent: v.agent.base58 } : { state: "ours" };
  }

  function addressTaken(c: Context, what: string, vault: Pubkey, o: Extract<Occupant, { state: "taken" }>) {
    const { state: _, ...details } = o;
    const message = `the vault address of this mandate is already taken (${o.differs.join(", ")}); this mandate cannot use the solana rail`;
    return refuse(c, what, { status: 409, code: "VAULT_ADDRESS_TAKEN", message }, { vault: vault.base58, ...details });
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

      const dead = await notLive(m.id);
      if (dead) return refuse(c, `create vault ${m.id}`, dead);

      const found = await occupant(md);
      if (found.state === "taken") return addressTaken(c, `create vault ${m.id}`, md.vault, found);
      if (found.state === "ours") {
        log(`vault for ${m.id} already exists: ${md.vault.base58}`);
        return c.json({ vault: md.vault.base58, signature: await rpc.firstSignature(md.vault), existing: true });
      }

      const create = createVaultIx({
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
        });
      let signature: string;
      try {
        signature = await rpc.sendAndConfirm(cfg.owner, [create]);
      } catch (e) {
        // Somebody may have taken the address between the read and the transaction.
        const now = await occupant(md).catch(() => null);
        if (now?.state === "taken") return addressTaken(c, `create vault ${m.id}`, md.vault, now);
        throw e;
      }
      // A revoke that arrived while the transaction was in flight may have found no vault: close it now.
      const since = await notLive(m.id).catch(() => null); // no answer here: the Gateway's revocation keeps retrying
      if (since?.code === "MANDATE_REVOKED") {
        const closed = await sendRevoke(md.vault).catch((e) => {
          log(`vault ${md.vault.base58}: revoke after create failed: ${e instanceof Error ? e.message : String(e)}`);
          return null;
        });
        return refuse(c, `create vault ${m.id}`, since, { vault: md.vault.base58, signature, vaultRevoked: closed !== null, revokeSignature: closed });
      }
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
      const differs = vaultDifferences(v, expectedVault(md));
      // A stranger's vault is never shown as this mandate's.
      if (differs.length) return addressTaken(c, `read vault ${id}`, md.vault, { state: "taken", differs, owner: v.owner.base58, agent: v.agent.base58 });
      const vaultToken = associatedTokenAddress(md.vault, v.mint);
      const token = await rpc.getAccountData(vaultToken);
      const shop = (wallet: string) => [...cfg.merchants.values()].find((x) => x.wallet.base58 === wallet)?.id ?? wallet;
      return c.json({
        vault: md.vault.base58,
        vaultToken: vaultToken.base58,
        programId: cfg.programId.base58,
        owner: v.owner.base58,
        agent: v.agent.base58,
        approver: v.approver.base58,
        mint: v.mint.base58,
        mandateId: v.mandateId,
        mandateHash: v.mandateHash,
        budgetTetri: v.budget,
        spentTetri: v.spent,
        remainingTetri: v.budget - v.spent,
        // SPL token account amount (u64 at offset 64): what the vault actually holds now, 0 after revoke.
        vaultBalanceTetri: token ? Number(Buffer.from(token).readBigUInt64LE(64)) : null,
        stepUpAboveTetri: v.stepUpAbove,
        expiresAt: new Date(v.expiresAt * 1000).toISOString(),
        expired: Date.now() >= v.expiresAt * 1000,
        revoked: v.revoked,
        merchants: v.merchants.map((w) => shop(w.base58)),
        ...(await recentReceipts(md.vault, shop)),
        explorer: explorer("address", md.vault.base58),
        explorerLinks: {
          vault: explorer("address", md.vault.base58),
          vaultToken: explorer("address", vaultToken.base58),
          owner: explorer("address", v.owner.base58),
          agent: explorer("address", v.agent.base58),
          mint: explorer("address", v.mint.base58),
          program: explorer("address", cfg.programId.base58),
        },
      });
    } catch (e) {
      return failFrom(c, e, `read vault ${id}`);
    }
  });

  /** Newest receipt accounts of a vault. If the RPC cannot list them, says so instead of showing none. */
  async function recentReceipts(vault: Pubkey, shop: (wallet: string) => string) {
    try {
      const found = await rpc.findAccounts(cfg.programId, [
        { offset: 0, bytes: Uint8Array.from(DISCRIMINATORS.Receipt) },
        { offset: 8, bytes: vault.bytes },
      ]);
      const newest = found
        .map((f) => ({ address: f.address, r: decodeReceipt(f.data) }))
        .sort((a, b) => b.r.paidAt - a.r.paidAt)
        .slice(0, RECEIPTS_SHOWN);
      const receipts = [];
      for (const { address, r } of newest) {
        const signature = await rpc.firstSignature(address);
        receipts.push({
          receipt: address.base58,
          orderId: r.orderId,
          merchant: shop(r.merchant.base58),
          amountTetri: r.amount,
          paidAt: new Date(r.paidAt * 1000).toISOString(),
          approved: r.approved,
          signature,
          explorer: signature ? explorer("tx", signature) : explorer("address", address.base58),
        });
      }
      return { receiptCount: found.length, receipts };
    } catch (e) {
      log(`receipts of ${vault.base58} unavailable: ${e instanceof Error ? e.message : String(e)}`);
      return { receiptCount: null, receipts: null };
    }
  }

  type Verdict = { ok: true; approvalId: string | null } | { ok: false; refusal: Refusal; reason: string };
  /**
   * Did the Gateway decide this exact payment? Asked fresh every time, never cached. Yes only for an
   * order it knows, with the same mandate, merchant, amount and rail, that is authorized now: by ALLOW,
   * or by STEP_UP with an approved approval for the same order, merchant and amount. Everything else,
   * including no order at all, is no (fail closed). Throws GatewayUnreachable.
   */
  async function gatewayVerdict(p: z.infer<typeof PaymentBody>): Promise<Verdict> {
    const no = (reason: string, message: string): Verdict => ({ ok: false, reason, refusal: { status: 422, code: "SIGN_REFUSED", message } });
    const raw = await gateway.getOrder(p.orderId);
    if (!raw) return no("ORDER_UNKNOWN", `the Gateway has no order ${p.orderId}: nothing is paid without a Gateway decision`);
    const parsed = Order.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: "ORDER_UNREADABLE", refusal: { status: 502, code: "GATEWAY_BAD_ANSWER", message: `the Gateway's answer for order ${p.orderId} is not an order` } };
    const order = parsed.data;
    if (order.mandateId !== p.mandateId || order.merchantId !== p.merchantId || order.amountTetri !== p.amountTetri || order.rail !== "solana")
      return no("ORDER_MISMATCH", "payment differs from the Gateway's order");
    if (order.status !== "authorized" || (order.decision !== "ALLOW" && order.decision !== "STEP_UP"))
      return no("ORDER_NOT_AUTHORIZED", `the Gateway's order ${p.orderId} is ${order.status} (decision ${order.decision}), not authorized for payment`);
    if (order.decision === "ALLOW") return { ok: true, approvalId: null };
    if (!order.approvalId) return no("APPROVAL_MISSING", `order ${p.orderId} needs an approval and has none`);
    const a = await gateway.getApproval(order.approvalId);
    if (!a || a.status !== "approved") return no("APPROVAL_MISSING", `approval ${order.approvalId} is ${a?.status ?? "unknown"}, not approved`);
    if (a.orderId !== p.orderId || a.amountTetri !== p.amountTetri || a.merchantId !== p.merchantId || a.mandateId !== p.mandateId)
      return no("APPROVAL_MISMATCH", `approval ${a.id} does not match the payment`);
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

      // Nothing new is paid unless the Gateway says the mandate is live right now.
      const dead = await notLive(p.mandateId);
      if (dead) return refuse(c, `pay ${p.orderId}`, dead);

      // Nothing is paid without the Gateway's decision for exactly this order (fail closed).
      // The program's own limits still apply on top (lock #2).
      const verdict = await gatewayVerdict(p);
      if (!verdict.ok) return refuse(c, `pay ${p.orderId} (${verdict.reason})`, verdict.refusal, { reason: verdict.reason });

      const coSign = p.amountTetri > vault.stepUpAbove && verdict.approvalId !== null;
      if (p.amountTetri > vault.stepUpAbove)
        log(coSign ? `${p.orderId}: above threshold, approver co-signs (${verdict.approvalId})` : `${p.orderId}: above threshold, Gateway decided ALLOW without approval: NO co-signature; the program decides`);
      const approver = coSign ? cfg.approver.publicKey : null;
      const { message } = compileMessage(
        cfg.agent.publicKey,
        [payIx({ programId: cfg.programId, agent: cfg.agent.publicKey, approver, vault: md.vault, mint: cfg.mint, merchantToken: merchant.tokenAccount, orderId: p.orderId, amount: p.amountTetri })],
        await rpc.latestBlockhash(),
      );
      const signed = await signCheckedPay(
        rpc,
        message,
        {
          ...expectedVault(md),
          programId: cfg.programId,
          approver,
          merchantWallet: merchant.wallet,
          merchantToken: merchant.tokenAccount,
          orderId: p.orderId,
          amount: p.amountTetri,
        },
        coSign ? [cfg.agent, cfg.approver] : [cfg.agent],
      );
      const signature = await rpc.sendSigned(signed.wire, signed.signature);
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
      const v = decodeVault(data);
      // Only its owner can revoke a vault: a stranger's is not ours to close, and holds none of our money.
      if (v.owner.base58 !== cfg.owner.publicKey.base58) return addressTaken(c, `revoke ${id}`, md.vault, { state: "taken", differs: ["owner"], owner: v.owner.base58, agent: v.agent.base58 });
      if (v.revoked) return c.json({ signature: null, alreadyRevoked: true });
      const signature = await sendRevoke(md.vault);
      log(`revoked vault for ${id}  ${explorer("tx", signature)}`);
      return c.json({ signature, explorer: explorer("tx", signature) });
    } catch (e) {
      return failFrom(c, e, `revoke ${id}`);
    }
  });

  return app;
}

// Gateway HTTP API (docs/API.md). Fixed rules, no AI. The only writer of the audit log.
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import {
  Approval,
  ApprovalDecision,
  Decision,
  Order,
  PaymentRequest,
  Rail,
  SignedMandate,
  Tetri,
  IsoTime,
  OrderId,
  appendAudit,
  canonicalJson,
  mandateHash,
  newId,
  sha256Hex,
  verifyAuditChain,
  verifySignedMandate,
} from "@mandati/shared";
import type { AuditDraft, Order as OrderT, Reason } from "@mandati/shared";
import { APPROVER_HEADER, tokenMatches } from "./auth.ts";
import { createKeyedLock } from "./lock.ts";
import { MERCHANTS, httpQuote } from "./merchants.ts";
import type { QuoteFn } from "./merchants.ts";
import type { Outbound } from "./rails.ts";
import { createRevoker } from "./revocation.ts";
import type { RevocationRecord, RevokerDeps } from "./revocation.ts";
import { evaluate } from "./rules.ts";
import type { Store } from "./store.ts";

/** Gateway-local until K1 confirms; then it moves to packages/shared. */
export const RailEvent = z
  .object({
    orderId: OrderId,
    rail: Rail,
    event: z.enum(["held", "captured", "released", "refunded", "failed"]),
    railRef: z.string().min(1),
    amountTetri: Tetri,
    at: IsoTime,
    detail: z.string().max(500).optional(),
  })
  .strict();

const TRANSITIONS: Record<OrderT["status"], OrderT["status"][]> = {
  pending_approval: [],
  authorized: ["held", "captured", "failed"],
  held: ["captured", "released", "failed"],
  captured: ["refunded"],
  released: [],
  refunded: [],
  blocked: [],
  failed: [],
};

const APPROVAL_TTL_MS = 15 * 60 * 1000;
/** R-CUMULATIVE: allowed payments younger than this count towards the approval threshold. */
export const DEFAULT_STEP_UP_WINDOW_MS = 24 * 60 * 60 * 1000;

export type GatewayDeps = {
  store: Store;
  outbound: Outbound;
  quote?: QuoteFn;
  now?: () => Date;
  /** When set, deciding an approval needs this value in the x-approver-token header. */
  approverToken?: string;
  /** Rolling window of R-CUMULATIVE; default 24 hours. */
  stepUpWindowMs?: number;
  /** Retry timing of revocations; tests pass their own. */
  revocation?: Pick<RevokerDeps, "retryDelaysMs" | "noVaultGraceMs" | "schedule" | "log">;
};

type ErrStatus = 400 | 401 | 403 | 404 | 409 | 500;

export function createApp(deps: GatewayDeps) {
  const { store, outbound } = deps;
  const quote = deps.quote ?? httpQuote;
  const now = deps.now ?? (() => new Date());
  const stepUpWindowMs = deps.stepUpWindowMs ?? DEFAULT_STEP_UP_WINDOW_MS;
  const withLock = createKeyedLock();
  const app = new Hono();

  const fail = (c: Context, status: ErrStatus, code: string, message: string, details?: unknown) =>
    c.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);

  async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return { ok: false, res: fail(c, 400, "INVALID_JSON", "body is not valid JSON") };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return { ok: false, res: fail(c, 400, "INVALID_INPUT", z.prettifyError(parsed.error), parsed.error.issues) };
    return { ok: true, data: parsed.data };
  }

  /** Must be called while holding the mandate's lock. */
  async function audit(draft: Omit<AuditDraft, "at">): Promise<void> {
    store.insertAudit(await appendAudit(store.lastAudit(draft.mandateId), { ...draft, at: now().toISOString() }));
  }

  function saveOrder(order: OrderT, patch: Partial<OrderT>): OrderT {
    const next = Order.parse({ ...order, ...patch, updatedAt: now().toISOString() });
    store.updateOrder(next);
    return next;
  }

  /** Ask the rail to move the money for an authorized order. Must hold the mandate's lock. */
  async function executeRail(order: OrderT): Promise<OrderT> {
    const res = await outbound.pay(order);
    if (!res.ok) {
      const failed = saveOrder(order, { status: "failed" });
      await audit({ type: "rail.failed", mandateId: order.mandateId, refId: order.id, payload: { rail: order.rail, detail: res.detail } });
      return failed;
    }
    const done = saveOrder(order, { status: res.status, railRef: res.railRef });
    await audit({
      type: res.status === "held" ? "rail.held" : "rail.captured",
      mandateId: order.mandateId,
      refId: order.id,
      payload: { rail: order.rail, railRef: res.railRef, amountTetri: order.amountTetri },
    });
    return done;
  }

  /** Recorded in the audit chain at registration, so it survives restarts without a schema change. */
  const vaultAddressTaken = (mandateId: string) => store.listAudit(mandateId).some((e) => e.type === "rail.failed" && e.payload.code === "VAULT_ADDRESS_TAKEN");

  const reasonCodes = (reasons: Reason[]) => reasons.map((r) => r.code);

  const revoker = createRevoker({ store, rails: outbound, now, withLock, audit, saveOrder, ...deps.revocation });

  /** What GET /mandates/:id/revocation answers. `confirmed` only when every rail of the mandate has confirmed. */
  function revocationView(mandateId: string, revoked: boolean, record: RevocationRecord | undefined) {
    const confirmed = revoked && !!record?.confirmedAt;
    return {
      mandateId,
      status: !revoked ? "not_revoked" : confirmed ? "confirmed" : "pending",
      requestedAt: record?.requestedAt ?? null,
      confirmedAt: confirmed ? record!.confirmedAt : null,
      attempts: record?.attempts ?? 0,
      nextAttemptAt: record?.nextAttemptAt ?? null,
      // Approvals still open cannot pay any more: a late "yes" is blocked with MANDATE_REVOKED.
      pendingApprovals: store.listOrders(mandateId).filter((o) => o.status === "pending_approval").length,
      rails: {
        tbc: record?.tbc
          ? {
              ...record.tbc,
              // Said out loud: the simulator cannot withdraw a cap, so a direct hold under it is still accepted
              // until the mandate expires (it is released on the next revocation pass).
              capClosed: false,
            }
          : null,
        solana: record?.solana ?? null,
      },
    };
  }

  // ---------- health ----------
  app.get("/health", (c) => c.json({ ok: true, service: "gateway", mode: "real" }));

  // ---------- mandates ----------
  app.post("/mandates", async (c) => {
    const body = await readBody(c, SignedMandate);
    if (!body.ok) return body.res;
    const signed = body.data;
    const m = signed.mandate;
    if (!(await verifySignedMandate(signed))) return fail(c, 403, "MANDATE_SIGNATURE_INVALID", "signature does not verify");
    if (now().getTime() >= Date.parse(m.expiresAt)) return fail(c, 400, "MANDATE_EXPIRED", `mandate expired at ${m.expiresAt}`);
    const hash = await mandateHash(m);
    const created = await withLock(m.id, async () => {
      if (store.getMandate(m.id)) return false;
      store.insertMandate(signed, hash);
      await audit({ type: "mandate.registered", mandateId: m.id, refId: m.id, payload: { mandateHash: hash, publicKey: signed.signature.publicKey } });
      return true;
    });
    if (!created) return fail(c, 409, "MANDATE_EXISTS", `mandate ${m.id} is already registered`);
    const caps = await outbound.registerCaps({
      mandateId: m.id,
      mandateHash: hash,
      budgetTetri: m.budgetTetri,
      expiresAt: m.expiresAt,
      rails: m.rails,
      ...(m.allowedMerchants ? { allowedMerchants: m.allowedMerchants } : {}),
    });
    const taken = caps?.vaultAddressTaken;
    if (!taken) return c.json({ mandateId: m.id, mandateHash: hash, status: "active" }, 201);
    await withLock(m.id, () =>
      audit({ type: "rail.failed", mandateId: m.id, refId: m.id, payload: { rail: "solana", code: "VAULT_ADDRESS_TAKEN", vault: taken.vault, detail: "someone else holds the vault address; no vault was created" } }),
    );
    // The mandate is registered (the audit chain starts with it); only the solana rail is unusable.
    const railErrors = [{
      rail: "solana",
      code: "VAULT_ADDRESS_TAKEN",
      message: "Someone else took this mandate's vault address. Solana payments are blocked; sign a new mandate.",
      messageKa: "ამ მანდატის სეიფის მისამართი სხვამ დაიკავა. Solana-ით გადახდა დაბლოკილია; მოაწერეთ ხელი ახალ მანდატს.",
    }];
    return c.json({ mandateId: m.id, mandateHash: hash, status: "active", railErrors }, 201);
  });

  app.get("/mandates/:mandateId", (c) => {
    const id = c.req.param("mandateId");
    const row = store.getMandate(id);
    if (!row) return fail(c, 404, "MANDATE_NOT_FOUND", `unknown mandate ${id}`);
    const m = row.signed.mandate;
    const reserved = store.reservedTetri(id);
    const spent = store.tetriInStatus(id, "captured");
    const status = row.status === "revoked" ? "revoked" : now().getTime() >= Date.parse(m.expiresAt) ? "expired" : "active";
    return c.json({
      signed: row.signed,
      status,
      spentTetri: spent,
      heldTetri: reserved - spent,
      remainingBudgetTetri: Math.max(0, m.budgetTetri - reserved),
    });
  });

  app.post("/mandates/:mandateId/revoke", async (c) => {
    const id = c.req.param("mandateId");
    // Waits for a payment of this mandate that is in flight, so its hold exists before the rails are cleared.
    const found = await withLock(id, async () => {
      const row = store.getMandate(id);
      if (!row) return false;
      if (row.status !== "revoked") {
        store.setMandateStatus(id, "revoked");
        await audit({ type: "mandate.revoked", mandateId: id, refId: id, payload: {} });
      }
      return true;
    });
    if (!found) return fail(c, 404, "MANDATE_NOT_FOUND", `unknown mandate ${id}`);
    // The rails follow: bank holds are released and the vault is revoked, retried until both confirm.
    // GET /mandates/:id/revocation says how far that is.
    await revoker.run(id);
    return c.json({ mandateId: id, status: "revoked" });
  });

  app.get("/mandates/:mandateId/revocation", async (c) => {
    const id = c.req.param("mandateId");
    const row = store.getMandate(id);
    if (!row) return fail(c, 404, "MANDATE_NOT_FOUND", `unknown mandate ${id}`);
    const revoked = row.status === "revoked";
    let record = revoked ? store.getRevocation(id) : undefined;
    // A confirmation is only as good as the bank's list today: if a hold appeared since, run another pass.
    if (record?.confirmedAt && record.tbc) {
      const open = await outbound.listHolds(id).then((h) => h.some((x) => x.mandateId === id && x.status === "held"), () => false);
      if (open) record = await revoker.run(id);
    }
    return c.json(revocationView(id, revoked, record));
  });

  // ---------- payments ----------
  app.post("/payments/authorize", async (c) => {
    const body = await readBody(c, PaymentRequest);
    if (!body.ok) return body.res;
    const req = body.data;
    const requestHash = await sha256Hex(canonicalJson(req));

    const out = await withLock(req.mandateId, async () => {
      const prior = store.getOrderByIdempotencyKey(req.mandateId, req.idempotencyKey);
      if (prior) return prior.requestHash === requestHash ? { decision: prior.decision } : { conflict: true as const };

      const row = store.getMandate(req.mandateId);
      const merchant = MERCHANTS.find((x) => x.id === req.cart.merchantId);
      const liveQuote = row && merchant ? await quote(merchant, req.cart.items.map((i) => ({ sku: i.sku, quantity: i.quantity }))) : null;
      const result = evaluate({
        now: now(),
        mandate: row ? { data: row.signed.mandate, status: row.status, signatureValid: await verifySignedMandate(row.signed) } : null,
        mandateId: req.mandateId,
        cart: req.cart,
        rail: req.rail,
        merchant,
        reservedTetri: store.reservedTetri(req.mandateId),
        recentAllowedTetri: store.allowedTetriSince(req.mandateId, now().getTime() - stepUpWindowMs),
        quote: liveQuote,
        vaultAddressTaken: vaultAddressTaken(req.mandateId),
        ...(req.plannedTotalTetri !== undefined ? { plannedTotalTetri: req.plannedTotalTetri } : {}),
      });

      const at = now().toISOString();
      const orderId = newId("ord");
      const approvalId = result.decision === "STEP_UP" ? newId("apr") : undefined;
      const decision = Decision.parse({
        decision: result.decision,
        reasons: result.reasons,
        mandateId: req.mandateId,
        orderId,
        ...(approvalId ? { approvalId } : {}),
        amountTetri: req.cart.totalTetri,
        // Budget left after this decision: ALLOW and STEP_UP reserve the amount, BLOCK does not.
        remainingBudgetTetri: result.decision === "BLOCK" ? result.remainingBudgetTetri : result.remainingBudgetTetri - req.cart.totalTetri,
        evaluatedAt: at,
      });
      const order = Order.parse({
        id: orderId,
        mandateId: req.mandateId,
        cartId: req.cart.id,
        merchantId: req.cart.merchantId,
        rail: req.rail,
        amountTetri: req.cart.totalTetri,
        currency: "GEL",
        status: result.decision === "ALLOW" ? "authorized" : result.decision === "STEP_UP" ? "pending_approval" : "blocked",
        decision: result.decision,
        ...(approvalId ? { approvalId } : {}),
        createdAt: at,
        updatedAt: at,
      });
      store.insertOrder({ order, cart: req.cart, decision, idempotencyKey: req.idempotencyKey, requestHash });

      if (!row) return { decision }; // unknown mandate: there is no chain to write to
      await audit({
        type: "payment.decided",
        mandateId: req.mandateId,
        refId: orderId,
        payload: { decision: result.decision, reasons: reasonCodes(result.reasons), amountTetri: order.amountTetri, cartId: req.cart.id, merchantId: order.merchantId, rail: req.rail },
      });

      let approval: z.infer<typeof Approval> | undefined;
      if (approvalId) {
        approval = Approval.parse({
          id: approvalId,
          orderId,
          mandateId: req.mandateId,
          merchantId: order.merchantId,
          amountTetri: order.amountTetri,
          reasons: result.reasons,
          channel: "telegram",
          status: "pending",
          createdAt: at,
          expiresAt: new Date(now().getTime() + APPROVAL_TTL_MS).toISOString(),
        });
        store.insertApproval(approval);
        await audit({ type: "approval.requested", mandateId: req.mandateId, refId: approvalId, payload: { orderId, amountTetri: order.amountTetri } });
      }
      if (result.decision === "ALLOW") await executeRail(order);
      return { decision, approval };
    });

    if ("conflict" in out) return fail(c, 409, "DUPLICATE_REQUEST", "idempotencyKey was used with a different request");
    if (out.approval) void outbound.notifyApprover(out.approval);
    return c.json(out.decision);
  });

  // ---------- orders ----------
  app.get("/orders/:orderId", (c) => {
    const row = store.getOrder(c.req.param("orderId"));
    return row ? c.json(row.order) : fail(c, 404, "ORDER_NOT_FOUND", "unknown order");
  });

  app.get("/orders", (c) => {
    const mandateId = c.req.query("mandateId");
    if (!mandateId) return fail(c, 400, "INVALID_INPUT", "mandateId query parameter is required");
    return c.json(store.listOrders(mandateId));
  });

  // ---------- approvals ----------
  app.get("/approvals/:approvalId", (c) => {
    const a = store.getApproval(c.req.param("approvalId"));
    return a ? c.json(a) : fail(c, 404, "APPROVAL_NOT_FOUND", "unknown approval");
  });

  app.post("/approvals/:approvalId/decide", async (c) => {
    // Checked first: a caller without the token learns nothing about which approvals exist.
    if (deps.approverToken) {
      const given = c.req.header(APPROVER_HEADER);
      if (!given) return fail(c, 401, "APPROVER_TOKEN_REQUIRED", `deciding an approval needs the ${APPROVER_HEADER} header`);
      if (!tokenMatches(deps.approverToken, given)) return fail(c, 403, "APPROVER_TOKEN_INVALID", "the approver token does not match");
    }
    const body = await readBody(c, ApprovalDecision);
    if (!body.ok) return body.res;
    const id = c.req.param("approvalId");
    const first = store.getApproval(id);
    if (!first) return fail(c, 404, "APPROVAL_NOT_FOUND", "unknown approval");

    const out = await withLock(first.mandateId, async () => {
      const approval = store.getApproval(id)!;
      if (approval.status !== "pending") return { conflict: approval.status };
      const row = store.getOrder(approval.orderId)!;
      const at = now();
      const decidedAt = at.toISOString();
      const expired = at.getTime() >= Date.parse(approval.expiresAt);
      const status = expired ? "expired" : body.data.approve ? "approved" : "denied";
      const decided = Approval.parse({ ...approval, status, decidedAt, decidedBy: body.data.decidedBy });
      store.updateApproval(decided);
      await audit({ type: "approval.decided", mandateId: approval.mandateId, refId: id, payload: { orderId: approval.orderId, status, decidedBy: body.data.decidedBy } });

      if (status !== "approved") {
        const order = saveOrder(row.order, { status: "blocked" });
        await audit({
          type: "payment.decided",
          mandateId: order.mandateId,
          refId: order.id,
          payload: { decision: "BLOCK", reasons: [expired ? "APPROVAL_EXPIRED" : "APPROVAL_DENIED"], amountTetri: order.amountTetri, afterApproval: true },
        });
        return { approval: decided, order };
      }

      // A human said yes; the hard limits still apply (budget may have moved since).
      const mrow = store.getMandate(approval.mandateId);
      const recheck = evaluate({
        now: at,
        mandate: mrow ? { data: mrow.signed.mandate, status: mrow.status, signatureValid: await verifySignedMandate(mrow.signed) } : null,
        mandateId: approval.mandateId,
        cart: row.cart,
        rail: row.order.rail,
        merchant: MERCHANTS.find((x) => x.id === row.order.merchantId),
        reservedTetri: store.reservedTetri(approval.mandateId, row.order.id),
        vaultAddressTaken: vaultAddressTaken(approval.mandateId),
      });
      const finalDecision = recheck.decision === "BLOCK" ? "BLOCK" : "ALLOW";
      let order = saveOrder(row.order, { status: finalDecision === "BLOCK" ? "blocked" : "authorized" });
      await audit({
        type: "payment.decided",
        mandateId: order.mandateId,
        refId: order.id,
        payload: { decision: finalDecision, reasons: finalDecision === "BLOCK" ? reasonCodes(recheck.reasons) : [], amountTetri: order.amountTetri, afterApproval: true },
      });
      if (finalDecision === "ALLOW") order = await executeRail(order);
      return { approval: decided, order };
    });

    if ("conflict" in out) return fail(c, 409, "APPROVAL_ALREADY_DECIDED", `approval is already ${out.conflict}`);
    return c.json(out);
  });

  // ---------- rail callbacks (K1 relay, solana-adapter) ----------
  app.post("/rail-events", async (c) => {
    const body = await readBody(c, RailEvent);
    if (!body.ok) return body.res;
    const ev = body.data;
    const first = store.getOrder(ev.orderId);
    if (!first) return fail(c, 404, "ORDER_NOT_FOUND", "unknown order");

    const out = await withLock(first.order.mandateId, async () => {
      const order = store.getOrder(ev.orderId)!.order;
      if (order.rail !== ev.rail) return { error: `order is on rail ${order.rail}` };
      if (order.status === ev.event && order.railRef === ev.railRef) return { order }; // replayed event
      // A "held" that arrives after the same hold was already settled is old news, not a conflict.
      if (ev.event === "held" && order.railRef === ev.railRef && ["released", "captured", "refunded"].includes(order.status)) return { order };
      // The bank's callback for a hold the revocation released although the order never recorded it.
      const releasedByRevocation = store.getRevocation(order.mandateId)?.tbc?.holds.some((h) => h.holdId === ev.railRef && h.state === "released");
      if (ev.event === "released" && order.status === "failed" && releasedByRevocation) return { order };
      if (!TRANSITIONS[order.status].includes(ev.event)) return { error: `cannot go from ${order.status} to ${ev.event}` };
      const next = saveOrder(order, { status: ev.event, railRef: ev.railRef });
      await audit({
        type: `rail.${ev.event}`,
        mandateId: order.mandateId,
        refId: order.id,
        payload: { rail: ev.rail, railRef: ev.railRef, amountTetri: ev.amountTetri, railAt: ev.at, ...(ev.detail ? { detail: ev.detail } : {}) },
      });
      return { order: next };
    });

    // A hold reported for a revoked mandate must not stay open, whatever the order says.
    if (ev.rail === "tbc" && ev.event === "held" && store.getMandate(first.order.mandateId)?.status === "revoked") void revoker.run(first.order.mandateId);
    if ("error" in out) return fail(c, 409, "INVALID_TRANSITION", out.error!);
    return c.json(out);
  });

  // ---------- audit ----------
  app.get("/audit", (c) => {
    const mandateId = c.req.query("mandateId");
    if (!mandateId) return fail(c, 400, "INVALID_INPUT", "mandateId query parameter is required");
    return c.json(store.listAudit(mandateId));
  });

  app.get("/audit/verify", async (c) => {
    const mandateId = c.req.query("mandateId");
    if (!mandateId) return fail(c, 400, "INVALID_INPUT", "mandateId query parameter is required");
    const row = store.getMandate(mandateId);
    if (!row) return fail(c, 404, "MANDATE_NOT_FOUND", `unknown mandate ${mandateId}`);
    const entries = store.listAudit(mandateId);
    const chain = await verifyAuditChain(entries);
    if (!chain.ok) return c.json(chain);
    // The chain must start from this exact signed mandate.
    const head = entries[0];
    if (!head || head.type !== "mandate.registered" || head.payload.mandateHash !== (await mandateHash(row.signed.mandate))) {
      return c.json({ ok: false, seq: 0, reason: "chain does not start with this mandate" });
    }
    return c.json({ ok: true });
  });

  app.notFound((c) => fail(c, 404, "NOT_FOUND", `${c.req.method} ${c.req.path} does not exist`));
  app.onError((err, c) => {
    console.error("[gateway]", err);
    return fail(c, 500, "INTERNAL", "internal error");
  });

  return Object.assign(app, { revoker });
}

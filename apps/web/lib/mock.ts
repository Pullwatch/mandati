// MOCK MODE. Used only while a service is down, and always labelled in the UI. It replays the shared
// fixtures so the screens render; it moves no money and creates no rail references or explorer links.
// The state is a pure function of (record, now), so it survives a page reload.
import { Cart, appendAudit, mandateHash, newId, verifyAuditChain } from "@mandati/shared";
import type { AuditEntry, Order, SignedMandate } from "@mandati/shared";
import grocery from "@mandati/shared/fixtures/cart.grocery.json" with { type: "json" };
import pharmacy from "@mandati/shared/fixtures/cart.pharmacy.json" with { type: "json" };
import offers from "@mandati/shared/fixtures/offers.grocery.json" with { type: "json" };
import type { AuditResult, MandateView, RunStatus } from "./contracts.ts";

export const MOCK_PLANNING_MS = 2500;

export type MockRun = {
  runId: string;
  mandateId: string;
  startedAt: string;
  /** Decision for the step-up orders, made with the labelled mock button. */
  approval: "pending" | "approved" | "denied";
  carts: Cart[];
  orderIds: string[];
};

export function createMockRun(signed: SignedMandate, now: Date = new Date()): MockRun {
  const m = signed.mandate;
  const carts = [grocery, pharmacy]
    .map((f) => Cart.parse({ ...f, id: newId("cart"), mandateId: m.id, createdAt: now.toISOString() }))
    .filter((c) => c.items.every((i) => m.allowedCategories.includes(i.category)));
  return {
    runId: `mock-run-${newId("cart").slice(5)}`,
    mandateId: m.id,
    startedAt: now.toISOString(),
    approval: "pending",
    carts,
    orderIds: carts.map(() => newId("ord")),
  };
}

export function mockOrders(signed: SignedMandate, run: MockRun, revokedAt: string | null, now: Date = new Date()): Order[] {
  const ready = Date.parse(run.startedAt) + MOCK_PLANNING_MS;
  if (now.getTime() < ready) return [];
  const m = signed.mandate;
  let left = m.budgetTetri;
  return run.carts.map((cart, i) => {
    const stepUp = cart.totalTetri > m.stepUpAboveTetri;
    const revokedFirst = revokedAt !== null && Date.parse(revokedAt) < ready;
    const blocked = revokedFirst || cart.totalTetri > left;
    let status: Order["status"];
    if (blocked) status = "blocked";
    else if (!stepUp) status = "held";
    else if (run.approval === "approved") status = "held";
    else if (run.approval === "denied" || revokedAt !== null) status = "blocked";
    else status = "pending_approval";
    if (status !== "blocked") left -= cart.totalTetri;
    const at = new Date(ready).toISOString();
    return {
      id: run.orderIds[i]!,
      mandateId: m.id,
      cartId: cart.id,
      merchantId: cart.merchantId,
      rail: m.rails[0]!,
      amountTetri: cart.totalTetri,
      currency: "GEL",
      status,
      decision: blocked ? "BLOCK" : stepUp ? "STEP_UP" : "ALLOW",
      createdAt: at,
      updatedAt: at,
    };
  });
}

export function mockRunStatus(signed: SignedMandate, run: MockRun, revokedAt: string | null, now: Date = new Date()): RunStatus {
  const orders = mockOrders(signed, run, revokedAt, now);
  const planning = now.getTime() < Date.parse(run.startedAt) + MOCK_PLANNING_MS;
  const flags = planning ? [] : offers.flatMap((o) => o.flags).map((f) => ({ ...f, kind: "instruction" as const }));
  return {
    runId: run.runId,
    mandateId: run.mandateId,
    status: planning ? "planning" : orders.some((o) => o.status === "pending_approval") ? "awaiting_approval" : "done",
    carts: planning ? [] : run.carts,
    orders,
    flags,
    log: planning ? [] : [`${flags.length} flagged offer(s) excluded from planning`],
  };
}

export function mockMandateView(signed: SignedMandate, runs: MockRun[], revokedAt: string | null, now: Date = new Date()): MandateView {
  const held = runs
    .flatMap((r) => mockOrders(signed, r, revokedAt, now))
    .filter((o) => o.status === "held" || o.status === "pending_approval")
    .reduce((s, o) => s + o.amountTetri, 0);
  const expired = now.getTime() >= Date.parse(signed.mandate.expiresAt);
  return {
    signed,
    status: revokedAt ? "revoked" : expired ? "expired" : "active",
    spentTetri: 0,
    heldTetri: held,
    remainingBudgetTetri: Math.max(0, signed.mandate.budgetTetri - held),
  };
}

/** Builds a hash chain in the browser and checks it with the shared verifier. Not the Gateway's log. */
export async function mockVerifyAudit(signed: SignedMandate, runs: MockRun[], revokedAt: string | null): Promise<AuditResult> {
  const m = signed.mandate;
  const chain: AuditEntry[] = [];
  const add = async (at: string, type: AuditEntry["type"], refId: string, payload: Record<string, unknown>) => {
    chain.push(await appendAudit(chain.at(-1) ?? null, { at, type, mandateId: m.id, refId, payload }));
  };
  await add(m.createdAt, "mandate.registered", m.id, { mandateHash: await mandateHash(m) });
  for (const run of runs) {
    for (const o of mockOrders(signed, run, revokedAt)) {
      await add(o.createdAt, "payment.decided", o.id, { decision: o.decision, amountTetri: o.amountTetri });
    }
  }
  if (revokedAt) await add(revokedAt, "mandate.revoked", m.id, {});
  return verifyAuditChain(chain);
}

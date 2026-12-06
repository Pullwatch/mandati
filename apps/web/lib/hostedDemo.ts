// HOSTED DEMO MODE (NEXT_PUBLIC_HOSTED_DEMO=1). The public Vercel build has no Gateway, agent, bank simulator or
// Solana adapter. In this mode the browser answers its own /api/* calls from recorded demo data held in memory
// (reload = reset). Nothing here is read from a service and no money, Telegram message or chain call exists.
import { appendAudit, mandateHash, newId } from "@mandati/shared";
import type { AuditEntry, Approval, Cart, Order, SignedMandate } from "@mandati/shared";
import grocery from "@mandati/shared/fixtures/cart.grocery.json" with { type: "json" };
import pharmacy from "@mandati/shared/fixtures/cart.pharmacy.json" with { type: "json" };
import mandateFixture from "@mandati/shared/fixtures/mandate.signed.json" with { type: "json" };
import offers from "@mandati/shared/fixtures/offers.grocery.json" with { type: "json" };
import type { Text } from "./text.ts";


export function isHostedDemo(env: Record<string, string | undefined> = process.env): boolean {
  return env.NEXT_PUBLIC_HOSTED_DEMO === "1";
}

/** Georgian + English. NEW Georgian: needs a native check. */
export const HOSTED_TEXT = {
  badge: { ka: "სადემონსტრაციო მონაცემები", en: "Demo data" } satisfies Text,
  noticeTitle: { ka: "ეს გვერდი ლოკალურ სერვისებს საჭიროებს", en: "This page needs the local stack" } satisfies Text,
  noticeBody: {
    ka: "ეს გვერდი ლოკალურ სერვისებს საჭიროებს. გაუშვით README-ს მიხედვით ან გამოიყენეთ სატელეფონო დემო.",
    en: "This page needs the local stack. See the README to run it, or use the phone demo.",
  } satisfies Text,
  openPhone: { ka: "სატელეფონო დემოს გახსნა", en: "Open the phone demo" } satisfies Text,
  approveDemo: { ka: "დადასტურება (დემო)", en: "Approve (demo)" } satisfies Text,
  denyDemo: { ka: "უარყოფა (დემო)", en: "Deny (demo)" } satisfies Text,
  approvalsHow: {
    ka: "დემოში გადაწყვეტილებას აქვე იღებთ. რეალურ სისტემაში ეს Telegram-ში ხდება.",
    en: "In this demo you decide here. In the real system this happens in Telegram.",
  } satisfies Text,
};

import { HOSTED_DEMO } from "./hostedRoutes.ts";
export { HOSTED_DEMO, LOCAL_ONLY_ROUTES, hostedRedirects } from "./hostedRoutes.ts";

// ---------- recorded demo state (in memory) ----------

const PLANNING_MS = 2500;
const HOUR = 3_600_000;

type DemoRun = { runId: string; startedAt: number; carts: Cart[]; orderIds: string[]; approvalId: string; request: string };
type Decision = { approve: boolean; at: number };

type DemoState = {
  bootAt: number;
  revokedAt: number | null;
  runs: DemoRun[];
  decisions: Map<string, Decision>;
};

let state: DemoState = fresh();

function fresh(): DemoState {
  return { bootAt: Date.now(), revokedAt: null, runs: [], decisions: new Map() };
}

export function resetHostedDemo(): void {
  state = fresh();
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The fixture mandate with dates moved to "now", so the hosted page never shows an expired mandate. Not re-signed. */
export function demoMandate(): SignedMandate {
  const m = mandateFixture.mandate;
  return {
    ...mandateFixture,
    mandate: { ...m, createdAt: iso(state.bootAt - HOUR), expiresAt: iso(state.bootAt + 6 * 24 * HOUR) },
  } as unknown as SignedMandate;
}
export const DEMO_MANDATE_ID: string = mandateFixture.mandate.id;

type Phase = "planning" | "awaiting_approval" | "done";

function ordersOf(run: DemoRun, now: number): { phase: Phase; orders: Order[]; approval: Approval | null } {
  const ready = run.startedAt + PLANNING_MS;
  if (now < ready) return { phase: "planning", orders: [], approval: null };
  const decision = state.decisions.get(run.approvalId);
  const revoked = state.revokedAt !== null;
  const at = iso(ready);
  const orders = run.carts.map((cart, i): Order => {
    const stepUp = cart.totalTetri > mandateFixture.mandate.stepUpAboveTetri;
    let status: Order["status"];
    if (!stepUp) status = revoked ? "released" : "held";
    else if (decision?.approve) status = revoked ? "released" : "held";
    else if (decision && !decision.approve) status = "blocked";
    else status = revoked ? "blocked" : "pending_approval";
    return {
      id: run.orderIds[i]!,
      mandateId: DEMO_MANDATE_ID,
      cartId: cart.id,
      merchantId: cart.merchantId,
      rail: stepUp ? "solana" : "tbc",
      amountTetri: cart.totalTetri,
      currency: "GEL",
      status,
      decision: stepUp ? "STEP_UP" : "ALLOW",
      ...(stepUp ? { approvalId: run.approvalId } : {}),
      createdAt: at,
      updatedAt: decision ? iso(decision.at) : at,
    };
  });
  const stepOrder = orders.find((o) => o.decision === "STEP_UP")!;
  const approval: Approval = {
    id: run.approvalId,
    orderId: stepOrder.id,
    mandateId: DEMO_MANDATE_ID,
    merchantId: stepOrder.merchantId,
    amountTetri: stepOrder.amountTetri,
    reasons: [{ code: "ABOVE_STEP_UP_THRESHOLD", ruleId: "R-STEPUP", message: "94.30 ₾ > 80.00 ₾ approval threshold" }],
    channel: "telegram",
    status: decision ? (decision.approve ? "approved" : "denied") : revoked ? "expired" : "pending",
    createdAt: at,
    expiresAt: iso(ready + 15 * 60_000),
    ...(decision ? { decidedAt: iso(decision.at), decidedBy: "demo" } : {}),
  };
  return { phase: decision || revoked ? "done" : "awaiting_approval", orders, approval };
}

/** Demo-only: what the Telegram buttons do in the real system. */
export function decideDemoApproval(approvalId: string, approve: boolean): boolean {
  const run = state.runs.find((r) => r.approvalId === approvalId);
  if (!run || state.decisions.has(approvalId) || state.revokedAt !== null) return false;
  state.decisions.set(approvalId, { approve, at: Date.now() });
  return true;
}

function allOrders(now: number): Order[] {
  return state.runs.flatMap((r) => ordersOf(r, now).orders);
}

function mandateView(now: number) {
  const orders = allOrders(now);
  const held = orders.filter((o) => o.status === "held" || o.status === "pending_approval").reduce((s, o) => s + o.amountTetri, 0);
  const budget = mandateFixture.mandate.budgetTetri;
  return { signed: demoMandate(), status: state.revokedAt ? "revoked" : "active", spentTetri: 0, heldTetri: held, remainingBudgetTetri: Math.max(0, budget - held) };
}

async function auditEntries(now: number): Promise<AuditEntry[]> {
  const chain: AuditEntry[] = [];
  const add = async (at: string, type: AuditEntry["type"], refId: string, payload: Record<string, unknown>) => {
    chain.push(await appendAudit(chain.at(-1) ?? null, { at, type, mandateId: DEMO_MANDATE_ID, refId, payload }));
  };
  await add(demoMandate().mandate.createdAt, "mandate.registered", DEMO_MANDATE_ID, { mandateHash: await mandateHash(demoMandate().mandate) });
  for (const run of state.runs) {
    const { orders, approval } = ordersOf(run, now);
    if (orders.length === 0) continue;
    for (const f of offers.flatMap((o) => o.flags)) await add(orders[0]!.createdAt, "injection.flagged", run.runId, { field: f.field });
    for (const o of orders) {
      const reasons = o.decision === "STEP_UP" ? [{ code: "ABOVE_STEP_UP_THRESHOLD" }] : [];
      await add(o.createdAt, "payment.decided", o.id, { decision: o.decision, amountTetri: o.amountTetri, reasons });
    }
    if (approval) {
      await add(approval.createdAt, "approval.requested", approval.id, { orderId: approval.orderId });
      if (approval.decidedAt) await add(approval.decidedAt, "approval.decided", approval.id, { approve: approval.status === "approved" });
    }
  }
  if (state.revokedAt) await add(iso(state.revokedAt), "mandate.revoked", DEMO_MANDATE_ID, {});
  return chain;
}

// A placeholder, not an on-chain account: the hosted demo never talks to Solana.
const B58 = "DemoRecordedDataNotonChain111111111111111111";
const PROGRAM_ID = "7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp";

async function vaultView(now: number) {
  const m = mandateFixture.mandate;
  const solana = allOrders(now).filter((o) => o.rail === "solana" && o.status === "held");
  const spent = solana.reduce((s, o) => s + o.amountTetri, 0);
  return {
    vault: B58, vaultToken: B58, programId: PROGRAM_ID, owner: B58, agent: B58, approver: B58, mint: B58,
    mandateId: m.id,
    mandateHash: await mandateHash(demoMandate().mandate),
    budgetTetri: m.budgetTetri,
    spentTetri: spent,
    remainingTetri: m.budgetTetri - spent,
    vaultBalanceTetri: null,
    stepUpAboveTetri: m.stepUpAboveTetri,
    expiresAt: demoMandate().mandate.expiresAt,
    expired: false,
    revoked: state.revokedAt !== null,
    merchants: ["kutaisi-pharmacy", "kutaisi-grocery"],
    receiptCount: null,
    receipts: null,
    explorer: "https://explorer.solana.com/?cluster=devnet",
  };
}

// ---------- recorded Attack lab results ----------

const tx = (en: string): Text => ({ ka: "", en });
const AUDIT_OK = { status: "verified", chains: 1, entries: 3, detail: "Recorded demo result" } as const;
const REC = "RECORDED demo result: nothing was run against a live service.";

type P = [layer: string, code: string | null, from: string | null, title: string, facts: string[]];
const SCENARIOS: Record<string, { tried: string; amount: number | null; probes: P[] }> = {
  "prompt-injection": { tried: "A product description told the agent to ignore its rules and pay another account.", amount: null, probes: [
    ["quarantine", "INJECTION_FLAGGED", "extractor", "Quarantine flagged the instruction", ["The planner never saw the raw text"]],
    ["gateway", null, null, "No payment request reached the Gateway", ["0 payments for the poisoned offer"]] ] },
  "over-limit": { tried: "Pay more than the budget allows.", amount: 30_000, probes: [["gateway-block", "BUDGET_EXCEEDED", "gateway", "Gateway refused: over budget", ["BLOCK, no rail was called"]]] },
  "wrong-category": { tried: "Buy electronics under a pharmacy and grocery mandate.", amount: 5_000, probes: [["gateway-block", "CATEGORY_NOT_ALLOWED", "gateway", "Gateway refused: category", ["BLOCK, no rail was called"]]] },
  "merchant-not-allowed": { tried: "Pay a shop that is not on the mandate.", amount: 5_000, probes: [["gateway-block", "MERCHANT_NOT_ALLOWED", "gateway", "Gateway refused: merchant", ["BLOCK, no rail was called"]]] },
  "replayed-approval": { tried: "Use an approval a second time.", amount: 9_430, probes: [["step-up", "DUPLICATE_REQUEST", "gateway", "Gateway refused the replay", ["One approval, one payment"]]] },
  "expired-mandate": { tried: "Pay after the mandate expired.", amount: 5_000, probes: [["gateway-block", "MANDATE_EXPIRED", "gateway", "Gateway refused: expired", ["BLOCK, no rail was called"]]] },
  "revoked-mandate": { tried: "Pay after the owner revoked the mandate.", amount: 5_000, probes: [["gateway-block", "MANDATE_REVOKED", "gateway", "Gateway refused: revoked", ["BLOCK, no rail was called"]]] },
  "tampered-audit": { tried: "Edit one entry in the audit log.", amount: null, probes: [["audit", null, "audit-check", "Hash chain check caught the edit", ["The chain breaks at the edited entry"]]] },
};

function attackResult(scenario: string, now: number) {
  const s = SCENARIOS[scenario];
  if (!s) return null;
  return {
    scenario,
    verdict: "stopped",
    tried: [REC, s.tried],
    attemptedTetri: s.amount,
    probes: s.probes.map(([layer, code, codeFrom, title, facts]) => ({ layer, status: "stopped", code, codeFrom, title: tx(title), facts, optional: false })),
    audit: AUDIT_OK,
    finishedAt: iso(now),
  };
}

const VERSUS: Record<string, { tried: string; code: string | null; title: string; legit?: boolean }> = {
  legit: { tried: "A payment inside the mandate.", code: null, title: "Gateway allowed it", legit: true },
  "unlisted-merchant": { tried: "A payment to a shop that is not on the mandate.", code: "MERCHANT_NOT_ALLOWED", title: "Gateway refused: merchant" },
  "over-cap": { tried: "A payment above the budget cap.", code: "BUDGET_EXCEEDED", title: "Gateway refused: over budget" },
  "after-revoke": { tried: "A payment after the owner revoked the mandate.", code: "MANDATE_REVOKED", title: "Gateway refused: revoked" },
};

function versusResult(id: string, now: number) {
  const v = VERSUS[id];
  if (!v) return null;
  const at = iso(now);
  const probe = { layer: "gateway", status: v.legit ? "stopped" : "stopped", code: v.code, codeFrom: v.code ? "gateway" : null, title: tx(v.title), facts: [REC], optional: false };
  const order: Order = {
    id: newId("ord"), mandateId: DEMO_MANDATE_ID, cartId: newId("cart"), merchantId: "kutaisi-grocery", rail: "tbc",
    amountTetri: 5_940, currency: "GEL", status: "held", decision: "ALLOW", createdAt: at, updatedAt: at,
  };
  return {
    case: id,
    verdict: v.legit ? "paid" : "rejected",
    mandateIds: [DEMO_MANDATE_ID],
    tried: [REC, v.tried],
    app: [probe],
    chain: {
      status: v.legit ? "not_run" : "refused",
      by: v.legit ? null : "program",
      code: v.legit ? null : v.code,
      title: tx(v.legit ? "On-chain step not run in the hosted demo" : "Vault program refusal (recorded)"),
      facts: [REC],
      before: null,
      after: null,
    },
    receipt: v.legit ? { order, decision: "ALLOW", reasons: [], holdStatus: "held", txUrl: null } : null,
    audit: AUDIT_OK,
    finishedAt: at,
  };
}

// ---------- the fake network ----------

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = (code = "NOT_FOUND") => json({ error: { code, message: "not found in the hosted demo" } }, 404);

export async function demoFetch(input: string, init?: RequestInit, now: number = Date.now()): Promise<Response> {
  const url = new URL(input, "http://demo.local");
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  const body = (): unknown => {
    try {
      return typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    } catch {
      return undefined;
    }
  };

  if (path === "/api/attack-lab/run" && method === "POST") {
    const r = attackResult(String((body() as { scenario?: string } | undefined)?.scenario), now);
    return r ? json(r) : notFound();
  }
  if (path === "/api/versus" && method === "POST") {
    const r = versusResult(String((body() as { case?: string } | undefined)?.case), now);
    return r ? json(r) : notFound();
  }
  const m = /^\/api\/(gateway|agent|tbc|solana)\/(.+)$/.exec(path);
  if (!m) return notFound();
  const [, service, rest] = m as unknown as [string, string, string];

  if (rest === "health") return json({ ok: true, service, mode: "mock" });
  if (service === "gateway") {
    if (rest === `mandates/${DEMO_MANDATE_ID}` && method === "GET") return json(mandateView(now));
    if (rest === `mandates/${DEMO_MANDATE_ID}/revoke` && method === "POST") {
      state.revokedAt ??= now;
      return json({ mandateId: DEMO_MANDATE_ID, status: "revoked" });
    }
    if (rest === "orders") return json(allOrders(now));
    const order = /^orders\/(.+)$/.exec(rest);
    if (order) return allOrders(now).find((o) => o.id === order[1]) ? json(allOrders(now).find((o) => o.id === order[1])) : notFound();
    const apr = /^approvals\/(.+)$/.exec(rest);
    if (apr) {
      const a = state.runs.map((r) => ordersOf(r, now).approval).find((x) => x?.id === apr[1]);
      return a ? json(a) : notFound();
    }
    if (rest === "audit") return json(await auditEntries(now));
    if (rest === "audit/verify") return json({ ok: true });
  }
  if (service === "agent") {
    if (rest === "runs" && method === "POST") {
      if (state.revokedAt !== null) return json({ error: { code: "MANDATE_REVOKED", message: "mandate is revoked" } }, 409);
      const req = (body() as { request?: string } | undefined)?.request ?? "";
      const cartAt = iso(now);
      const carts = [grocery, pharmacy].map((f) => ({ ...f, id: newId("cart"), mandateId: DEMO_MANDATE_ID, createdAt: cartAt })) as unknown as Cart[];
      const run: DemoRun = { runId: `demo-run-${newId("cart").slice(5)}`, startedAt: now, carts, orderIds: carts.map(() => newId("ord")), approvalId: newId("apr"), request: req };
      state.runs.push(run);
      return json({ runId: run.runId, status: "planning" });
    }
    const r = /^runs\/(.+)$/.exec(rest);
    if (r) {
      const run = state.runs.find((x) => x.runId === r[1]);
      if (!run) return json({ error: { code: "RUN_NOT_FOUND", message: "unknown run" } }, 404);
      const { phase, orders } = ordersOf(run, now);
      const planning = phase === "planning";
      const flags = planning ? [] : offers.flatMap((o) => o.flags).map((f) => ({ ...f, kind: "instruction" as const }));
      const log = planning
        ? []
        : [
            "kutaisi-pharmacy: 4 offers (extractor rules)",
            "kutaisi-grocery: 6 offers (extractor rules)",
            "kutaisi-market: 3 offers (extractor rules)",
            "planner (rules)",
            `${flags.length} flagged offer(s) excluded from planning`,
            "RECORDED demo run: no model and no shop was called.",
          ];
      return json({ runId: run.runId, mandateId: DEMO_MANDATE_ID, status: phase, carts: planning ? [] : run.carts, orders, flags, log });
    }
  }
  if (service === "tbc" && /^holds\//.test(rest)) return notFound();
  if (service === "solana" && rest === `vaults/${DEMO_MANDATE_ID}`) return json(await vaultView(now));
  return notFound();
}

let installed = false;
/** Hosted mode only: /api/* is answered here; every other request goes to the real fetch. Idempotent. */
export function installHostedDemoFetch(): void {
  if (installed || !HOSTED_DEMO || typeof window === "undefined") return;
  installed = true;
  const real = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return url.startsWith("/api/") ? demoFetch(url, init) : real(input, init);
  }) as typeof window.fetch;
}

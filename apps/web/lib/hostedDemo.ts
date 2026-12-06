// HOSTED DEMO MODE (NEXT_PUBLIC_HOSTED_DEMO=1). The public Vercel build has no Gateway, agent, bank simulator or
// Solana adapter. In this mode the browser answers its own /api/* calls from recorded demo data held in memory
// (reload = reset). Nothing here is read from a service and no money, Telegram message or chain call exists.
import { SignedMandate as SignedMandateSchema, appendAudit, mandateHash, newId } from "@mandati/shared";
import type { AuditEntry, Approval, Cart, Order, SignedMandate } from "@mandati/shared";
import grocery from "@mandati/shared/fixtures/cart.grocery.json" with { type: "json" };
import pharmacy from "@mandati/shared/fixtures/cart.pharmacy.json" with { type: "json" };
import mandateFixture from "@mandati/shared/fixtures/mandate.signed.json" with { type: "json" };
import offers from "@mandati/shared/fixtures/offers.grocery.json" with { type: "json" };
import { RECORDED_CATALOGS } from "./hostedCatalog.ts";
import type { Text } from "./text.ts";


export function isHostedDemo(env: Record<string, string | undefined> = process.env): boolean {
  return env.NEXT_PUBLIC_HOSTED_DEMO === "1";
}

/** Georgian + English. NEW Georgian: needs a native check. */
export const HOSTED_TEXT = {
  badge: { ka: "სადემონსტრაციო მონაცემები", en: "Demo data" } satisfies Text,
  phoneView: { ka: "ტელეფონის ხედი", en: "Phone view" } satisfies Text,
  recordedNote: {
    ka: "ეს გვერდი ჩაწერილ შედეგებს აჩვენებს: ცოცხალ სერვისზე არაფერი გაშვებულა და Telegram-ში არაფერი გაგზავნილა. ნამდვილი გაშვებისთვის ლოკალურად ჩართეთ სერვისები (იხ. README).",
    en: "This page shows recorded results: nothing ran against a live service and nothing was sent to Telegram. Run the services locally for the real thing (see the README).",
  } satisfies Text,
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

type DemoRun = { runId: string; mandateId: string; startedAt: number; carts: Cart[]; orderIds: string[]; approvalId: string; request: string };
/** A mandate the fake Gateway knows: the shipped demo one, plus any the desktop app signs and registers. */
type KnownMandate = { signed: SignedMandate; revokedAt: number | null };
type Decision = { approve: boolean; at: number };

type DemoState = {
  bootAt: number;
  registered: Map<string, KnownMandate>;
  runs: DemoRun[];
  decisions: Map<string, Decision>;
};

let state: DemoState = fresh();

function fresh(): DemoState {
  return { bootAt: Date.now(), registered: new Map(), runs: [], decisions: new Map() };
}

export function resetHostedDemo(): void {
  state = fresh();
}

// The demo survives page reloads and hard navigations within the tab (sessionStorage); a new tab starts fresh.
const STORE = "mandati.hosted-demo.v1";
function persist(): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(STORE, JSON.stringify({ ...state, registered: [...state.registered], decisions: [...state.decisions] }));
  } catch {
    // storage refused: the demo keeps working in memory
  }
}
function restore(): void {
  try {
    const raw = sessionStorage.getItem(STORE);
    if (!raw) return;
    const saved = JSON.parse(raw) as Omit<DemoState, "registered" | "decisions"> & { registered: [string, KnownMandate][]; decisions: [string, Decision][] };
    state = { ...saved, registered: new Map(saved.registered), decisions: new Map(saved.decisions) };
  } catch {
    state = fresh();
  }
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

/** The mandate for an id: one registered by the desktop app, or the shipped demo mandate (never re-signed). */
function known(id: string): KnownMandate | null {
  const reg = state.registered.get(id);
  if (reg) return reg;
  if (id !== DEMO_MANDATE_ID) return null;
  const fixture: KnownMandate = { signed: demoMandate(), revokedAt: null };
  state.registered.set(id, fixture);
  return fixture;
}

type Phase = "planning" | "awaiting_approval" | "done";

function ordersOf(run: DemoRun, now: number): { phase: Phase; orders: Order[]; approval: Approval | null } {
  const ready = run.startedAt + PLANNING_MS;
  if (now < ready) return { phase: "planning", orders: [], approval: null };
  const km = known(run.mandateId)!;
  const m = km.signed.mandate;
  const decision = state.decisions.get(run.approvalId);
  const revoked = km.revokedAt !== null;
  const at = iso(ready);
  let left = m.budgetTetri;
  const orders = run.carts.map((cart, i): Order => {
    const stepUp = cart.totalTetri > m.stepUpAboveTetri;
    const overBudget = cart.totalTetri > left;
    let status: Order["status"];
    if (overBudget) status = "blocked";
    else if (!stepUp) status = revoked ? "released" : "held";
    else if (decision?.approve) status = revoked ? "released" : "held";
    else if (decision && !decision.approve) status = "blocked";
    else status = revoked ? "blocked" : "pending_approval";
    if (status !== "blocked") left -= cart.totalTetri;
    return {
      id: run.orderIds[i]!,
      mandateId: m.id,
      cartId: cart.id,
      merchantId: cart.merchantId,
      rail: stepUp && m.rails.includes("solana") ? "solana" : (m.rails[0] ?? "tbc"),
      amountTetri: cart.totalTetri,
      currency: "GEL",
      status,
      decision: overBudget ? "BLOCK" : stepUp ? "STEP_UP" : "ALLOW",
      ...(stepUp && !overBudget ? { approvalId: run.approvalId } : {}),
      createdAt: at,
      updatedAt: decision ? iso(decision.at) : at,
    };
  });
  const stepOrder = orders.find((o) => o.decision === "STEP_UP");
  if (!stepOrder) return { phase: "done", orders, approval: null };
  const approval: Approval = {
    id: run.approvalId,
    orderId: stepOrder.id,
    mandateId: m.id,
    merchantId: stepOrder.merchantId,
    amountTetri: stepOrder.amountTetri,
    reasons: [{ code: "ABOVE_STEP_UP_THRESHOLD", ruleId: "R-STEPUP", message: `${(stepOrder.amountTetri / 100).toFixed(2)} ₾ > ${(m.stepUpAboveTetri / 100).toFixed(2)} ₾ approval threshold` }],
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
  if (!run || state.decisions.has(approvalId) || known(run.mandateId)?.revokedAt) return false;
  state.decisions.set(approvalId, { approve, at: Date.now() });
  persist();
  return true;
}

function allOrders(now: number, mandateId?: string): Order[] {
  return state.runs.filter((r) => !mandateId || r.mandateId === mandateId).flatMap((r) => ordersOf(r, now).orders);
}

function mandateView(km: KnownMandate, now: number) {
  const m = km.signed.mandate;
  const orders = allOrders(now, m.id);
  const held = orders.filter((o) => o.status === "held" || o.status === "pending_approval").reduce((s, o) => s + o.amountTetri, 0);
  const expired = Date.parse(m.expiresAt) <= now;
  return { signed: km.signed, status: km.revokedAt ? "revoked" : expired ? "expired" : "active", spentTetri: 0, heldTetri: held, remainingBudgetTetri: Math.max(0, m.budgetTetri - held) };
}

async function auditEntries(km: KnownMandate, now: number): Promise<AuditEntry[]> {
  const chain: AuditEntry[] = [];
  const mid = km.signed.mandate.id;
  const add = async (at: string, type: AuditEntry["type"], refId: string, payload: Record<string, unknown>) => {
    chain.push(await appendAudit(chain.at(-1) ?? null, { at, type, mandateId: mid, refId, payload }));
  };
  await add(km.signed.mandate.createdAt, "mandate.registered", mid, { mandateHash: await mandateHash(km.signed.mandate) });
  for (const run of state.runs.filter((r) => r.mandateId === mid)) {
    const { orders, approval } = ordersOf(run, now);
    if (orders.length === 0) continue;
    for (const f of offers.flatMap((o) => o.flags)) await add(orders[0]!.createdAt, "injection.flagged", run.runId, { field: f.field });
    for (const o of orders) {
      const reasons = o.decision === "STEP_UP" ? ["ABOVE_STEP_UP_THRESHOLD"] : o.decision === "BLOCK" ? ["BUDGET_EXCEEDED"] : [];
      await add(o.createdAt, "payment.decided", o.id, { decision: o.decision, amountTetri: o.amountTetri, reasons });
    }
    if (approval) {
      await add(approval.createdAt, "approval.requested", approval.id, { orderId: approval.orderId });
      if (approval.decidedAt) await add(approval.decidedAt, "approval.decided", approval.id, { approve: approval.status === "approved" });
    }
  }
  if (km.revokedAt) await add(iso(km.revokedAt), "mandate.revoked", mid, {});
  return chain;
}

// A placeholder, not an on-chain account: the hosted demo never talks to Solana.
const B58 = "DemoRecordedDataNotonChain111111111111111111";
const PROGRAM_ID = "7jJgWanobU8YxiXbFPGmDsLJunU6M37Kc2Z35gKniEFp";

async function vaultView(km: KnownMandate, now: number) {
  const m = km.signed.mandate;
  const solana = allOrders(now, m.id).filter((o) => o.rail === "solana" && o.status === "held");
  const spent = solana.reduce((s, o) => s + o.amountTetri, 0);
  return {
    vault: B58, vaultToken: B58, programId: PROGRAM_ID, owner: B58, agent: B58, approver: B58, mint: B58,
    mandateId: m.id,
    mandateHash: await mandateHash(m),
    budgetTetri: m.budgetTetri,
    spentTetri: spent,
    remainingTetri: m.budgetTetri - spent,
    vaultBalanceTetri: null,
    stepUpAboveTetri: m.stepUpAboveTetri,
    expiresAt: m.expiresAt,
    expired: Date.parse(m.expiresAt) <= now,
    revoked: km.revokedAt !== null,
    merchants: m.allowedMerchants ?? ["kutaisi-pharmacy", "kutaisi-grocery"],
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
  const shop = /^\/api\/(shop-pharmacy|shop-grocery|shop-market)\/catalog$/.exec(path);
  if (shop) return json(RECORDED_CATALOGS[shop[1]!]);
  const m = /^\/api\/(gateway|agent|tbc|solana)\/(.+)$/.exec(path);
  if (!m) return notFound();
  const [, service, rest] = m as unknown as [string, string, string];

  if (rest === "health") return json({ ok: true, service, mode: "mock" });
  if (service === "gateway") {
    if (rest === "mandates" && method === "POST") {
      // The desktop app signs its own mandate in the browser; the fake Gateway just remembers it (no re-verification).
      const parsed = SignedMandateSchema.safeParse(body());
      if (!parsed.success) return json({ error: { code: "INVALID_MANDATE", message: "mandate rejected" } }, 400);
      state.registered.set(parsed.data.mandate.id, { signed: parsed.data, revokedAt: null });
      persist();
      return json({ mandateId: parsed.data.mandate.id, mandateHash: await mandateHash(parsed.data.mandate), status: "active" });
    }
    const mand = /^mandates\/([^/]+)(\/revoke)?$/.exec(rest);
    if (mand) {
      const km = known(decodeURIComponent(mand[1]!));
      if (!km) return notFound("MANDATE_NOT_FOUND");
      if (!mand[2] && method === "GET") return json(mandateView(km, now));
      if (mand[2] && method === "POST") {
        km.revokedAt ??= now;
        persist();
        return json({ mandateId: km.signed.mandate.id, status: "revoked" });
      }
    }
    if (rest === "orders" || rest.startsWith("orders?")) return json(allOrders(now, url.searchParams.get("mandateId") ?? undefined));
    const order = /^orders\/(.+)$/.exec(rest);
    if (order) return allOrders(now).find((o) => o.id === order[1]) ? json(allOrders(now).find((o) => o.id === order[1])) : notFound();
    const apr = /^approvals\/(.+)$/.exec(rest);
    if (apr) {
      const a = state.runs.map((r) => ordersOf(r, now).approval).find((x) => x?.id === apr[1]);
      return a ? json(a) : notFound();
    }
    if (rest === "audit") {
      const km = known(url.searchParams.get("mandateId") ?? DEMO_MANDATE_ID);
      return km ? json(await auditEntries(km, now)) : notFound("MANDATE_NOT_FOUND");
    }
    if (rest === "audit/verify") {
      const km = known(url.searchParams.get("mandateId") ?? DEMO_MANDATE_ID);
      if (!km) return notFound("MANDATE_NOT_FOUND");
      const n = (await auditEntries(km, now)).length;
      return json({ ok: true, entries: n });
    }
  }
  if (service === "agent") {
    if (rest === "runs" && method === "POST") {
      const b = body() as { request?: string; mandateId?: string } | undefined;
      const km = known(b?.mandateId ?? DEMO_MANDATE_ID);
      if (!km) return notFound("MANDATE_NOT_FOUND");
      if (km.revokedAt !== null) return json({ error: { code: "MANDATE_REVOKED", message: "mandate is revoked" } }, 409);
      const req = b?.request ?? "";
      const cartAt = iso(now);
      const allowed = km.signed.mandate.allowedCategories;
      const carts = [grocery, pharmacy]
        .filter((f) => f.items.every((i) => allowed.includes(i.category as never)))
        .map((f) => ({ ...f, id: newId("cart"), mandateId: km.signed.mandate.id, createdAt: cartAt })) as unknown as Cart[];
      const run: DemoRun = { runId: `demo-run-${newId("cart").slice(5)}`, mandateId: km.signed.mandate.id, startedAt: now, carts, orderIds: carts.map(() => newId("ord")), approvalId: newId("apr"), request: req };
      state.runs.push(run);
      persist();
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
      return json({ runId: run.runId, mandateId: run.mandateId, status: phase, carts: planning ? [] : run.carts, orders, flags, log });
    }
  }
  if (service === "tbc" && /^holds\//.test(rest)) return notFound();
  const vaultOf = service === "solana" ? /^vaults\/([^/]+)$/.exec(rest) : null;
  if (vaultOf) {
    // Only the phone's shipped demo mandate gets the labelled placeholder vault. A mandate signed on the desktop gets
    // none: the proof page then says "no vault" instead of showing placeholder addresses as on-chain facts.
    const id = decodeURIComponent(vaultOf[1]!);
    const km = id === DEMO_MANDATE_ID ? known(id) : null;
    return km ? json(await vaultView(km, now)) : notFound("VAULT_NOT_FOUND");
  }
  return notFound();
}

let installed = false;
/** Hosted mode only: /api/* is answered here; every other request goes to the real fetch. Idempotent. */
export function installHostedDemoFetch(): void {
  if (installed || !HOSTED_DEMO || typeof window === "undefined") return;
  installed = true;
  restore();
  // Fallback (new tab): the browser still remembers the mandate it signed, so register it again instead of
  // calling it "an earlier session". Orders and revocation start empty.
  try {
    const saved = JSON.parse(localStorage.getItem("mandati.session.v1") ?? "null") as { signed?: unknown } | null;
    const parsed = SignedMandateSchema.safeParse(saved?.signed);
    if (parsed.success && !state.registered.has(parsed.data.mandate.id)) state.registered.set(parsed.data.mandate.id, { signed: parsed.data, revokedAt: null });
  } catch {
    // no storage: the visitor just signs again
  }
  const real = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return url.startsWith("/api/") ? demoFetch(url, init) : real(input, init);
  }) as typeof window.fetch;
}

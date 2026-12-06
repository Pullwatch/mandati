// Demo Mode: the three-minute story, step by step, against the running services. Every check is read back
// from a service; a step that cannot run says NOT RUN with the reason. Nothing is replayed from fixtures.
import { formatGel, mandateHash } from "@mandati/shared";
import type { Order, SignedMandate } from "@mandati/shared";
import { ServiceError } from "./api.ts";
import type { Client } from "./api.ts";
import type { RunStatus } from "./contracts.ts";
import { readFamily } from "./family.ts";
import { DEFAULT_DRAFT, signDraft } from "./mandate.ts";
import { readVault, verifyAudit } from "./proof.ts";
import { reasonTitle } from "./reasons.ts";
import { shopName } from "./text.ts";
import type { Text } from "./text.ts";
import type { VersusReply } from "./versus/client.ts";
import { VAULT_GAP } from "./proofText.ts";

const T = (ka: string, en: string): Text => ({ ka, en });

/** Written into the signed note. Only mandates carrying it may be approved by the demo's mock button. */
export const DEMO_MARKER = "[DEMO]";
export const isDemoNote = (note: string | undefined): boolean => readFamily(note)?.note === DEMO_MARKER;

export const GROCERY_REQUEST = "პური";
export const PHARMACY_REQUEST = "დედას უყიდე პარაცეტამოლი, D ვიტამინი, წნევის აპარატი";

export type CheckStatus = "pass" | "fail" | "not_run";
export type Check = { status: CheckStatus; label: Text; detail: string };

export type Waiting = { orderId: string; approvalId: string; amountTetri: number; merchantId: string; reasons: string[]; expiresAt: string };

export type StepResult = {
  checks: Check[];
  /** The STEP_UP step stops here until a person (or the labelled mock button) answers. */
  waiting?: Waiting;
};

export type DemoMandate = { signed: SignedMandate; hash: string };

/** partial: everything that ran passed, but something did not run. */
export type Badge = "pass" | "partial" | "fail" | "not_run" | "waiting";

export function badgeOf(result: StepResult): Badge {
  if (result.checks.some((c) => c.status === "fail")) return "fail";
  if (result.waiting) return "waiting";
  const passed = result.checks.filter((c) => c.status === "pass").length;
  if (!passed) return "not_run";
  return passed === result.checks.length ? "pass" : "partial";
}

const pass = (label: Text, detail = ""): Check => ({ status: "pass", label, detail });
const fail = (label: Text, detail = ""): Check => ({ status: "fail", label, detail });
const notRun = (label: Text, detail: string): Check => ({ status: "not_run", label, detail });
const check = (ok: boolean, label: Text, detail = "") => (ok ? pass(label, detail) : fail(label, detail));

export type DemoOptions = { pollMs?: number; timeoutMs?: number };

class Late extends Error {}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A service that is off or silent means NOT RUN; anything else is reported with its own words. */
function broke(label: Text, e: unknown): StepResult {
  const detail = e instanceof ServiceError ? `${e.service}: ${e.code}` : e instanceof Error ? e.message : String(e);
  const unavailable = e instanceof Late || (e instanceof ServiceError && (e.kind === "down" || e.status >= 500));
  return { checks: [unavailable ? notRun(label, detail) : fail(label, detail)] };
}

async function waitRun(client: Client, runId: string, until: (r: RunStatus) => boolean, o: DemoOptions): Promise<RunStatus> {
  const deadline = Date.now() + (o.timeoutMs ?? 30_000);
  for (;;) {
    const run = await client.getRun(runId);
    if (run.status === "done" || run.status === "failed" || until(run)) return run;
    if (Date.now() >= deadline) throw new Late(`the agent run did not finish in time (${run.status})`);
    await delay(o.pollMs ?? 700);
  }
}

async function decisionsOf(client: Client, mandateId: string, orderId: string): Promise<{ decision: string; reasons: string[] }[]> {
  const log = await client.listAudit(mandateId);
  return log
    .filter((e) => e.type === "payment.decided" && e.refId === orderId)
    .map((e) => ({ decision: String(e.payload.decision), reasons: Array.isArray(e.payload.reasons) ? e.payload.reasons.map(String) : [] }));
}

const isPaid = (o: Order) => o.status === "held" || o.status === "captured";
const orderText = (o: Order) => `${shopName(o.merchantId)} · ${formatGel(o.amountTetri)} · ${o.status} · ${o.rail === "tbc" ? "TBC sim (MOCK)" : "Solana devnet"}`;

// ---------- 1. sign ----------

const SIGNED = T("მანდატი ხელმოწერილია ამ ბრაუზერში და Gateway-მ მიიღო", "Mandate signed in this browser and accepted by the Gateway");

export async function signStep(client: Client): Promise<{ result: StepResult; mandate: DemoMandate | null }> {
  try {
    const solana = await client.health("solana").then((h) => h.mode !== "unconfigured", () => false);
    const signed = await signDraft({ ...DEFAULT_DRAFT, rails: solana ? ["tbc", "solana"] : ["tbc"], note: DEMO_MARKER });
    const registered = await client.registerMandate(signed);
    const hash = await mandateHash(signed.mandate);
    const m = signed.mandate;
    return {
      mandate: { signed, hash },
      result: {
        checks: [
          pass(SIGNED, `${formatGel(m.budgetTetri)}, ${formatGel(m.stepUpAboveTetri)} · ${m.id}`),
          check(registered.mandateHash === hash, T("Gateway-ს ანაბეჭდი ემთხვევა ბრაუზერში გამოთვლილს", "The Gateway's hash equals the one computed here"), hash),
        ],
      },
    };
  } catch (e) {
    return { mandate: null, result: broke(SIGNED, e) };
  }
}

// ---------- 2. ALLOW ----------

const ALLOWED = T("სურსათი: ALLOW, თანხა დაიბლოკა", "Grocery: ALLOW, money held");

export async function allowStep(client: Client, d: DemoMandate, o: DemoOptions = {}): Promise<StepResult> {
  try {
    const id = d.signed.mandate.id;
    const before = new Set((await client.listOrders(id)).map((x) => x.id));
    const { runId } = await client.startRun(id, GROCERY_REQUEST);
    const run = await waitRun(client, runId, () => false, o);
    const order = (await client.listOrders(id)).find((x) => !before.has(x.id));
    if (!order) return { checks: [fail(ALLOWED, run.log.at(-1) ?? "the agent made no payment request")] };
    const first = (await decisionsOf(client, id, order.id))[0];
    return { checks: [check(first?.decision === "ALLOW" && isPaid(order), ALLOWED, `${first?.decision ?? "?"} · ${orderText(order)}`)] };
  } catch (e) {
    return broke(ALLOWED, e);
  }
}

// ---------- 3. STEP_UP ----------

const ASKED = T("აფთიაქი: STEP_UP, ფული დასტურამდე არ გადაადგილდა", "Pharmacy: STEP_UP, no money moved before approval");
const PAID_AFTER = T("დასტურის შემდეგ გადახდა შესრულდა", "Paid after the approval");

export async function stepUpStep(client: Client, d: DemoMandate, o: DemoOptions = {}): Promise<StepResult> {
  try {
    const id = d.signed.mandate.id;
    const before = new Set((await client.listOrders(id)).map((x) => x.id));
    const { runId } = await client.startRun(id, PHARMACY_REQUEST);
    const run = await waitRun(client, runId, (r) => r.orders.some((x) => x.status === "pending_approval"), o);
    const fresh = (await client.listOrders(id)).filter((x) => !before.has(x.id));
    const order = fresh.find((x) => x.status === "pending_approval") ?? fresh[0];
    if (!order) return { checks: [fail(ASKED, run.log.at(-1) ?? "the agent made no payment request")] };
    const reasons = (await decisionsOf(client, id, order.id))[0]?.reasons ?? [];
    const held = order.status === "pending_approval" && !order.railRef && !!order.approvalId && reasons.includes("ABOVE_STEP_UP_THRESHOLD");
    const asked = check(held, ASKED, `${reasons.map(reasonTitle).join(", ")} · ${orderText(order)}`);
    if (!held) return { checks: [asked] };
    const approval = await client.getApproval(order.approvalId!);
    return { checks: [asked], waiting: { orderId: order.id, approvalId: approval.id, amountTetri: order.amountTetri, merchantId: order.merchantId, reasons, expiresAt: approval.expiresAt } };
  } catch (e) {
    return broke(ASKED, e);
  }
}

/** Reads the order once. Still waiting: the same result comes back. */
export async function afterApproval(client: Client, result: StepResult): Promise<StepResult> {
  const w = result.waiting;
  if (!w) return result;
  const order = await client.getOrder(w.orderId);
  if (order.status === "pending_approval" || order.status === "authorized") return result;
  return { checks: [...result.checks, check(isPaid(order), PAID_AFTER, orderText(order))] };
}

/** The wait is given up: what ran stays, the approval part is NOT RUN. */
export const skipApproval = (result: StepResult, why: string): StepResult => ({ checks: [...result.checks, notRun(PAID_AFTER, why)] });

// ---------- 4. unauthorized ----------

const APP_BLOCK = T("ბიუჯეტზე მეტი: აპლიკაციამ შეაჩერა", "Over the cap: stopped by the application");
const CHAIN_BLOCK = T("ბლოკჩეინმაც (ან ადაპტერმა ხელმოწერამდე) უარყო", "Also rejected on the Solana side");

export async function blockedStep(run: () => Promise<VersusReply>): Promise<{ result: StepResult; mandateIds: string[] }> {
  const reply = await run();
  if (!reply.ok) return { result: { checks: [notRun(APP_BLOCK, reply.detail)] }, mandateIds: [] };
  const r = reply.result;
  const by = r.app.filter((p) => p.status === "stopped").map((p) => `${p.layer}${p.code ? ` ${p.code}` : ""}`).join(" + ");
  const facts = r.app.flatMap((p) => p.facts).join("; ");
  const required = r.app.filter((p) => !p.optional);
  const app: Check =
    r.app.some((p) => p.status === "failed") || r.audit.status === "broken" ? fail(APP_BLOCK, facts)
    : required.length && required.every((p) => p.status === "stopped") && r.audit.status === "verified" ? pass(APP_BLOCK, by)
    : notRun(APP_BLOCK, facts);
  const chain: Check =
    r.chain.status === "refused" ? pass(CHAIN_BLOCK, `${r.chain.by} ${r.chain.code}`)
    : r.chain.status === "failed" ? fail(CHAIN_BLOCK, r.chain.facts.join("; "))
    : notRun(CHAIN_BLOCK, r.chain.facts.join("; "));
  return { result: { checks: [app, chain] }, mandateIds: r.mandateIds };
}

// ---------- 5. revoke ----------

const REVOKED = T("მანდატი გაუქმდა Gateway-ში", "Mandate revoked at the Gateway");
const NO_MORE = T("აგენტი ახალ შეკვეთას აღარ აგზავნის", "The agent places no new order");
const VAULT_OFF = T("სეიფი ბლოკჩეინზეც გაუქმდა", "The vault is revoked on chain too");

export async function revokeStep(client: Client, d: DemoMandate, o: DemoOptions = {}): Promise<StepResult> {
  const id = d.signed.mandate.id;
  const checks: Check[] = [];
  try {
    await client.revokeMandate(id);
    const view = await client.getMandate(id);
    checks.push(check(view.status === "revoked", REVOKED, view.status));
  } catch (e) {
    return broke(REVOKED, e);
  }
  try {
    const before = (await client.listOrders(id)).length;
    const run = await waitRun(client, (await client.startRun(id, GROCERY_REQUEST)).runId, () => false, o);
    const added = (await client.listOrders(id)).length - before;
    checks.push(check(added === 0 && run.status === "failed", NO_MORE, run.log.at(-1) ?? ""));
  } catch (e) {
    checks.push(...broke(NO_MORE, e).checks);
  }
  const vault = await readVault(client, d.signed);
  checks.push(vault.state === "read" ? check(vault.vault.revoked, VAULT_OFF, vault.vault.vault) : notRun(VAULT_OFF, VAULT_GAP[vault.why].en));
  return { checks };
}

// ---------- 6. audit ----------

const CHAIN_OK = T("Gateway: აუდიტის ჯაჭვი მთელია", "Gateway: the audit chain is intact");
const HERE_OK = T("ბრაუზერში განმეორებით შემოწმდა და ხელმოწერილ მანდატს უკავშირდება", "Re-checked in the browser; it starts with the signed mandate");

export async function auditStep(client: Client, d: DemoMandate): Promise<StepResult> {
  try {
    const a = await verifyAudit(client, d.signed.mandate.id, d.hash);
    return {
      checks: [
        check(a.gateway.ok, CHAIN_OK, a.gateway.ok ? "" : `entry ${a.gateway.seq}: ${a.gateway.reason}`),
        check(a.here.ok && a.here.startsWithMandate, HERE_OK, `${a.here.entries} entries · ${a.here.headHash ?? ""}`),
      ],
    };
  } catch (e) {
    return broke(CHAIN_OK, e);
  }
}

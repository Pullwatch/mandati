// Shop with the agent: POST /runs and GET /runs/:runId through the web app's /api/agent proxy (K2's typed,
// Zod-parsed client), turned into what the phone shows. Pure functions; the polling lives in PhoneApp.
import { formatGel } from "@mandati/shared";
import type { Cart, DecisionKind, InjectionFlag, Order, OrderStatus } from "@mandati/shared";
import { ServiceError } from "../../../lib/api.ts";
import type { Client } from "../../../lib/api.ts";
import type { RunStatus } from "../../../lib/contracts.ts";
import { ORDER_STATUS, merchantName } from "./live.ts";
import type { Load } from "./live.ts";

export const MAX_REQUEST = 1000;
export const SHOP_POLL_MS = 2_000;

/** How a step was decided: by the model, by fixed rules, or by rules because the model failed. */
export type StepMode = "api" | "rules" | "rules-fallback";
const MODE_RE = "(api|rules-fallback|rules)";
const EXTRACTOR_LINE = new RegExp(`^([a-z0-9-]+): \\d+ offers \\(extractor ${MODE_RE}\\)`);
const PLANNER_LINE = new RegExp(`^planner \\(${MODE_RE}\\)`);

export const MODE_LABEL: Record<StepMode, string> = { api: "AI model", rules: "Rules", "rules-fallback": "Rules (model failed)" };

export type RunPhase = RunStatus["status"];
export const PHASE_LABEL: Record<RunPhase, string> = {
  planning: "Agent is working…",
  awaiting_approval: "Waiting for approval in Telegram",
  done: "Finished",
  failed: "Nothing bought",
};

export const DECISION_LABEL: Record<DecisionKind, { label: string; tone: "ok" | "wait" | "bad" }> = {
  ALLOW: { label: "ALLOW", tone: "ok" },
  STEP_UP: { label: "STEP_UP", tone: "wait" },
  BLOCK: { label: "BLOCK", tone: "bad" },
};

export type ShopCart = {
  cartId: string;
  merchant: string;
  total: string;
  items: { sku: string; name: string; qty: number; line: string }[];
  decision: DecisionKind | null;
  orderId: string | null;
  status: OrderStatus | null;
  statusLabel: string;
  tone: "ok" | "wait" | "muted" | "bad";
  /** STEP_UP and the Gateway is still waiting for the owner's Telegram answer. */
  waitingTelegram: boolean;
  label: string;
};

export type ShopFlag = { merchant: string; where: string; kind: InjectionFlag["kind"]; excerpt: string };

export type ShopRun = {
  runId: string;
  phase: RunPhase;
  phaseLabel: string;
  terminal: boolean;
  extractors: { merchant: string; mode: StepMode }[];
  planner: StepMode | null;
  carts: ShopCart[];
  totalTetri: number;
  flags: ShopFlag[];
  log: string[];
};

export function parseModes(log: readonly string[]): { extractors: { merchant: string; mode: StepMode }[]; planner: StepMode | null } {
  const extractors: { merchant: string; mode: StepMode }[] = [];
  let planner: StepMode | null = null;
  for (const line of log) {
    const e = EXTRACTOR_LINE.exec(line);
    if (e) extractors.push({ merchant: merchantName(e[1]), mode: e[2] as StepMode });
    const p = PLANNER_LINE.exec(line);
    if (p) planner = p[1] as StepMode;
  }
  return { extractors, planner };
}

function toCart(cart: Cart, order: Order | undefined): ShopCart {
  const merchant = merchantName(cart.merchantId);
  const total = formatGel(cart.totalTetri);
  const st = order ? ORDER_STATUS[order.status] : { label: "Not sent to the Gateway", tone: "muted" as const };
  const waitingTelegram = order?.status === "pending_approval";
  return {
    cartId: cart.id,
    merchant,
    total,
    items: cart.items.map((i) => ({ sku: i.sku, name: i.name, qty: i.quantity, line: formatGel(i.lineTotalTetri) })),
    decision: order?.decision ?? null,
    orderId: order?.id ?? null,
    status: order?.status ?? null,
    statusLabel: waitingTelegram ? "Waiting for approval in Telegram" : st.label,
    tone: st.tone,
    waitingTelegram,
    label: `${merchant}, ${total}, ${order ? `Gateway ${order.decision}, ` : ""}${waitingTelegram ? "Waiting for approval in Telegram" : st.label}`,
  };
}

/** "kutaisi-market/mkt-x.description" -> merchant + "mkt-x, description". The excerpt stays raw text. */
function toFlag(f: InjectionFlag): ShopFlag {
  const slash = f.field.indexOf("/");
  const merchant = slash > 0 ? merchantName(f.field.slice(0, slash)) : "Shop";
  const rest = slash > 0 ? f.field.slice(slash + 1) : f.field;
  const dot = rest.lastIndexOf(".");
  return { merchant, where: dot > 0 ? `${rest.slice(0, dot)}, ${rest.slice(dot + 1)}` : rest, kind: f.kind, excerpt: f.excerpt };
}

export function toShopRun(run: RunStatus): ShopRun {
  const { extractors, planner } = parseModes(run.log);
  const byCart = new Map(run.orders.map((o) => [o.cartId, o]));
  return {
    runId: run.runId,
    phase: run.status,
    phaseLabel: PHASE_LABEL[run.status],
    terminal: run.status === "done" || run.status === "failed",
    extractors,
    planner,
    carts: run.carts.map((c) => toCart(c, byCart.get(c.id))),
    totalTetri: run.carts.reduce((s, c) => s + c.totalTetri, 0),
    flags: run.flags.map(toFlag),
    log: [...run.log],
  };
}

export function describeAgentError(e: unknown): string {
  if (e instanceof ServiceError) {
    if (e.kind === "down") return e.code === "SERVICE_TIMEOUT" ? "The agent did not answer in time." : "The agent is not reachable.";
    if (e.kind === "shape") return "The agent sent an unexpected response.";
    if (e.status === 404) return e.code === "RUN_NOT_FOUND" ? "The agent no longer knows this run (it was restarted)." : "The agent does not know this mandate.";
    return `The agent refused the request (${e.code}).`;
  }
  return "Something went wrong.";
}

export type StartResult = { ok: true; runId: string } | { ok: false; message: string };

export async function startShopRun(client: Client, mandateId: string, request: string): Promise<StartResult> {
  const text = request.trim();
  if (!text) return { ok: false, message: "Write what the agent should buy." };
  if (text.length > MAX_REQUEST) return { ok: false, message: `Keep the request under ${MAX_REQUEST} characters.` };
  try {
    const created = await client.startRun(mandateId, text);
    return { ok: true, runId: created.runId };
  } catch (e) {
    return { ok: false, message: describeAgentError(e) };
  }
}

export async function loadShopRun(client: Client, runId: string): Promise<Load<ShopRun>> {
  try {
    return { state: "ok", data: toShopRun(await client.getRun(runId)) };
  } catch (e) {
    return { state: "error", message: describeAgentError(e) };
  }
}

/** Polls until the run is done or failed, then answers from the last result without calling the agent. */
export function shopRunLoader(client: Client, runId: string): () => Promise<Load<ShopRun>> {
  let final: Load<ShopRun> | null = null;
  return async () => {
    if (final) return final;
    const load = await loadShopRun(client, runId);
    if (load.state === "ok" && load.data.terminal) final = load;
    return load;
  };
}

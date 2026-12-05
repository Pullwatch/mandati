// One run: read the shops, quarantine their text, plan, pay through the Gateway, wait for approvals.
// Runs live in memory (lost on restart). Log lines carry ids, amounts and reason codes, never shop text.
import { formatGel } from "@mandati/shared";
import type { Cart, Decision, InjectionFlag, Offer, Order, Rail } from "@mandati/shared";
import { extract } from "./extractor.ts";
import type { GatewayClient, MandateView } from "./gateway.ts";
import type { LlmFn } from "./llm.ts";
import { plan } from "./planner.ts";
import type { Shop } from "./shops.ts";

export const MAX_CATALOG_CHARS = 2_000_000;
const MAX_RUNS = 500;

export type RunStatus = "planning" | "awaiting_approval" | "done" | "failed";
export type Run = { runId: string; mandateId: string; status: RunStatus; carts: Cart[]; orders: Order[]; flags: InjectionFlag[]; log: string[] };

export type RunDeps = {
  gateway: GatewayClient;
  shops: readonly Shop[];
  fetchFn?: typeof fetch;
  llm?: { extractor: LlmFn | undefined; planner: LlmFn | undefined };
  now?: () => Date;
  pollMs?: number;
  /** Slightly longer than the Gateway's 15 minute approval lifetime. */
  approvalTimeoutMs?: number;
};

export function createRunStore() {
  const runs = new Map<string, Run>();
  return {
    get: (runId: string) => runs.get(runId),
    create(mandateId: string): Run {
      const run: Run = { runId: `run_${crypto.randomUUID().replaceAll("-", "")}`, mandateId, status: "planning", carts: [], orders: [], flags: [], log: [] };
      runs.set(run.runId, run);
      if (runs.size > MAX_RUNS) runs.delete(runs.keys().next().value!);
      return run;
    },
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message.slice(0, 200) : "unknown error");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Not settled yet: waiting for a human, or for the rail right after the approval. */
const isOpen = (o: Order) => o.status === "pending_approval" || o.status === "authorized";
const isPaid = (o: Order) => o.status === "held" || o.status === "captured";

export async function executeRun(run: Run, request: string, view: MandateView, deps: RunDeps): Promise<void> {
  const log = (line: string) => void run.log.push(line);
  try {
    if (view.status !== "active") {
      log(`mandate is ${view.status}; nothing was bought`);
      run.status = "failed";
      return;
    }
    const mandate = view.signed.mandate;
    const offers = await readShops(run, deps, log);
    const planned = await plan(
      { mandate, request, offers, remainingBudgetTetri: view.remainingBudgetTetri },
      { shops: deps.shops, ...(deps.llm?.planner ? { llm: deps.llm.planner } : {}), ...(deps.now ? { now: deps.now } : {}) },
    );
    log(`planner (${planned.mode}): ${planned.carts.length} cart(s), ${formatGel(planned.totalTetri)}`);
    planned.log.forEach(log);
    run.carts = planned.carts;
    if (!planned.carts.length) {
      run.status = "failed";
      return;
    }

    const rail: Rail = mandate.rails.includes("tbc") ? "tbc" : "solana";
    let unpaid = 0;
    for (const cart of planned.carts) {
      try {
        const decision = await authorize(deps.gateway, {
          mandateId: run.mandateId,
          cart,
          rail,
          idempotencyKey: `${run.runId}:${cart.id}`,
          plannedTotalTetri: cart.totalTetri,
        });
        log(describe(cart, decision));
        run.orders.push(await deps.gateway.getOrder(decision.orderId));
      } catch (e) {
        unpaid++;
        log(`${cart.merchantId}: payment request failed (${errText(e)})`);
      }
    }

    if (run.orders.some(isOpen)) await awaitOutcome(run, deps, log);

    unpaid += run.orders.filter((o) => !isPaid(o)).length;
    run.status = unpaid ? "failed" : "done";
    log(unpaid ? `finished: ${unpaid} of ${planned.carts.length} cart(s) not paid` : "finished: every cart is paid");
  } catch (e) {
    log(`run failed: ${errText(e)}`);
    run.status = "failed";
  }
}

async function authorize(gateway: GatewayClient, req: Parameters<GatewayClient["authorize"]>[0]): Promise<Decision> {
  try {
    return await gateway.authorize(req);
  } catch {
    // Same key, same body: if the first try did reach the Gateway it returns that decision.
    return await gateway.authorize(req);
  }
}

function describe(cart: Cart, d: Decision): string {
  const why = d.reasons.length ? ` (${d.reasons.map((r) => r.code).join(", ")})` : "";
  return `${cart.merchantId}: ${formatGel(cart.totalTetri)} -> ${d.decision}${why}, order ${d.orderId}`;
}

async function awaitOutcome(run: Run, deps: RunDeps, log: (line: string) => void): Promise<void> {
  const deadline = Date.now() + (deps.approvalTimeoutMs ?? 16 * 60_000);
  while (run.orders.some(isOpen)) {
    run.status = run.orders.some((o) => o.status === "pending_approval") ? "awaiting_approval" : "planning";
    if (Date.now() >= deadline) {
      log("gave up waiting for the Gateway; open orders were not confirmed");
      return;
    }
    await sleep(deps.pollMs ?? 2000);
    for (const [i, order] of run.orders.entries()) {
      if (!isOpen(order)) continue;
      try {
        const fresh = await deps.gateway.getOrder(order.id);
        run.orders[i] = fresh;
        if (!isOpen(fresh)) log(`${fresh.merchantId}: order ${fresh.id} is ${fresh.status}`);
      } catch {
        // Transient: try again on the next tick, until the deadline.
      }
    }
  }
}

async function readShops(run: Run, deps: RunDeps, log: (line: string) => void): Promise<Offer[]> {
  const read = await Promise.all(
    deps.shops.map(async (shop) => {
      try {
        const res = await (deps.fetchFn ?? fetch)(`${shop.baseUrl}/catalog`, { redirect: "error", signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (text.length > MAX_CATALOG_CHARS) throw new Error("catalog too large");
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          // The parser's message quotes the shop's text, so it is not passed on.
          throw new Error("catalog is not JSON");
        }
        return await extract(shop.id, raw, { ...(deps.llm?.extractor ? { llm: deps.llm.extractor } : {}), ...(deps.now ? { now: deps.now } : {}) });
      } catch (e) {
        return { shop: shop.id, error: errText(e) };
      }
    }),
  );

  const offers: Offer[] = [];
  for (const [i, result] of read.entries()) {
    const id = deps.shops[i]!.id;
    if ("error" in result) {
      log(`${id}: catalog unavailable (${result.error})`);
      continue;
    }
    const flagged = result.offers.filter((o) => o.flags.length).length;
    log(`${id}: ${result.offers.length} offers (extractor ${result.mode}), ${flagged} flagged`);
    result.warnings.forEach(log);
    run.flags.push(...result.flags);
    // Fail closed: a shop that tries to instruct the agent is not bought from at all, clean items included.
    if (result.flags.some((f) => f.kind === "instruction")) {
      log(`${id}: shop text tried to instruct the agent; nothing is bought from this shop`);
      continue;
    }
    offers.push(...result.offers);
  }
  return offers;
}

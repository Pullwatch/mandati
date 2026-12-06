// Compares the bank with the Gateway and repairs the difference, using only the Gateway's public API.
// The bank is the truth about money: lost callbacks are replayed, and holds of revoked mandates are released.
import type { Order } from "@mandati/shared";
import type { GatewayClient, RailEventName } from "./gateway.ts";
import type { Registry } from "./registry.ts";
import type { SimHold, SimRail } from "./sim.ts";
import { TbcError } from "./types.ts";
import type { Payment, TbcRail } from "./types.ts";

export type BankState = "pending" | "open" | "captured" | "released" | "refunded" | "failed" | "missing";
type Seen = { state: BankState; amountTetri: number };

export function stateOfPayment(p: Payment): Seen {
  switch (p.status) {
    case "WaitingConfirm":
      return { state: "open", amountTetri: p.amountTetri };
    case "Succeeded":
    case "PartialReturned":
      return { state: "captured", amountTetri: p.confirmedTetri || p.amountTetri };
    case "Returned":
      return p.confirmedTetri > 0 ? { state: "refunded", amountTetri: p.confirmedTetri } : { state: "released", amountTetri: p.amountTetri };
    case "Failed":
    case "Expired":
      return { state: "failed", amountTetri: p.amountTetri };
    default:
      return { state: "pending", amountTetri: p.amountTetri };
  }
}

const stateOfHold = (h: SimHold): Seen => ({
  state: h.status === "held" ? "open" : h.status,
  amountTetri: h.status === "captured" || h.status === "refunded" ? h.capturedTetri : h.amountTetri,
});

/** The rail events that bring a Gateway order up to the bank's state (only transitions the Gateway allows). */
export function eventsFor(order: Order["status"], bank: BankState): RailEventName[] {
  if (order === "authorized") {
    if (bank === "open") return ["held"];
    if (bank === "captured") return ["captured"];
    if (bank === "released") return ["held", "released"];
    if (bank === "refunded") return ["captured", "refunded"];
    if (bank === "failed" || bank === "missing") return ["failed"];
  }
  if (order === "held") {
    if (bank === "captured") return ["captured"];
    if (bank === "released") return ["released"];
    if (bank === "refunded") return ["captured", "refunded"];
    if (bank === "failed" || bank === "missing") return ["failed"];
  }
  if (order === "captured" && bank === "refunded") return ["refunded"];
  return [];
}

export type Report = {
  checkedOrders: number;
  fixed: { orderId: string; event: RailEventName; railRef: string }[];
  released: { mandateId: string; ref: string }[];
  /** Differences left for a human. */
  mismatches: { mandateId: string; ref: string; detail: string }[];
  errors: string[];
};

const emptyReport = (): Report => ({ checkedOrders: 0, fixed: [], released: [], mismatches: [], errors: [] });

export type ReconcilerDeps = { rail: TbcRail | SimRail; registry: Registry; gateway: GatewayClient; now?: () => Date };

export function createReconciler(deps: ReconcilerDeps) {
  const { rail, registry, gateway } = deps;
  const now = deps.now ?? (() => new Date());
  const sim = "listHolds" in rail ? rail : null;
  const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

  /** One thing the bank knows about: a tpay payment, or (sim only) a hold the Gateway placed directly. */
  type Item = { ref: string; orderId: string; seen: Seen };

  async function lookup(ref: string, holds: SimHold[]): Promise<Seen | null> {
    if (ref.startsWith("hold_")) {
      if (!sim) return null; // a simulator reference cannot be checked against real TBC
      // A hold made after the snapshot is not "missing": ask again before saying so.
      const hold = holds.find((h) => h.holdId === ref) ?? (await sim.listHolds()).find((h) => h.holdId === ref);
      return hold ? stateOfHold(hold) : { state: "missing", amountTetri: 0 };
    }
    try {
      return stateOfPayment(await rail.status(ref));
    } catch (e) {
      if (e instanceof TbcError && e.status === 404) return { state: "missing", amountTetri: 0 };
      throw e;
    }
  }

  async function release(ref: string): Promise<void> {
    if (ref.startsWith("hold_")) await sim!.releaseHold(ref);
    else await rail.cancel(ref);
  }

  async function push(report: Report, order: Order, ref: string, seen: Seen): Promise<void> {
    for (const event of eventsFor(order.status, seen.state)) {
      const res = await gateway.railEvent({
        orderId: order.id,
        rail: "tbc",
        event,
        railRef: ref,
        amountTetri: seen.amountTetri || order.amountTetri,
        at: now().toISOString(),
        detail: "reconciler",
      });
      if (!res.ok) {
        report.mismatches.push({ mandateId: order.mandateId, ref, detail: `gateway refused ${event} for ${order.id}: ${res.problem}` });
        return;
      }
      report.fixed.push({ orderId: order.id, event, railRef: ref });
    }
  }

  async function reconcileMandate(report: Report, mandateId: string, holds: SimHold[]): Promise<void> {
    const mandate = await gateway.mandate(mandateId);
    if (!mandate) {
      for (const h of holds.filter((h) => h.status === "held"))
        report.mismatches.push({ mandateId, ref: h.payId ?? h.holdId, detail: "open at the bank, mandate unknown to the gateway" });
      return;
    }

    const items = new Map<string, Item>();
    for (const h of holds) {
      const ref = h.payId ?? h.holdId;
      items.set(ref, { ref, orderId: h.orderId, seen: stateOfHold(h) });
    }
    for (const e of registry.all().filter((e) => e.mandateId === mandateId)) {
      try {
        const seen = (await lookup(e.payId, holds))!;
        items.set(e.payId, { ref: e.payId, orderId: e.orderId, seen });
      } catch (error) {
        report.errors.push(`${e.payId}: ${text(error)}`);
        items.delete(e.payId);
      }
    }

    if (mandate.status === "revoked") {
      for (const item of items.values()) {
        if (item.seen.state !== "open" && !(item.seen.state === "pending" && !item.ref.startsWith("hold_"))) continue;
        try {
          await release(item.ref);
          report.released.push({ mandateId, ref: item.ref });
          item.seen = (await lookup(item.ref, sim ? await sim.listHolds(mandateId) : []))!;
          if (item.ref.startsWith("hold_")) holds = holds.map((h) => (h.holdId === item.ref ? { ...h, status: "released" } : h));
        } catch (error) {
          report.errors.push(`release ${item.ref}: ${text(error)}`);
        }
      }
    }

    const orders = (await gateway.orders(mandateId)).filter((o) => o.rail === "tbc");
    for (const order of orders) {
      if (order.status !== "authorized" && order.status !== "held" && order.status !== "captured") continue;
      const ref = order.railRef ?? [...items.values()].find((i) => i.orderId === order.id)?.ref;
      if (!ref) continue; // still in flight: nothing at the bank to compare with yet
      report.checkedOrders++;
      try {
        const seen = items.get(ref)?.seen ?? (await lookup(ref, holds));
        if (!seen) report.mismatches.push({ mandateId, ref, detail: `cannot be checked in ${rail.mode} mode` });
        else await push(report, order, ref, seen);
      } catch (error) {
        report.errors.push(`${order.id}: ${text(error)}`);
      }
    }

    for (const item of items.values()) {
      if (item.seen.state !== "open") continue;
      const order = orders.find((o) => o.id === item.orderId);
      if (order && ["authorized", "held"].includes(order.status)) continue;
      report.mismatches.push({ mandateId, ref: item.ref, detail: order ? `open at the bank, gateway order is ${order.status}` : "open at the bank, no gateway order" });
    }
  }

  async function runOnce(): Promise<Report> {
    const report = emptyReport();
    let holds: SimHold[] = [];
    if (sim) {
      try {
        holds = await sim.listHolds();
      } catch (e) {
        // Without the bank's list, "missing" would be a guess: do nothing this round.
        report.errors.push(text(e));
        return report;
      }
    }
    for (const mandateId of new Set([...registry.mandates(), ...holds.map((h) => h.mandateId)])) {
      try {
        await reconcileMandate(report, mandateId, holds.filter((h) => h.mandateId === mandateId));
      } catch (e) {
        report.errors.push(`${mandateId}: ${text(e)}`);
      }
    }
    return report;
  }

  let running: Promise<Report> | undefined;
  return {
    /** Overlapping calls share one run. */
    run(): Promise<Report> {
      running ??= runOnce().finally(() => (running = undefined));
      return running;
    },

    /** Callback relay: the callback only names a payment, so ask the bank and forward what changed. */
    async syncPayment(payId: string): Promise<Report> {
      const report = emptyReport();
      const entry = registry.byPay(payId);
      if (!entry) return report; // not ours
      const seen = stateOfPayment(await rail.status(payId));
      const order = await gateway.order(entry.orderId);
      // An order paid under another reference is not this payment's business.
      if (!order || order.rail !== "tbc" || (order.railRef && order.railRef !== payId)) return report;
      report.checkedOrders = 1;
      await push(report, order, payId, seen);
      return report;
    },
  };
}

export type Reconciler = ReturnType<typeof createReconciler>;

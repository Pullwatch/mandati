// Callback relay: reports bank state changes to the Gateway's public POST /rail-events (docs/API.md).
// It never blocks a bank response: the Gateway holds the mandate lock while it waits for POST /holds.
import type { BankEvent } from "./bank.ts";

export type RelayOptions = {
  gatewayUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Waits between attempts after a network error or 5xx. */
  retryDelaysMs?: number[];
};

export function createRelay(opts: RelayOptions) {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  const delays = opts.retryDelaysMs ?? [500, 2000, 5000];
  const url = `${opts.gatewayUrl.replace(/\/$/, "")}/rail-events`;
  // One chain per hold, so "captured" can never overtake "held".
  const chains = new Map<string, Promise<void>>();

  async function deliver(e: BankEvent, at: string): Promise<void> {
    const body = JSON.stringify({
      orderId: e.orderId,
      rail: "tbc",
      event: e.event,
      railRef: e.holdId,
      amountTetri: e.amountTetri,
      at,
      ...(e.detail ? { detail: e.detail } : {}),
    });
    for (let attempt = 0; ; attempt++) {
      let problem: string;
      try {
        const res = await doFetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(10_000) });
        if (res.ok) return;
        problem = `gateway answered ${res.status} ${await res.text().catch(() => "")}`;
        // 4xx will not change on retry (e.g. a hold made behind the Gateway's back has no order there).
        if (res.status < 500) return console.warn(`[tbc-sim] ${e.event} for ${e.orderId} rejected: ${problem}`);
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      const wait = delays[attempt];
      if (wait === undefined) return console.warn(`[tbc-sim] gave up on ${e.event} for ${e.orderId}: ${problem}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  return {
    send(e: BankEvent): void {
      const at = now().toISOString();
      const next = (chains.get(e.holdId) ?? Promise.resolve()).then(() => deliver(e, at));
      chains.set(e.holdId, next);
      void next.finally(() => {
        if (chains.get(e.holdId) === next) chains.delete(e.holdId);
      });
    },
    /** Resolves when everything queued so far has been delivered or given up on. */
    async idle(): Promise<void> {
      await Promise.all(chains.values());
    },
  };
}

export type Relay = ReturnType<typeof createRelay>;

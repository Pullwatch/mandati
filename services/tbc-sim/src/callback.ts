// MOCK of TBC's payment callback: POST { PaymentId } only. The receiver must GET the payment to learn its status.
// The real retry schedule is not in the public docs we read; these delays are the simulator's.
export const CALLBACK_RETRY_DELAYS_MS = [2_000, 60_000, 300_000];

export type CallbackOptions = { fetch?: typeof fetch; delaysMs?: number[]; sleep?: (ms: number) => Promise<void> };

export function createCallbacks(opts: CallbackOptions = {}) {
  const doFetch = opts.fetch ?? fetch;
  const delays = opts.delaysMs ?? CALLBACK_RETRY_DELAYS_MS;
  // Retries live in memory only (lost on restart) and do not keep the process alive.
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));
  const pending = new Set<Promise<void>>();

  async function deliver(url: string, payId: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let problem: string;
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ PaymentId: payId }),
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 200) return;
        problem = `receiver answered ${res.status}`;
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      const wait = delays[attempt];
      if (wait === undefined) return console.warn(`[tbc-sim] gave up on callback for ${payId}: ${problem}`);
      await sleep(wait);
    }
  }

  return {
    send(url: string, payId: string): void {
      const p = deliver(url, payId);
      pending.add(p);
      void p.finally(() => pending.delete(p));
    },
    async idle(): Promise<void> {
      await Promise.all(pending);
    },
  };
}

export type Callbacks = ReturnType<typeof createCallbacks>;

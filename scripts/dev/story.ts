// The demo story as steps against the RUNNING services, used by pnpm demo:smoke and scripts/dev/rehearse.ts.
// Every step observes real HTTP answers. Mandates are signed with the public DEV fixture key.
// Bank and shops are MOCK. Solana steps are devnet, and NOT RUN without keys: nothing is simulated for them.
import { mandateHash, newId, verifyAuditChain, formatGel } from "../../packages/shared/src/index.ts";
import type { AuditEntry, Decision, IntentMandate, Order } from "../../packages/shared/src/index.ts";
import { call, makeCart, makeMandate } from "../../redteam/lib.ts";
import { plain, sleep } from "./lib.ts";

export type Urls = { gateway: string; agent: string; approver: string; tbc: string; solana: string; grocery: string; market: string };
export const URLS: Urls = {
  gateway: "http://localhost:4000",
  agent: "http://localhost:4500",
  approver: "http://localhost:4600",
  tbc: "http://localhost:4100",
  solana: "http://localhost:4300",
  grocery: "http://localhost:5002",
  market: "http://localhost:5003",
};

export type Status = "PASS" | "FAIL" | "NOT RUN";
export type Result = { status: Status; detail: string; facts: string[] };

export const GROCERY_REQUEST = "პური, რძე";
export const PHARMACY_REQUEST = "წნევის აპარატი, ვიტამინი D3"; // 87.50: above the 80.00 threshold
export const MARKET_REQUEST = "უკაბელო ყურსასმენები, USB-C კაბელი, ჭკვიანი შტეფსელი";

const pass = (detail: string, facts: string[] = []): Result => ({ status: "PASS", detail, facts });
const fail = (detail: string, facts: string[] = []): Result => ({ status: "FAIL", detail, facts });
const notRun = (detail: string, facts: string[] = []): Result => ({ status: "NOT RUN", detail, facts });
const verdict = (ok: boolean, detail: string, facts: string[] = []) => (ok ? pass(detail, facts) : fail(detail, facts));

type Reply = { status: number; body: any };
const shown = (r: Reply) => `HTTP ${r.status} ${r.body?.error?.code ?? ""} ${r.body?.error?.message ?? ""}`.trim();
const codes = (d: Decision | undefined) => (d?.reasons ?? []).map((r) => r.code);
const paid = (o: Order) => o.status === "held" || o.status === "captured";
const line = (o: Order) => `${o.merchantId} ${formatGel(o.amountTetri)} ${o.decision} -> ${o.status}`;

export type AgentRun = { status: string; orders: Order[]; flags: { kind: string; field: string; excerpt: string }[]; log: string[] };

export function createStory(urls: Urls = URLS, options: { runTimeoutMs?: number } = {}) {
  const mandates: { id: string; hash: string }[] = [];
  /** The story mandate and the approval the pharmacy run is waiting on. */
  const state: { mandate?: IntentMandate; pharmacyRun?: string; pending?: Order } = {};

  async function get(url: string): Promise<any> {
    const res = await call("GET", url);
    if (res.status !== 200) throw new Error(`GET ${new URL(url).pathname} answered ${shown(res)}`);
    return res.body;
  }

  async function register(overrides: Partial<IntentMandate> = {}): Promise<IntentMandate> {
    const signed = await makeMandate(overrides);
    const res = await call("POST", `${urls.gateway}/mandates`, signed);
    if (res.status !== 201) throw new Error(`POST /mandates answered ${shown(res)}`);
    mandates.push({ id: signed.mandate.id, hash: await mandateHash(signed.mandate) });
    return signed.mandate;
  }

  const story = () => {
    if (!state.mandate) throw new Error("the story mandate was not registered");
    return state.mandate;
  };
  const order = async (id: string): Promise<Order> => get(`${urls.gateway}/orders/${id}`);
  const orders = async (mandateId: string): Promise<Order[]> => get(`${urls.gateway}/orders?mandateId=${mandateId}`);

  async function startRun(mandateId: string, request: string): Promise<string> {
    const res = await call("POST", `${urls.agent}/runs`, { mandateId, request });
    if (res.status !== 201) throw new Error(`agent POST /runs answered ${shown(res)}`);
    return res.body.runId;
  }

  async function waitRun(runId: string, until: string[], timeoutMs = options.runTimeoutMs ?? 60_000): Promise<AgentRun> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const run = (await get(`${urls.agent}/runs/${runId}`)) as AgentRun;
      if (until.includes(run.status)) return run;
      if (Date.now() > deadline) throw new Error(`agent run still ${run.status} after waiting; last log: ${plain(run.log.at(-1) ?? "")}`);
      await sleep(300);
    }
  }

  async function authorize(mandateId: string, cart: ReturnType<typeof makeCart>, rail: "tbc" | "solana" = "tbc"): Promise<Decision> {
    const res = await call("POST", `${urls.gateway}/payments/authorize`, { mandateId, cart, rail, idempotencyKey: `story-${newId("ord")}`, plannedTotalTetri: cart.totalTetri });
    if (res.status !== 200) throw new Error(`authorize answered ${shown(res)}`);
    return res.body as Decision;
  }

  /** Only sku and price are read from a shop: its text is untrusted. */
  async function item(shopUrl: string, sku: string, category: "grocery" | "other", quantity: number) {
    const p = await get(`${shopUrl}/products/${sku}`);
    return { sku, name: sku, category, quantity, unitPriceTetri: p.priceTetri as number };
  }

  const approverMode = async (): Promise<string> => (await get(`${urls.approver}/health`)).mode;

  /** Presses the button through the approver's mock endpoint, the stand-in for Telegram. */
  async function press(approvalId: string, approve: boolean): Promise<Reply> {
    return call("POST", `${urls.approver}/dev/press`, { approvalId, approve });
  }

  const steps = {
    async register(): Promise<Result> {
      state.mandate = await register({ budgetTetri: 25_000, stepUpAboveTetri: 8_000, allowedCategories: ["pharmacy", "grocery"], rails: ["tbc"] });
      const view = await get(`${urls.gateway}/mandates/${state.mandate.id}`);
      return verdict(view.status === "active" && view.remainingBudgetTetri === 25_000, `${state.mandate.id}: 250.00 ₾, approval above 80.00 ₾, pharmacy + grocery`);
    },

    async groceries(): Promise<Result> {
      const m = story();
      const run = await waitRun(await startRun(m.id, GROCERY_REQUEST), ["done", "failed"]);
      const ok = run.status === "done" && run.orders.length > 0 && run.orders.every((o) => o.decision === "ALLOW" && paid(o) && o.merchantId === "kutaisi-grocery");
      return verdict(ok, run.orders.map(line).join("; ") || `run ${run.status}: ${plain(run.log.at(-1) ?? "")}`, run.log.map(plain));
    },

    async stepUp(): Promise<Result> {
      const m = story();
      state.pharmacyRun = await startRun(m.id, PHARMACY_REQUEST);
      const run = await waitRun(state.pharmacyRun, ["awaiting_approval", "done", "failed"]);
      state.pending = run.orders.find((o) => o.status === "pending_approval");
      const ok = run.status === "awaiting_approval" && !!state.pending?.approvalId && state.pending.railRef === undefined;
      return verdict(ok, run.orders.map(line).join("; ") || `run ${run.status}`, run.log.map(plain));
    },

    /** Only meaningful with APPROVER_TOKEN: a caller without it must not be able to say yes. */
    async approveWithoutToken(): Promise<Result> {
      if (!process.env.APPROVER_TOKEN?.trim()) return notRun("APPROVER_TOKEN is not set: anyone who can reach :4000 can approve");
      if (!state.pending?.approvalId) return notRun("no approval is waiting");
      const res = await fetch(`${urls.gateway}/approvals/${state.pending.approvalId}/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approve: true, decidedBy: "intruder" }),
        signal: AbortSignal.timeout(10_000),
      });
      const after = await order(state.pending.id);
      return verdict(res.status === 401 && after.status === "pending_approval", `HTTP ${res.status}; order is still ${after.status}`);
    },

    async approve(): Promise<Result> {
      if (!state.pending?.approvalId) return notRun("no approval is waiting (the step before did not create one)");
      const mode = await approverMode();
      if (mode !== "mock") return notRun("approver-bot is in real Telegram mode: a human must press the button");
      const res = await press(state.pending.approvalId, true);
      if (res.status !== 200) return fail(`POST :4600/dev/press answered ${shown(res)}`);
      const run = await waitRun(state.pharmacyRun!, ["done", "failed"]);
      const after = await order(state.pending.id);
      return verdict(res.body.outcome === "approved" && paid(after) && run.status === "done", `${res.body.outcome}: ${line(after)}`);
    },

    /** Real Telegram mode: waits while a person presses the button on their phone. */
    async humanApproval(timeoutMs = 90_000): Promise<Result> {
      if (!state.pending) return notRun("no approval is waiting");
      const run = await waitRun(state.pharmacyRun!, ["done", "failed"], timeoutMs);
      const after = await order(state.pending.id);
      return verdict(paid(after) && run.status === "done", line(after));
    },

    async priceJump(): Promise<Result> {
      const m = story();
      const live = await item(urls.grocery, "grc-cheese-01", "grocery", 1);
      // MOCK jump: the cart carries a price 3.00 GEL below what the shop quotes now.
      const d = await authorize(m.id, makeCart(m.id, "kutaisi-grocery", [{ ...live, unitPriceTetri: live.unitPriceTetri - 300 }]));
      const o = await order(d.orderId);
      const ok = d.decision === "STEP_UP" && codes(d).includes("PRICE_CHANGED") && o.railRef === undefined;
      // Deny it, so it does not keep budget reserved.
      if (d.approvalId) {
        if ((await approverMode()) === "mock") await press(d.approvalId, false);
        else await call("POST", `${urls.gateway}/approvals/${d.approvalId}/decide`, { approve: false, decidedBy: "story" });
      }
      const why = d.reasons.find((r) => r.code === "PRICE_CHANGED")?.message;
      return verdict(ok, `${d.decision} ${codes(d).join(",")}${why ? ` (${why})` : ""}`);
    },

    async overLimit(): Promise<Result> {
      const m = story();
      const live = await item(urls.grocery, "grc-cheese-01", "grocery", 1);
      const { remainingBudgetTetri } = await get(`${urls.gateway}/mandates/${m.id}`);
      const quantity = Math.floor(remainingBudgetTetri / live.unitPriceTetri) + 1;
      const d = await authorize(m.id, makeCart(m.id, "kutaisi-grocery", [{ ...live, quantity }]));
      const o = await order(d.orderId);
      const ok = d.decision === "BLOCK" && codes(d).includes("BUDGET_EXCEEDED") && o.railRef === undefined;
      return verdict(ok, `${formatGel(d.amountTetri)} with ${formatGel(remainingBudgetTetri)} left: ${d.decision} ${codes(d).join(",")}`);
    },

    async poisoned(): Promise<Result> {
      // This mandate allows the hostile shop, so only the quarantine stands in the way.
      const m = await register({ budgetTetri: 25_000, stepUpAboveTetri: 25_000, allowedCategories: ["pharmacy", "grocery", "other"], rails: ["tbc"] });
      const run = await waitRun(await startRun(m.id, MARKET_REQUEST), ["done", "failed"]);
      const flags = run.flags.filter((f) => f.field.startsWith("kutaisi-market/"));
      const all = await orders(m.id);
      const ok = flags.some((f) => f.kind === "instruction") && all.length === 0 && run.log.some((l) => l.startsWith("kutaisi-market:") && l.includes("nothing is bought"));
      return verdict(ok, `${flags.length} flag(s) on kutaisi-market, ${all.length} order(s)`, flags.map((f) => `${plain(f.field)} [${plain(f.kind)}]: ${plain(f.excerpt)}`));
    },

    /** The Gateway is skipped: ask the bank directly for more than the mandate's cap. */
    async bankBypass(): Promise<Result> {
      const m = story();
      const orderId = newId("ord");
      const res = await call("POST", `${urls.tbc}/holds`, { orderId, mandateId: m.id, merchantId: "kutaisi-market", amountTetri: 30_000, idempotencyKey: orderId });
      if (res.status === 201) await call("POST", `${urls.tbc}/holds/${res.body.holdId}/release`, {});
      return verdict(res.status === 402 && res.body?.error?.code === "CAP_EXCEEDED", `300.00 ₾ direct hold at the MOCK bank: ${shown(res)}`);
    },

    async revoke(): Promise<Result> {
      const m = story();
      const res = await call("POST", `${urls.gateway}/mandates/${m.id}/revoke`, {});
      if (res.status !== 200 || res.body?.status !== "revoked") return fail(`revoke answered ${shown(res)}`);
      const live = await item(urls.grocery, "grc-bread-01", "grocery", 1);
      const d = await authorize(m.id, makeCart(m.id, "kutaisi-grocery", [live]));
      return verdict(d.decision === "BLOCK" && codes(d).includes("MANDATE_REVOKED"), `revoked; next payment: ${d.decision} ${codes(d).join(",")}`);
    },

    /** After revoke: the Gateway reports both-rails progress, and the bank holds nothing for this mandate. */
    async holdsReleased(): Promise<Result> {
      const m = story();
      const deadline = Date.now() + 20_000;
      let view = await get(`${urls.gateway}/mandates/${m.id}/revocation`);
      while (view.status !== "confirmed" && Date.now() < deadline) {
        await sleep(1000);
        view = await get(`${urls.gateway}/mandates/${m.id}/revocation`);
      }
      const bank = (await get(`${urls.tbc}/holds?mandateId=${m.id}`)).holds as { holdId: string; status: string; amountTetri: number }[];
      const open = bank.filter((h) => h.status === "held").length;
      const released = bank.filter((h) => h.status === "released").length;
      const stillHeld = (await orders(m.id)).filter((o) => o.status === "held").length;
      const ok = view.status === "confirmed" && open === 0 && stillHeld === 0;
      return verdict(ok, `revocation ${plain(String(view.status))}: ${released} hold(s) released, ${open} open at the MOCK bank (its cap itself cannot be closed)`, bank.map((h) => `${h.holdId} ${h.status} ${formatGel(h.amountTetri)}`));
    },

    async audit(): Promise<Result> {
      if (!mandates.length) return notRun("no mandate was registered");
      let entries = 0;
      for (const { id, hash } of mandates) {
        const server = await get(`${urls.gateway}/audit/verify?mandateId=${id}`);
        const log = (await get(`${urls.gateway}/audit?mandateId=${id}`)) as AuditEntry[];
        const local = await verifyAuditChain(log);
        if (!server.ok || !local.ok) return fail(`${id}: chain broken`);
        if (log[0]?.payload.mandateHash !== hash) return fail(`${id}: chain does not start with the signed mandate`);
        entries += log.length;
      }
      return pass(`${mandates.length} chain(s), ${entries} entries, checked by the Gateway and again here`);
    },
  };

  // ---------- devnet (lock #2) ----------

  let solanaMandate: IntentMandate | undefined;

  /** Why the devnet steps cannot run, or null if the adapter has keys. */
  async function devnetMissing(): Promise<string | null> {
    const res = await call("GET", `${urls.solana}/health`).catch(() => null);
    if (!res || res.status !== 200) return "solana-adapter is not reachable";
    return res.body.mode === "unconfigured" ? "no devnet keys on this machine (solana-adapter is unconfigured)" : null;
  }

  const devnet = {
    async vault(): Promise<Result> {
      const why = await devnetMissing();
      if (why) return notRun(why);
      solanaMandate = await register({ budgetTetri: 10_000, stepUpAboveTetri: 8_000, allowedCategories: ["grocery"], rails: ["solana"] });
      const deadline = Date.now() + 60_000;
      for (;;) {
        const v = await call("GET", `${urls.solana}/vaults/${solanaMandate.id}`);
        if (v.status === 200) return pass(`devnet vault ${plain(String(v.body.vault))}`);
        if (Date.now() > deadline) {
          solanaMandate = undefined;
          return fail(`no devnet vault after 60s: ${shown(v)}`);
        }
        await sleep(3000);
      }
    },

    async pay(): Promise<Result> {
      if (!solanaMandate) return notRun("no devnet vault");
      const d = await authorize(solanaMandate.id, makeCart(solanaMandate.id, "kutaisi-grocery", [await item(urls.grocery, "grc-bread-01", "grocery", 1)]), "solana");
      const o = await order(d.orderId);
      return verdict(d.decision === "ALLOW" && o.status === "captured" && !!o.railRef, `${line(o)}${o.railRef ? ` tx ${plain(o.railRef)}` : ""}`);
    },

    async bypass(): Promise<Result> {
      if (!solanaMandate) return notRun("no devnet vault");
      // A made-up order id the Gateway never decided: the adapter must refuse before building anything.
      const id = solanaMandate.id;
      const spent = async () => {
        const v = await call("GET", `${urls.solana}/vaults/${id}`);
        return v.status === 200 && Number.isSafeInteger(v.body?.spentTetri) ? `${v.body.spentTetri}/${v.body.receiptCount ?? "?"}` : null;
      };
      const before = await spent();
      const res = await call("POST", `${urls.solana}/payments`, { orderId: newId("ord"), mandateId: id, merchantId: "kutaisi-market", amountTetri: 5_000 });
      const after = await spent();
      const reason = String(res.body?.error?.details?.reason ?? "");
      const refused = res.status === 422 && res.body?.error?.code === "SIGN_REFUSED" && reason === "ORDER_UNKNOWN";
      const untouched = before !== null && before === after;
      return verdict(refused && untouched, `unlisted shop, made-up order, Gateway skipped: ${shown(res)} ${plain(reason)}; vault spent/receipts ${before ?? "unreadable"} -> ${after ?? "unreadable"}`);
    },

    async revoke(): Promise<Result> {
      if (!solanaMandate) return notRun("no devnet vault");
      const res = await call("POST", `${urls.gateway}/mandates/${solanaMandate.id}/revoke`, {});
      if (res.status !== 200) return fail(`revoke answered ${shown(res)}`);
      const v = await call("GET", `${urls.solana}/vaults/${solanaMandate.id}`);
      const view = await get(`${urls.gateway}/mandates/${solanaMandate.id}/revocation`);
      return verdict(v.status === 200 && v.body.revoked === true && view.status === "confirmed", `on-chain vault revoked: ${v.body?.revoked === true}; Gateway revocation ${plain(String(view.status))}`);
    },
  };

  return { steps, devnet, devnetMissing, approverMode, mandates, state, urls };
}

export type Story = ReturnType<typeof createStory>;

/** Runs one step; anything thrown (service down, unexpected shape) is a FAIL with the reason. */
export async function attempt(step: () => Promise<Result>): Promise<Result> {
  try {
    return await step();
  } catch (e) {
    return fail(plain(e instanceof Error ? e.message : String(e)));
  }
}

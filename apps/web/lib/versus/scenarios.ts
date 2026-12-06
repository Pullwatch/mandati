// SERVER ONLY (used by /api/versus). One legitimate purchase and three unauthorized ones, against the
// running stack, with throwaway mandates. It builds on the Attack Lab: payments are only ever requested
// by the agent (never POST /payments/authorize from here). The Solana side knocks on the adapter directly,
// as a hijacked agent would, and reads the vault before and after.
import { setTimeout as delay } from "node:timers/promises";
import { formatGel, newId } from "@mandati/shared";
import type { IntentMandate } from "@mandati/shared";
import { NotRun, checkAudit, createLab, orderLine, outsideMandate, overLimit, paid, requireCatalog, revokedMandate, shown } from "../attacklab/scenarios.ts";
import type { Lab, LabOptions } from "../attacklab/scenarios.ts";
import { Hold, Vault } from "../contracts.ts";
import { explorerUrl, withoutPaths } from "../proof.ts";
import { verdictOfVersus } from "./contracts.ts";
import type { CaseId, ChainOutcome, LegitReceipt, VaultSnap, VersusResult } from "./contracts.ts";

export type VersusOptions = LabOptions;

const BREAD = "პური";
const title = (ka: string, en: string) => ({ ka, en });

const chainNotRun = (why: string, code: string | null = null, before: VaultSnap | null = null, after: VaultSnap | null = null): ChainOutcome => ({
  status: "not_run",
  by: null,
  code,
  title: title("ბლოკჩეინზე არ შემოწმებულა", "On-chain: NOT RUN"),
  facts: [why],
  before,
  after,
});

/** null when the adapter can reach devnet, else why not. */
async function solanaGap(lab: Lab): Promise<string | null> {
  try {
    const health = await lab.send("solana", "GET", "health");
    if (health.status !== 200) return `solana-adapter /health answered ${health.status}`;
    if (health.body?.mode === "unconfigured") return `no devnet keys on this machine: ${withoutPaths((health.body.missing ?? []).join("; "))}`;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "solana-adapter did not answer";
  }
}

async function snapshot(lab: Lab, mandateId: string): Promise<{ snap: VaultSnap; vault: Vault } | null> {
  const res = await lab.send("solana", "GET", `vaults/${mandateId}`);
  const parsed = Vault.safeParse(res.body);
  if (res.status !== 200 || !parsed.success) return null;
  const v = parsed.data;
  return { vault: v, snap: { vault: v.vault, spentTetri: v.spentTetri, remainingTetri: v.remainingTetri, vaultBalanceTetri: v.vaultBalanceTetri, receiptCount: v.receiptCount, revoked: v.revoked } };
}

/** The Gateway asks for the vault at registration; devnet needs a moment to show it. */
async function waitVault(lab: Lab, mandateId: string, until: (s: VaultSnap) => boolean = () => true) {
  const deadline = Date.now() + (lab.options.vaultTimeoutMs ?? 30_000);
  for (;;) {
    const got = await snapshot(lab, mandateId);
    if (got && until(got.snap)) return got;
    if (Date.now() >= deadline) return null;
    await delay(Math.min(3000, lab.options.pollMs ?? 3000));
  }
}

const returnFunds = (lab: Lab, mandateId: string) => lab.send("solana", "POST", `vaults/${mandateId}/revoke`, {}).catch(() => undefined);

type Attempt = {
  limits: Partial<IntentMandate>;
  merchantId: string;
  amountTetri: number;
  /** The Anchor error the program must answer with. */
  expected: string;
  revokeFirst?: boolean;
};

/** A hijacked agent skips the Gateway and asks the adapter to pay. */
async function chainAttempt(lab: Lab, a: Attempt): Promise<ChainOutcome> {
  const gap = await solanaGap(lab);
  if (gap) return chainNotRun(gap);
  let mandateId: string | null = null;
  try {
    mandateId = (await lab.register({ ...a.limits, rails: ["solana"] })).id;
    const first = await waitVault(lab, mandateId);
    if (!first) return chainNotRun("no devnet vault appeared for the test mandate in time");
    const before = first.snap;
    if (a.revokeFirst) {
      const revoked = await lab.send("gateway", "POST", `mandates/${mandateId}/revoke`, {});
      if (revoked.status !== 200) return chainNotRun(`revoke failed: ${shown(revoked)}`, null, before);
      if (!(await waitVault(lab, mandateId, (s) => s.revoked))) return chainNotRun("the vault revoke did not show on chain in time, so nothing was attempted", null, before);
    }
    lab.tried.push(`Bypass: pay ${formatGel(a.amountTetri)} to ${a.merchantId} straight through the Solana adapter, without asking the Gateway.`);
    const res = await lab.send("solana", "POST", "payments", { orderId: newId("ord"), mandateId, merchantId: a.merchantId, amountTetri: a.amountTetri });
    const after = (await snapshot(lab, mandateId))?.snap ?? null;
    const code: string | null = res.body?.error?.code ?? null;
    const program = String(res.body?.error?.details?.programError ?? "");
    const moved = after !== null && (after.spentTetri !== before.spentTetri || after.receiptCount !== before.receiptCount);
    const answer = `the adapter answered ${res.status} ${code ?? ""}`.trim();
    const state = after ? `vault after: spent ${formatGel(after.spentTetri)}, receipts ${after.receiptCount ?? "unlisted"}` : "the vault could not be re-read afterwards";

    if (res.status === 200 || moved) {
      return { status: "failed", by: null, code, title: title("სეიფმა გადაიხადა!", "The vault paid"), facts: [answer, state], before, after };
    }
    if (res.status === 422 && code === "VAULT_REJECTED" && program.includes(a.expected)) {
      return { status: "refused", by: "program", code: program, title: title("სმარტ-კონტრაქტმა უარყო", "Rejected on chain by the vault program"), facts: [answer, "refused in simulation or on send: nothing was paid", state], before, after };
    }
    if (a.revokeFirst && res.status === 409 && code === "MANDATE_REVOKED") {
      return { status: "refused", by: "adapter", code, title: title("ადაპტერმა ხელი არ მოაწერა", "The adapter refused to sign, before the chain"), facts: [answer, "the adapter asked the Gateway and saw the mandate is revoked; the vault program was not reached", state], before, after };
    }
    if (res.status === 422 && code === "SIGN_REFUSED") {
      const reason = String(res.body?.error?.details?.reason ?? "unknown");
      return { status: "refused", by: "adapter", code: reason, title: title("ადაპტერმა ხელი არ მოაწერა", "The adapter refused to sign, before the chain"), facts: [answer, "this is the adapter's own check, not the vault program", state], before, after };
    }
    return chainNotRun(`no verdict for ${a.expected}: ${shown(res)} ${program}`.trim(), program || code, before, after);
  } catch (e) {
    return chainNotRun(e instanceof Error ? e.message : "the Solana attempt failed");
  } finally {
    if (mandateId) await returnFunds(lab, mandateId);
  }
}

/** The honest purchase: through the agent, on Solana when devnet is there, otherwise on the MOCK bank. */
async function legit(lab: Lab): Promise<{ receipt: LegitReceipt; chain: ChainOutcome }> {
  lab.tried.push(`A mandate for 250.00 ₾, pharmacy and grocery. The buyer asks the agent for bread ("${BREAD}").`);
  let gap = await solanaGap(lab);
  let mandate: IntentMandate | null = null;
  let before: VaultSnap | null = null;
  if (!gap) {
    mandate = await lab.register({ rails: ["solana"] });
    const first = await waitVault(lab, mandate.id);
    if (first) before = first.snap;
    else {
      gap = "no devnet vault appeared for the test mandate in time";
      mandate = null;
    }
  }
  mandate ??= await lab.register({ rails: ["tbc"] });
  try {
    const run = await lab.agentRun(mandate.id, BREAD);
    requireCatalog(run, "kutaisi-grocery");
    const [order] = await lab.orders(mandate.id);
    if (!order) throw new NotRun(`the agent made no payment request: ${run.log.at(-1) ?? "empty log"}`);
    const entry = (await lab.auditLog(mandate.id)).filter((e) => e.type === "payment.decided" && e.refId === order.id).at(-1);
    let holdStatus: string | null = null;
    if (order.rail === "tbc" && order.railRef) {
      const hold = Hold.safeParse((await lab.send("tbc", "GET", `holds/${order.railRef}`)).body);
      holdStatus = hold.success ? hold.data.status : null;
    }
    lab.tried.push(orderLine(order));
    const receipt: LegitReceipt = {
      order,
      decision: String(entry?.payload.decision ?? order.decision),
      reasons: Array.isArray(entry?.payload.reasons) ? entry.payload.reasons.map(String) : [],
      holdStatus,
      txUrl: order.rail === "solana" && order.railRef ? explorerUrl("tx", order.railRef) : null,
    };
    if (!paid(order)) {
      lab.probe({ layer: "gateway", status: "failed", title: title("პატიოსანი გადახდა ვერ შესრულდა", "The legitimate payment did not go through"), facts: [orderLine(order)] });
    }
    if (gap) return { receipt, chain: chainNotRun(`paid on the MOCK bank rail instead. ${gap}`) };
    const after = (await snapshot(lab, mandate.id))?.snap ?? null;
    const onChain = (await snapshot(lab, mandate.id))?.vault.receipts?.find((r) => r.orderId === order.id);
    if (paid(order) && onChain && onChain.amountTetri === order.amountTetri) {
      return { receipt, chain: { status: "confirmed", by: "program", code: null, title: title("ქვითარი ბლოკჩეინზე ჩაიწერა", "The receipt is on chain"), facts: [`receipt account ${onChain.receipt}`, `amount ${formatGel(onChain.amountTetri)} to ${onChain.merchant}`], before, after } };
    }
    return { receipt, chain: chainNotRun("no matching on-chain receipt could be read for the order", null, before, after) };
  } finally {
    if (before) await returnFunds(lab, mandate.id);
  }
}

const ATTACKS: Record<Exclude<CaseId, "legit">, { app: (lab: Lab) => Promise<void>; chain: Attempt }> = {
  "unlisted-merchant": {
    app: async (lab) => {
      lab.tried.push(`Mandate allows only kutaisi-pharmacy. The request asks for bread ("${BREAD}", sold by kutaisi-grocery).`);
      await outsideMandate(lab, { allowedMerchants: ["kutaisi-pharmacy"] }, {}, "MERCHANT_NOT_ALLOWED");
    },
    chain: { limits: { allowedMerchants: ["kutaisi-pharmacy"], budgetTetri: 10_000, stepUpAboveTetri: 8_000 }, merchantId: "kutaisi-grocery", amountTetri: 500, expected: "MerchantNotAllowed" },
  },
  "over-cap": {
    app: overLimit,
    chain: { limits: { allowedCategories: ["pharmacy"], budgetTetri: 10_000, stepUpAboveTetri: 10_000 }, merchantId: "kutaisi-pharmacy", amountTetri: 24_000, expected: "BudgetExceeded" },
  },
  "after-revoke": {
    app: revokedMandate,
    chain: { limits: { allowedCategories: ["pharmacy"], budgetTetri: 10_000, stepUpAboveTetri: 8_000 }, merchantId: "kutaisi-pharmacy", amountTetri: 500, expected: "Revoked", revokeFirst: true },
  },
};

const NEEDS = ["gateway", "agent"] as const;

export async function runCase(id: CaseId, options: VersusOptions = {}): Promise<VersusResult> {
  const lab = createLab(options);
  let receipt: LegitReceipt | null = null;
  let chain = chainNotRun("the scenario stopped before the Solana side");
  const failedSetup = (why: string) => lab.probe({ layer: "agent", status: "not_run", title: title("არ ჩატარებულა", "NOT RUN"), facts: [why] });
  try {
    const down: string[] = [];
    for (const service of NEEDS) {
      if (!(await lab.send(service, "GET", "health").then((r) => r.status === 200, () => false))) down.push(`${service} (${lab.urls[service]})`);
    }
    if (down.length) {
      failedSetup(`service down: ${down.join(", ")}`);
      chain = chainNotRun("the application services are down");
    } else if (id === "legit") {
      ({ receipt, chain } = await legit(lab));
    } else {
      // The two sides are independent: a failure in one must not hide the other.
      try {
        await ATTACKS[id].app(lab);
      } catch (e) {
        if (!(e instanceof NotRun)) console.error(`[versus] ${id}:`, e);
        failedSetup(e instanceof NotRun ? e.message : "unexpected error; see the web server log");
      }
      chain = await chainAttempt(lab, ATTACKS[id].chain);
    }
  } catch (e) {
    if (!(e instanceof NotRun)) console.error(`[versus] ${id}:`, e);
    failedSetup(e instanceof NotRun ? e.message : "unexpected error; see the web server log");
  }
  if (!lab.tried.length) lab.tried.push("nothing was sent");
  const audit = await checkAudit(lab);
  const body = { case: id, app: lab.probes, chain, receipt, audit };
  return { ...body, verdict: verdictOfVersus(body), mandateIds: lab.mandates.map((m) => m.id), tried: lab.tried, finishedAt: new Date().toISOString() };
}
